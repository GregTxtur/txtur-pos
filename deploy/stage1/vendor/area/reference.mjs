export async function openReferencePdf(file) {
  const pdfjs = await import('./vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  return pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer()),useSystemFonts:true,isEvalSupported:false}).promise;
}

function referenceCanvas(width,height) {
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,2400/Math.max(width,height));
  canvas.width=Math.max(1,Math.round(width*scale));
  canvas.height=Math.max(1,Math.round(height*scale));
  const context=canvas.getContext('2d',{alpha:false});
  context.fillStyle='#fff';
  context.fillRect(0,0,canvas.width,canvas.height);
  return {canvas,context};
}
function savedImage(canvas) {
  // Keep a reference small enough to save with the project and reopen offline.
  let url=canvas.toDataURL('image/jpeg',.83);
  for (let tries=0;url.length>390000 && tries<6;tries++) {
    const smaller=referenceCanvas(Math.floor(canvas.width*.8),Math.floor(canvas.height*.8));
    smaller.context.drawImage(canvas,0,0,smaller.canvas.width,smaller.canvas.height);
    canvas=smaller.canvas;
    url=canvas.toDataURL('image/jpeg',.8);
  }
  if (url.length>390000 || !url.startsWith('data:image/jpeg;base64,')) throw Error('Could not prepare this image. Try a smaller file.');
  return {url,pixelsWide:canvas.width,pixelsHigh:canvas.height};
}
export async function rasterReference(file) {
  const url=URL.createObjectURL(file);
  try{
    const image=new Image();
    image.src=url;
    await image.decode();
    const {canvas,context}=referenceCanvas(image.naturalWidth,image.naturalHeight);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    return savedImage(canvas);
  }finally{URL.revokeObjectURL(url);}
}
export async function pdfReference(document,pageNumber) {
  const page=await document.getPage(pageNumber);
  const initial=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:2200/Math.max(initial.width,initial.height)});
  const {canvas,context}=referenceCanvas(viewport.width,viewport.height);
  await page.render({canvas,canvasContext:context,viewport}).promise;
  return savedImage(canvas);
}

export function calibrateReference(reference,a,b,knownLength) {
  const markedLength=Math.hypot(b[0]-a[0],b[1]-a[1]);
  const ratio=knownLength/markedLength;
  const width=reference.width*ratio,height=reference.height*ratio;
  if (!Number.isFinite(width+height) || width<=0 || height<=0 || Math.max(width,height)>120000) return null;
  return {...reference,x:a[0]+(reference.x-a[0])*ratio,y:a[1]+(reference.y-a[1])*ratio,width,height};
}
