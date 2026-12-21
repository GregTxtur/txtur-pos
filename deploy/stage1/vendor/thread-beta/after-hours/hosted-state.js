// Keeps each person's worklists, drafts and settings on the server. Loaded before every other script.
(() => {
  const saved=window.threadSavedState, me=window.threadHosted.email;
  delete window.threadSavedState;
  const metaKey='thread-sync';
  const mine=key=>key.startsWith('txtur-');
  const write=Storage.prototype.setItem, erase=Storage.prototype.removeItem;
  let meta={owner:me,versions:{},pending:{}};
  try{const stored=JSON.parse(localStorage.getItem(metaKey));if(stored?.owner===me)meta=stored;}catch{}
  const readMeta=()=>{try{const stored=JSON.parse(localStorage.getItem(metaKey));if(stored?.owner===me)meta=stored;}catch{}};
  const saveMeta=()=>{try{write.call(localStorage,metaKey,JSON.stringify(meta));}catch{}};
  let previous;
  try{previous=JSON.parse(localStorage.getItem(metaKey))?.owner;}catch{}
  // Someone else used this browser last: their copy is on the server, so start clean.
  if(previous!==me)for(const key of Object.keys(localStorage).filter(mine))erase.call(localStorage,key);
  for(const [key,[version,value]] of Object.entries(saved)){
    if(meta.pending[key]&&meta.versions[key]===version)continue;
    if(value===null)erase.call(localStorage,key);else try{write.call(localStorage,key,value);}catch{}
    meta.versions[key]=version;delete meta.pending[key];
  }
  saveMeta();

  const timers=new Map(), sending=new Set();
  function notice(text){
    let bar=document.getElementById('thread-sync-notice');
    if(!text){bar?.remove();return;}
    if(!document.body)return;
    if(!bar){
      bar=document.createElement('p');bar.id='thread-sync-notice';bar.setAttribute('role','status');
      document.body.prepend(bar);
    }
    bar.textContent=text;
  }
  async function send(key){
    clearTimeout(timers.get(key));timers.delete(key);
    if(sending.has(key)){timers.set(key,setTimeout(()=>send(key),500));return;}
    sending.add(key);readMeta();
    const value=localStorage.getItem(key);
    try{
      const body=JSON.stringify({key,value,version:meta.versions[key]||0});
      const response=await fetch('/state',{method:'POST',headers:{'Content-Type':'application/json'},body,
        keepalive:body.length<60000});
      const result=await response.json();
      if(response.status===409){notice('Thread changed on another device. Refresh this page to load the latest before continuing.');return;}
      if(!response.ok)throw Error(result.error);
      readMeta();meta.versions[key]=result.version;
      if(localStorage.getItem(key)===value)delete meta.pending[key];
      saveMeta();
      if(!Object.keys(meta.pending).length)notice('');
    }catch{
      notice('Your latest changes are saved only in this browser. Thread is trying to reach the server.');
      timers.set(key,setTimeout(()=>send(key),15000));
    }finally{sending.delete(key);}
  }
  function changed(key,wait=600){
    readMeta();meta.pending[key]=true;saveMeta();
    clearTimeout(timers.get(key));timers.set(key,setTimeout(()=>send(key),wait));
  }
  Storage.prototype.setItem=function(key,value){
    key=String(key);value=String(value);
    const same=this===localStorage&&mine(key)&&this.getItem(key)===value;
    write.call(this,key,value);
    if(this===localStorage&&mine(key)&&!same)changed(key);
  };
  Storage.prototype.removeItem=function(key){
    key=String(key);
    const had=this===localStorage&&mine(key)&&this.getItem(key)!==null;
    erase.call(this,key);
    if(had)changed(key);
  };
  for(const key of Object.keys(meta.pending))changed(key);
  addEventListener('pagehide',()=>{for(const key of [...timers.keys()])send(key);});
  document.addEventListener('DOMContentLoaded',()=>{
    document.querySelector('a[href="../index.html"]')?.remove();
  });
})();
