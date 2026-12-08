/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
const {payloadSize,isRecord}=require('./phase-ipc');
const LIMITS=Object.freeze({json:16*1024**2,preset:512*1024,text:2*1024**2,image:24*1024**2,width:16384,height:16384,pixels:64*1024**2,frames:512,animationPixels:128*1024**2,importBytes:512*1024**2,importFiles:200000});
function demand(ok,code='PHASE_IMPORT_INVALID'){if(!ok)throw Error(code);}
function dimensions(width,height,frames=1){demand(Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&width>0&&height>0&&width<=LIMITS.width&&height<=LIMITS.height&&width*height<=LIMITS.pixels&&frames<=LIMITS.frames&&width*height*frames<=LIMITS.animationPixels,'PHASE_IMAGE_LIMIT');return {width,height,frames};}
function imageInfo(b) {
  demand(Buffer.isBuffer(b)&&b.length>=10&&b.length<=LIMITS.image,'PHASE_IMAGE_SIZE');
  const at=(i,s)=>i+s.length<=b.length&&b.toString('latin1',i,i+s.length)===s;
  if(b.length>=33&&b[0]===137&&at(1,'PNG\r\n\x1a\n')) {
    demand(b.readUInt32BE(8)===13&&at(12,'IHDR'),'PHASE_IMAGE_HEADER');let frames=1,p=8;
    while(p+12<=b.length){const n=b.readUInt32BE(p);demand(p+n+12<=b.length,'PHASE_IMAGE_TRUNCATED');if(at(p+4,'acTL')){demand(n===8);frames=b.readUInt32BE(p+8);}p+=12+n;if(at(p-8,'IEND'))break;}
    demand(frames>0,'PHASE_IMAGE_LIMIT');return dimensions(b.readUInt32BE(16),b.readUInt32BE(20),frames);
  }
  if(at(0,'GIF87a')||at(0,'GIF89a')) {
    const w=b.readUInt16LE(6),h=b.readUInt16LE(8);dimensions(w,h);demand(b.length>=13);
    let p=13+((b[10]&0x80)?3*2**((b[10]&7)+1):0),frames=0,pixels=0;
    const blocks=()=>{while(true){demand(p<b.length,'PHASE_IMAGE_TRUNCATED');const n=b[p++];if(!n)break;demand(p+n<=b.length,'PHASE_IMAGE_TRUNCATED');p+=n;}};
    while(p<b.length){const marker=b[p++];if(marker===0x3b)break;if(marker===0x21){demand(p<b.length);p++;blocks();continue;}demand(marker===0x2c&&p+9<=b.length,'PHASE_IMAGE_HEADER');const fw=b.readUInt16LE(p+4),fh=b.readUInt16LE(p+6);dimensions(fw,fh);demand(b.readUInt16LE(p)+fw<=w&&b.readUInt16LE(p+2)+fh<=h,'PHASE_IMAGE_HEADER');const flags=b[p+8];p+=9;if(flags&0x80)p+=3*2**((flags&7)+1);demand(p<b.length);p++;blocks();frames++;pixels+=fw*fh;demand(frames<=LIMITS.frames&&pixels<=LIMITS.animationPixels,'PHASE_IMAGE_LIMIT');}
    demand(frames>0,'PHASE_IMAGE_HEADER');return dimensions(w,h,frames);
  }
  if(at(0,'BM')&&b.length>=26){const dib=b.readUInt32LE(14);if(dib===12)return dimensions(b.readUInt16LE(18),b.readUInt16LE(20));demand(dib>=40&&b.length>=54);return dimensions(b.readInt32LE(18),Math.abs(b.readInt32LE(22)));}
  if(b[0]===255&&b[1]===216) {
    let p=2;
    while(p+4<=b.length){demand(b[p++]===255,'PHASE_IMAGE_HEADER');while(p<b.length&&b[p]===255)p++;const tag=b[p++];if(tag===217||tag===218)break;if(tag===1||tag>=208&&tag<=215)continue;demand(p+2<=b.length);const len=b.readUInt16BE(p);demand(len>=2&&p+len<=b.length,'PHASE_IMAGE_TRUNCATED');if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(tag)){demand(len>=8);return dimensions(b.readUInt16BE(p+5),b.readUInt16BE(p+3));}p+=len;}
    throw Error('PHASE_IMAGE_HEADER');
  }
  if(at(0,'RIFF')&&at(8,'WEBP')) {
    demand(b.readUInt32LE(4)+8===b.length,'PHASE_IMAGE_TRUNCATED');let p=12,result=null,frames=0;
    while(p+8<=b.length){const n=b.readUInt32LE(p+4),end=p+8+n;demand(end<=b.length,'PHASE_IMAGE_TRUNCATED');
      if(at(p,'VP8X')){demand(n===10);result=dimensions(b.readUIntLE(p+12,3)+1,b.readUIntLE(p+15,3)+1);}
      else if(at(p,'VP8 ')&&!result){demand(n>=10&&at(p+11,'\x9d\x01\x2a'));result=dimensions(b.readUInt16LE(p+14)&0x3fff,b.readUInt16LE(p+16)&0x3fff);}
      else if(at(p,'VP8L')&&!result){demand(n>=5&&b[p+8]===47);const v=b.readUInt32LE(p+9);result=dimensions((v&0x3fff)+1,((v>>>14)&0x3fff)+1);}
      if(at(p,'ANMF')){demand(n>=16&&result);dimensions(b.readUIntLE(p+14,3)+1,b.readUIntLE(p+17,3)+1);frames++;demand(frames<=LIMITS.frames,'PHASE_IMAGE_LIMIT');}
      p=end+(n&1);
    }
    demand(result&&p===b.length,'PHASE_IMAGE_HEADER');return dimensions(result.width,result.height,frames||1);
  }
  throw Error('PHASE_IMAGE_TYPE');
}
function validateDataImages(value) {
  if(typeof value==='string'&&value.startsWith('data:image/')) {
    const match=/^data:image\/(?:png|jpeg|jpg|gif|webp|bmp);base64,([A-Za-z0-9+/]*={0,2})$/.exec(value);
    demand(match&&match[1].length<=Math.ceil(LIMITS.image/3)*4,'PHASE_DATA_IMAGE');imageInfo(Buffer.from(match[1],'base64'));return;
  }
  if(Array.isArray(value)||isRecord(value))for(const v of Object.values(value))validateDataImages(v);
}
function validateObject(value,max=LIMITS.json){payloadSize(value,max);validateDataImages(value);return value;}
function parseJSON(text){demand(typeof text==='string'&&Buffer.byteLength(text)<=LIMITS.json,'PHASE_JSON_LIMIT');return validateObject(JSON.parse(text.replace(/^\uFEFF/,'')));}
function validatePreset(p){demand(isRecord(p),'PHASE_PRESET_TYPE');validateObject(p,LIMITS.preset);if(p.id!==undefined)demand(typeof p.id==='string'&&/^[A-Za-z0-9_-]{1,80}$/.test(p.id),'PHASE_PRESET_ID');return p;}
module.exports={LIMITS,imageInfo,validateObject,parseJSON,validatePreset};
