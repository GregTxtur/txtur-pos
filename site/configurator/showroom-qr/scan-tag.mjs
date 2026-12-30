const productPath = /^\/collections\/[a-z0-9-]+\/$/;
const registerPaths = new Set([
  '/configurator/staff.html', '/configurator/staff-study.html',
  '/configurator/staff-sectionals.html', '/configurator/staff-console.html',
]);

export function registerTag(raw, origin, trustedOrigins) {
  let tag;
  try { tag = new URL(raw); } catch { return null; }
  if (!['https:','http:'].includes(tag.protocol) || tag.username || tag.password ||
      !trustedOrigins.has(tag.origin)) return null;
  const register = registerPaths.has(tag.pathname);
  const configuration = (register && tag.searchParams.get('showroomConfig')) || tag.hash.slice(1);
  if (configuration.length > 4096) return null;
  const options = new URLSearchParams(configuration);
  if (options.get('showroom') !== '1') return null;
  const product = register ? tag.searchParams.get('product') : tag.pathname;
  if (!productPath.test(product || '')) return null;
  const target = new URL('/configurator/staff-study.html',origin);
  target.searchParams.set('product',product);
  target.searchParams.set('showroomConfig',options.toString());
  target.hash=options.toString();
  return target;
}

let decoderPromise;
function decoder() {
  if (typeof window.jsQR === 'function') return Promise.resolve(window.jsQR);
  if (!decoderPromise) {
    decoderPromise = new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src=new URL('./vendor/jsQR.js',import.meta.url).href;
      script.onload=()=>{
        script.remove();
        if(typeof window.jsQR==='function')resolve(window.jsQR);
        else reject(Error('QR scanning could not load.'));
      };
      script.onerror=()=>{script.remove();reject(Error('QR scanning could not load.'));};
      document.head.append(script);
    }).catch(error=>{decoderPromise=null;throw error;});
  }
  return decoderPromise;
}

function installScanner(trigger) {
  const modal=document.createElement('dialog');
  modal.className='txtur-cart txtur-tag-scanner';
  modal.setAttribute('aria-labelledby','txtur-scan-title');
  modal.innerHTML=`<header><h2 id="txtur-scan-title">Scan Tag</h2><button type="button" data-close>Close</button></header>
    <video muted playsinline hidden aria-label="Camera preview"></video>
    <p role="status">Point the rear camera at a TXTUR showroom tag.</p>
    <label>Scan from a photo<input type="file" accept="image/*" capture="environment"></label>
    <button type="button" data-retry hidden>Start camera</button>`;
  document.body.append(modal);
  const video=modal.querySelector('video');
  video.muted=true;
  const status=modal.querySelector('[role=status]');
  const retry=modal.querySelector('[data-retry]');
  const input=modal.querySelector('input');
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('2d',{willReadFrequently:true});
  const trustedOrigins=new Set([location.origin,'https://www.txtur.com','https://txtur.com']);
  for (const name of ['txtur-website-origin','txtur-pos-origin']) {
    const content=document.querySelector(`meta[name="${name}"]`)?.content;
    if(content){
      try { trustedOrigins.add(new URL(content).origin); } catch {}
    }
  }
  let stream, frame, generation=0, lastCheck=0;
  function stop() {
    generation++;
    cancelAnimationFrame(frame);
    stream?.getTracks().forEach(track=>track.stop());
    stream=null;
    video.srcObject=null;
    video.hidden=true;
  }
  function accept(decoded) {
    const target=registerTag(decoded,location.origin,trustedOrigins);
    if(!target){
      status.textContent='That code is not a configured TXTUR showroom tag.';
      return false;
    }
    stop();
    modal.close();
    location.assign(target.href);
    return true;
  }
  function scan(image,width,height,decode,limit) {
    const scale=Math.min(1,limit/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    context.drawImage(image,0,0,canvas.width,canvas.height);
    const pixels=context.getImageData(0,0,canvas.width,canvas.height);
    return decode(pixels.data,pixels.width,pixels.height)?.data;
  }
  async function start() {
    stop();
    const run=generation;
    retry.hidden=true;
    if(!navigator.mediaDevices?.getUserMedia){
      status.textContent='Live camera needs the secure POS. You can scan a photo here.';
      return;
    }
    status.textContent='Waiting for camera access…';
    try {
      const camera=await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:'environment'}}});
      if(run!==generation || !modal.open){
        camera.getTracks().forEach(track=>track.stop());
        return;
      }
      stream=camera;
      video.srcObject=stream;
      video.hidden=false;
      await video.play();
      const decode=await decoder();
      if(run!==generation || !modal.open)return;
      status.textContent='Point the camera at the configured showroom tag.';
      lastCheck=0;
      function check(now) {
        if(run!==generation || !modal.open)return;
        if(video.readyState>=2&&video.videoWidth&&now-lastCheck>=180){
          lastCheck=now;
          const result=scan(video,video.videoWidth,video.videoHeight,decode,1000);
          if(result&&accept(result))return;
        }
        frame=requestAnimationFrame(check);
      }
      frame=requestAnimationFrame(check);
    }catch(error){
      if(run!==generation)return;
      stop();
      status.textContent=error.name==='NotAllowedError'
        ? 'Camera access was declined. Allow it in your browser or scan a photo.'
        : 'The camera could not start. Try again or scan a photo.';
      retry.hidden=false;
    }
  }
  input.addEventListener('change',async()=>{
    const file=input.files[0];
    input.value='';
    if(!file)return;
    stop();
    const run=generation;
    retry.hidden=false;
    status.textContent='Reading the tag photo…';
    const url=URL.createObjectURL(file);
    try{
      const image=new Image();
      image.src=url;
      const [decode]=await Promise.all([decoder(),image.decode()]);
      if(run!==generation||!modal.open)return;
      const found=scan(image,image.naturalWidth,image.naturalHeight,decode,1800);
      if(found)accept(found);
      else status.textContent='No QR code found. Try a closer, sharper photo of the tag.';
    }catch{
      if(run===generation&&modal.open)status.textContent='This photo could not be scanned.';
    }finally{URL.revokeObjectURL(url);}
  });
  modal.querySelector('[data-close]').onclick=()=>modal.close();
  modal.addEventListener('close',stop);
  retry.onclick=start;
  window.addEventListener('pagehide',stop);
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden&&modal.open){stop();retry.hidden=false;}
  });
  trigger.onclick=()=>{
    modal.showModal();
    start();
  };
}

if(typeof document!=='undefined'){
  const trigger=document.querySelector('[data-scan-showroom-tag]');
  if(trigger)installScanner(trigger);
}
