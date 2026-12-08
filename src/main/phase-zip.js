/* Phase Visualizer. Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT */
'use strict';
// A bounded ZIP data reader, independent of Electron and preset/shader execution.
const zlib=require('node:zlib');
const LIMITS=Object.freeze({archive:8*1024**3,directory:64*1024**2,entries:200000,entry:64*1024**2,compressedEntry:64*1024**2,expanded:2*1024**3,readTotal:512*1024**2,ratio:200});
class ZipError extends Error {constructor(code){super(code);this.code=code;}}
function demand(ok,code='CORRUPT'){if(!ok)throw new ZipError(code);}
const CRC_TABLE=Uint32Array.from({length:256},(_x,n)=>{let c=n;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);return c>>>0;});
function crc32(buf){if(typeof zlib.crc32==='function')return zlib.crc32(buf)>>>0;let crc=0xffffffff;for(const x of buf)crc=CRC_TABLE[(crc^x)&255]^(crc>>>8);return (crc^0xffffffff)>>>0;}
// CP437 mapping is format data, retained from the attributed upstream ZIP reader.
const HIGH='ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
function decodeName(buf,utf8){if(utf8){try{return new TextDecoder('utf-8',{fatal:true}).decode(buf);}catch{throw new ZipError('BAD_NAME');}}return [...buf].map(x=>x<128?String.fromCharCode(x):HIGH[x-128]).join('');}
function safeEntryName(name) {
  demand(typeof name==='string'&&name.length>0&&name.length<=2048,'BAD_NAME');
  const normalized=name.replace(/\\/g,'/');
  demand(!normalized.startsWith('/')&&!/[\x00-\x1f:<>"|?*]/.test(normalized),'BAD_NAME');
  const parts=normalized.replace(/\/$/,'').split('/');
  for(const p of parts)demand(p&&p!=='.'&&p!=='..'&&!/[. ]$/.test(p)&&!/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])$/i.test(p.split('.')[0].replace(/[ .]+$/g,'')),'BAD_NAME');
  return normalized;
}
function createReader(fs,limits={}) {
  const l={...LIMITS,...limits};
  function open(file) {
    let fd;
    try {
      fd=fs.openSync(file,'r');const initial=fs.fstatSync(fd),total=initial.size;
      demand(initial.isFile()&&Number.isSafeInteger(total)&&total>=22&&total<=l.archive,'ARCHIVE_LIMIT');
      function readAt(pos,len,ceiling=total) {
        demand(Number.isSafeInteger(pos)&&Number.isSafeInteger(len)&&pos>=0&&len>=0&&len<=l.directory&&pos+len<=ceiling,'BOUNDS');
        const out=Buffer.alloc(len);let offset=0;
        while(offset<len){const n=fs.readSync(fd,out,offset,len-offset,pos+offset);demand(n>0);offset+=n;}
        return out;
      }
      const tailLen=Math.min(total,65557),tailStart=total-tailLen,tail=readAt(tailStart,tailLen);
      let end=-1;
      for(let i=tail.length-22;i>=0;i--)if(tail.readUInt32LE(i)===0x06054b50&&i+22+tail.readUInt16LE(i+20)===tail.length){end=i;break;}
      demand(end>=0,'NOT_ZIP');
      demand(tail.readUInt16LE(end+4)===0&&tail.readUInt16LE(end+6)===0,'MULTI_DISK');
      let count=tail.readUInt16LE(end+10),cdSize=tail.readUInt32LE(end+12),cdOffset=tail.readUInt32LE(end+16),ceiling=tailStart+end;
      const safe64=(b,p)=>{const n=b.readBigUInt64LE(p);demand(n<=BigInt(Number.MAX_SAFE_INTEGER),'ZIP64_RANGE');return Number(n);};
      if(count===0xffff||cdSize===0xffffffff||cdOffset===0xffffffff) {
        demand(ceiling>=20);const loc=readAt(ceiling-20,20);
        demand(loc.readUInt32LE(0)===0x07064b50&&loc.readUInt32LE(4)===0&&loc.readUInt32LE(16)===1,'ZIP64');
        const pos=safe64(loc,8),rec=readAt(pos,56,ceiling-20);
        demand(rec.readUInt32LE(0)===0x06064b50&&safe64(rec,4)>=44&&pos+12+safe64(rec,4)===ceiling-20,'ZIP64');
        demand(rec.readUInt32LE(16)===0&&rec.readUInt32LE(20)===0&&safe64(rec,24)===safe64(rec,32),'MULTI_DISK');
        count=safe64(rec,32);cdSize=safe64(rec,40);cdOffset=safe64(rec,48);ceiling=pos;
      }else demand(tail.readUInt16LE(end+8)===count,'MULTI_DISK');
      demand(count<=l.entries,'TOO_MANY_ENTRIES');demand(cdSize<=l.directory,'DIRECTORY_LIMIT');
      demand(cdOffset+cdSize<=ceiling,'BOUNDS');
      const cd=readAt(cdOffset,cdSize,ceiling),entries=[],names=new Set(),intervals=[];
      let p=0,expanded=0;
      for(let i=0;i<count;i++) {
        demand(p+46<=cd.length&&cd.readUInt32LE(p)===0x02014b50);
        const flags=cd.readUInt16LE(p+8),method=cd.readUInt16LE(p+10),crc=cd.readUInt32LE(p+16);
        let compSize=cd.readUInt32LE(p+20),size=cd.readUInt32LE(p+24),offset=cd.readUInt32LE(p+42),disk=cd.readUInt16LE(p+34);
        const nameLen=cd.readUInt16LE(p+28),extraLen=cd.readUInt16LE(p+30),commentLen=cd.readUInt16LE(p+32),next=p+46+nameLen+extraLen+commentLen;
        demand(next<=cd.length&&nameLen>0);
        const name=decodeName(cd.subarray(p+46,p+46+nameLen),(flags&0x800)!==0),safe=safeEntryName(name),key=safe.normalize('NFC').toLowerCase();
        demand(!names.has(key),'DUPLICATE_NAME');names.add(key);
        const unixMode=cd.readUInt32LE(p+38)>>>16,type=unixMode&0xf000,dos=cd.readUInt32LE(p+38)&0xffff;
        demand([0,0x8000,0x4000].includes(type)&&!(dos&0x400),'UNSAFE_ENTRY');
        const dir=safe.endsWith('/')||type===0x4000||!!(dos&0x10);
        const zip64=size===0xffffffff||compSize===0xffffffff||offset===0xffffffff||disk===0xffff;
        let q=p+46+nameLen,extraEnd=q+extraLen,found=false;
        while(q<extraEnd) {
          demand(q+4<=extraEnd);const tag=cd.readUInt16LE(q),len=cd.readUInt16LE(q+2),last=q+4+len;demand(last<=extraEnd);
          if(tag===1){demand(!found,'ZIP64');found=true;let k=q+4;const take=()=>{demand(k+8<=last,'ZIP64');const n=safe64(cd,k);k+=8;return n;};if(size===0xffffffff)size=take();if(compSize===0xffffffff)compSize=take();if(offset===0xffffffff)offset=take();if(disk===0xffff){demand(k+4<=last,'ZIP64');disk=cd.readUInt32LE(k);}}
          q=last;
        }
        demand(!zip64||found,'ZIP64');demand(disk===0,'MULTI_DISK');
        demand(Number.isSafeInteger(size)&&size<=l.entry&&Number.isSafeInteger(compSize)&&compSize<=l.compressedEntry,'ENTRY_LIMIT');
        expanded+=size;demand(expanded<=l.expanded,'EXPANDED_LIMIT');
        demand(size<=1024*1024||(compSize>0&&size/compSize<=l.ratio),'SUSPICIOUS_RATIO');
        demand(offset+30<=cdOffset,'BOUNDS');const lh=readAt(offset,30,cdOffset);
        demand(lh.readUInt32LE(0)===0x04034b50&&lh.readUInt16LE(6)===flags&&lh.readUInt16LE(8)===method,'LOCAL_HEADER');
        const localLen=lh.readUInt16LE(26),localExtra=lh.readUInt16LE(28),start=offset+30+localLen+localExtra;
        demand(start+compSize<=cdOffset,'BOUNDS');
        demand(decodeName(readAt(offset+30,localLen,cdOffset),(flags&0x800)!==0)===name,'LOCAL_NAME');
        if(!(flags&8)) {
          demand(lh.readUInt32LE(14)===crc,'LOCAL_CRC');
          demand(lh.readUInt32LE(18)===compSize||zip64&&lh.readUInt32LE(18)===0xffffffff,'LOCAL_SIZE');
          demand(lh.readUInt32LE(22)===size||zip64&&lh.readUInt32LE(22)===0xffffffff,'LOCAL_SIZE');
        }
        let dataEnd=start+compSize;
        if(flags&8) {
          const sig=readAt(dataEnd,4,cdOffset);if(sig.readUInt32LE(0)===0x08074b50)dataEnd+=4;
          const descriptor=readAt(dataEnd,zip64?20:12,cdOffset);
          demand(descriptor.readUInt32LE(0)===crc,'DESCRIPTOR');
          demand((zip64?safe64(descriptor,4):descriptor.readUInt32LE(4))===compSize&&(zip64?safe64(descriptor,12):descriptor.readUInt32LE(8))===size,'DESCRIPTOR');
          dataEnd+=descriptor.length;
        }
        if(dir)demand(size===0&&compSize===0,'DIRECTORY_DATA');
        intervals.push({start:offset,end:dataEnd});
        entries.push(Object.freeze({index:i,name,dir,method,flags,encrypted:!!(flags&1),compSize,size,crc,offset,start}));p=next;
      }
      demand(p===cd.length,'DIRECTORY_SIZE');intervals.sort((a,b)=>a.start-b.start);
      for(let i=1;i<intervals.length;i++)demand(intervals[i].start>=intervals[i-1].end,'OVERLAPPING_ENTRIES');
      Object.freeze(entries);let closed=false,readTotal=0;
      return {entries,total,read(entry,maxBytes=l.entry){
        demand(!closed,'CLOSED');demand(entry&&entries[entry.index]===entry,'ENTRY_ID');demand(!entry.dir,'IS_DIR');
        demand(!entry.encrypted,'ENCRYPTED');demand([0,8].includes(entry.method),'UNSUPPORTED_METHOD');
        demand(Number.isSafeInteger(maxBytes)&&maxBytes>=0&&entry.size<=maxBytes,'TOO_LARGE');
        readTotal+=entry.size;demand(readTotal<=l.readTotal,'READ_TOTAL_LIMIT');
        const current=fs.fstatSync(fd);demand(current.size===initial.size&&current.mtimeMs===initial.mtimeMs,'ARCHIVE_CHANGED');
        const compressed=readAt(entry.start,entry.compSize,cdOffset);let out;
        if(entry.method===0){demand(entry.compSize===entry.size);out=compressed;}
        else{try{out=zlib.inflateRawSync(compressed,{maxOutputLength:Math.max(1,Math.min(maxBytes,entry.size))});}catch{throw new ZipError('INFLATE_LIMIT_OR_CORRUPT');}}
        demand(out.length===entry.size,'SIZE');demand(crc32(out)===entry.crc,'CRC');return out;
      },close(){if(!closed){closed=true;fs.closeSync(fd);}}};
    }catch(e){if(fd!==undefined)try{fs.closeSync(fd);}catch{}if(e instanceof ZipError)throw e;throw new ZipError('READ_FAILED');}
  }
  return {open};
}
module.exports={createReader,crc32,decodeName,safeEntryName,ZipError,LIMITS,MAX_ENTRIES:LIMITS.entries,MAX_RATIO:LIMITS.ratio};
