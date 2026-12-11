import pdf from './pdf-library.mjs';
import QRCode from './encoder/index.mjs';

const {PDFDocument, StandardFonts, degrees, rgb} = pdf;
const ink = rgb(.17,.22,.19);
const tint = rgb(.91,.94,.91);
const rule = rgb(.69,.75,.71);
const tagWidth = 252;
const tagHeight = 504;
const gap = 4.5;

function safe(text) {
  return String(text ?? '').replace(/[^\x20-\x7e\xA0-\xFF\u2013\u2014\u2019\u201c\u201d\u2022]/g,
    char => ({'″':'"','′':"'",'×':'x','−':'-'}[char] || '?'));
}

function wrap(text,font,size,width) {
  const lines=[];
  let line='';
  for(const word of safe(text).split(/\s+/)) {
    const next=line?line+' '+word:word;
    if(line && font.widthOfTextAtSize(next,size)>width) {
      lines.push(line);
      line=word;
    } else line=next;
    while(line.length>1 && font.widthOfTextAtSize(line,size)>width) {
      let end=line.length-1;
      while(end>1 && font.widthOfTextAtSize(line.slice(0,end),size)>width) end--;
      lines.push(line.slice(0,end));
      line=line.slice(end);
    }
  }
  if(line) lines.push(line);
  return lines;
}

function drawQr(page,url,x,y,size) {
  const qr=new QRCode(-1,0);
  qr.addData(url);
  qr.make();
  const count=qr.getModuleCount(), step=size/(count+8);
  for(let row=0;row<count;row++) for(let col=0;col<count;col++) {
    if(!qr.isDark(row,col))continue;
    const start=col;
    while(col+1<count && qr.isDark(row,col+1)) col++;
    page.drawRectangle({x:x+(start+4)*step,y:y+(count+3-row)*step,width:(col-start+1)*step,height:step,color:rgb(0,0,0)});
  }
}

export async function createTagPdf(tags) {
  if(!tags.length) throw Error('Add a product before creating showroom tags.');
  const document=await PDFDocument.create();
  const source=await PDFDocument.create();
  const regular=await source.embedFont(StandardFonts.Helvetica);
  const bold=await source.embedFont(StandardFonts.HelveticaBold);
  document.setTitle('TXTUR showroom tags');
  const sourcePages=[];
  for(const tag of tags) {
    const page=source.addPage([tagWidth,tagHeight]);
    sourcePages.push(page);
    const print=(text,x,y,font=regular,size=8)=>page.drawText(safe(text),{x,y,font,size,color:ink});
    const centered=(text,x,width,y,font=regular,size=8)=>{
      print(text,x+(width-font.widthOfTextAtSize(safe(text),size))/2,y,font,size);
    };
    page.drawRectangle({x:.25,y:.25,width:tagWidth-.5,height:tagHeight-.5,borderColor:rule,borderWidth:.5});
    const heading=wrap(tag.title,bold,14,220);
    const headerHeight=47+heading.length*16;
    page.drawRectangle({x:12,y:tagHeight-12-headerHeight,width:228,height:headerHeight,color:tint});
    let y=tagHeight-32;
    for(const line of heading) {print(line,20,y,bold,14);y-=16;}
    print('As shown',20,y-3,regular,8);
    print(tag.price,20,y-21,bold,13);
    y=tagHeight-20-headerHeight;
    if(tag.photo) {
      try {
        const img=await source.embedJpg(tag.photo);
        const box=img.scaleToFit(222,92);
        page.drawImage(img,{x:(tagWidth-box.width)/2,y:y-box.height,width:box.width,height:box.height});
        y-=box.height+8;
      } catch {}
    }
    if(tag.samples?.length && y>245) {
      const samples=tag.samples.slice(0,5), width=224/samples.length;
      for(const [i,sample] of samples.entries()) {
        const x=14+i*width;
        if(sample.image) {
          const image=await source.embedJpg(sample.image);
          const box=image.scaleToFit(width-9,28);
          page.drawImage(image,{x:x+(width-box.width)/2,y:y-28,width:box.width,height:box.height});
        }
        for(const [j,line] of wrap(sample.caption,regular,5.5,width-4).slice(0,2).entries())
          centered(line,x,width,y-34-j*6,regular,5.5);
      }
      y-=48;
    }
    const details=tag.details || [];
    if(details.length) {
      print('Configuration',14,y-8,bold,9);
      y-=20;
      const floor=tag.links?.length?105:30;
      let size=7.6;
      function columns() {
        return details.map(([key,value,note])=>{
          const choice = note || '';
          const reserve = choice ? regular.widthOfTextAtSize(choice,6.4)+6 : 0;
          return [wrap(key,bold,size,79),wrap(value,regular,size,143-reserve),choice];
        });
      }
      const rowHeight = ([label,value]) => Math.max(label.length,value.length)*(size+3)+3;
      let lines=columns();
      while(lines.reduce((total,pair)=>total+rowHeight(pair),0)>y-floor && size>5) {
        size-=.25;
        lines=columns();
      }
      for(const [label,value,choice] of lines) {
        const leading = size+3;
        const lastBaseline = y-(Math.max(label.length,value.length)-1)*leading;
        for(const [i,text] of label.entries()) print(text,14,y-i*leading,bold,size);
        for(const [i,text] of value.entries()) print(text,94,y-i*leading,regular,size);
        if(choice) print(choice,238-regular.widthOfTextAtSize(choice,6.4),y,regular,6.4);
        const divider = lastBaseline-3;
        page.drawLine({start:{x:14,y:divider},end:{x:238,y:divider},thickness:.25,color:rule});
        y-=rowHeight([label,value]);
      }
    }
    if(tag.links?.length) {
      const codeSize=79;
      for(const [i,link] of tag.links.entries()) {
        const x=i===0?14:tagWidth-14-codeSize;
        drawQr(page,link.url,x,17,codeSize);
        centered(link.name,x,codeSize,12,bold,7);
      }
    } else print('TXTUR.COM',14,15,bold,8);
  }
  await source.flush();
  const cards=await document.embedPages(sourcePages);
  for(let index=0;index<cards.length;index+=3) {
    const page=document.addPage([612,792]);
    for(const [slot,card] of cards.slice(index,index+3).entries()) {
      page.drawPage(card,{x:(612-tagHeight)/2,y:(792+3*tagWidth+2*gap)/2-slot*(tagWidth+gap),
        rotate:degrees(-90)});
    }
  }
  return document.save({useObjectStreams:false});
}
