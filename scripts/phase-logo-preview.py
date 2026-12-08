"""Copyright (c) 2026 DMTRXEFMV. SPDX-License-Identifier: MIT.
Render actual font files into review-only Phase logo images using Pillow.
No font installation, application modification or generated letterforms.
"""
import hashlib,json,pathlib,shutil,sys
from PIL import Image,ImageDraw,ImageFont

root=pathlib.Path(__file__).resolve().parents[1]
fonts=pathlib.Path(sys.argv[1]);out=root/'docs/design/logo-options-1.5'
out.mkdir(parents=True,exist_ok=True)
items=json.loads((fonts/'manifest.json').read_text(encoding='utf-8'))
S=3;W,H=760,366
ui='C:/Windows/Fonts/segoeui.ttf';ui_bold='C:/Windows/Fonts/seguisb.ttf'
def font(item,size):
 f=ImageFont.truetype(str(fonts/item['filename']),round(size*S))
 try:
  axes=f.get_variation_axes()
  values=[max(a['minimum'],min(a['maximum'],item['weight'])) if b'weight' in a['name'].lower() else a['default'] for a in axes]
  f.set_variation_by_axes(values)
 except OSError:pass
 return f
def label(draw,text,xy,size=20,fill='#edf3f9',bold=False):
 draw.text(tuple(round(x*S)for x in xy),text,font=ImageFont.truetype(ui_bold if bold else ui,round(size*S)),fill=fill,anchor='lt')
def word(draw,item,xy,size,tracking,color):
 f=font(item,size);box=f.getbbox('PHASE');x,y=xy
 # A common cap-top is used; individual glyph widths remain unscaled.
 for char in 'PHASE':
  draw.text((round(x*S),round(y*S)-box[1]),char,font=f,fill=color)
  x+=f.getlength(char)/S+tracking
 return x-tracking
blue=Image.open(fonts/'flow-01.png').convert('RGBA');brass=Image.open(fonts/'flow-01-brass.png').convert('RGBA')
cards=[];receipts=[]
for i,item in enumerate(items,1):
 data=(fonts/item['filename']).read_bytes()
 if hashlib.sha256(data).hexdigest()!=item['sha256']:raise RuntimeError('Font checksum changed')
 capfont=font(item,100);box=capfont.getbbox('PHASE');large_size=100*(60*S)/(box[3]-box[1])
 canvas=Image.new('RGB',(W*S,H*S),'#1e242c');draw=ImageDraw.Draw(canvas)
 draw.rounded_rectangle((S,S,W*S-2,H*S-2),radius=12*S,fill='#222933',outline='#445160',width=S)
 label(draw,f'{i:02}',(28,23),26,'#69d8f7',True)
 label(draw,item['name'],(87,23),25,bold=True)
 weight={400:'Regular',500:'Medium',600:'SemiBold',700:'Bold'}[item['weight']]
 label(draw,weight+'  /  '+str(item['weight']),(88,59),14,'#aab8c8')
 canvas.paste(blue.resize((96*S,96*S),Image.Resampling.LANCZOS),(29*S,100*S),blue.resize((96*S,96*S),Image.Resampling.LANCZOS))
 end=word(draw,item,(149,105),large_size,3,'#edf3f9')
 if end>W-24:raise RuntimeError('Large logo clipped: '+item['name'])
 label(draw,'Visualizer',(150,179),21,'#bac6d4')
 draw.line((28*S,227*S,732*S,227*S),fill='#445160',width=S)
 label(draw,'В панели · Аналог · размер логотипа 48 px',(28,241),14,'#b9c5d3')
 draw.rounded_rectangle((22*S,269*S,738*S,348*S),radius=6*S,fill='#22201d',outline='#62584a',width=S)
 small=brass.resize((48*S,48*S),Image.Resampling.LANCZOS);canvas.paste(small,(36*S,284*S),small)
 small_end=word(draw,item,(98,289),24,1.5,'#f5eee1')
 label(draw,'Visualizer',(99,315),11,'#d3c6af')
 label(draw,'PHASE VISUALIZER',(448,292),12,'#9d907c')
 label(draw,'Образец верхней панели',(448,313),11,'#9d907c')
 filename=f'{i:02}-'+item['directory']+'.png'
 large=canvas.resize((W*2,H*2),Image.Resampling.LANCZOS);large.save(out/filename,optimize=True)
 cards.append(canvas.resize((W,H),Image.Resampling.LANCZOS))
 receipts.append({**item,'number':i,'image':filename,'weightName':weight,'largeFontPixels':round(large_size,3),'largeCapHeightPixels':60,'panelFontPixels':24,'panelWordmarkWidthPixels':round(small_end-98,2)})
sheet=Image.new('RGB',(1600,2076),'#151a21');d=ImageDraw.Draw(sheet)
title=ImageFont.truetype(ui_bold,36);subtitle=ImageFont.truetype(ui,18)
d.text((28,26),'PHASE — 10 вариантов логотипа',font=title,fill='#edf3f9')
d.text((30,79),'Крупно — Графит. Ниже — тот же шрифт в панели Аналога. Знак и подпись Visualizer сохранены.',font=subtitle,fill='#b9c5d3')
for i,card in enumerate(cards):sheet.paste(card,(24+(i%2)*792,132+(i//2)*384))
sheet.save(out/'comparison.png',optimize=True)
(out/'provenance.json').write_text(json.dumps({'renderer':'Pillow '+__import__('PIL').__version__,'reviewOnly':True,'fontFilesInstalled':False,'applicationChanged':False,'choices':receipts},ensure_ascii=False,indent=2)+'\n',encoding='utf-8',newline='\n')
license_out=out/'font-licenses';license_out.mkdir(exist_ok=True)
for item in items:
 name=item['directory']+'-'+('LICENSE.txt' if item['license']=='Apache-2.0' else 'OFL.txt')
 shutil.copyfile(fonts/name,license_out/name)
print(json.dumps({'images':len(cards),'sheet':str(out/'comparison.png'),'output':str(out)},ensure_ascii=False))
