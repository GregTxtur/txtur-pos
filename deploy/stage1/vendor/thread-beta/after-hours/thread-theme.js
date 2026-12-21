(() => {
  const key='txtur-thread-theme';
  const preference=matchMedia('(prefers-color-scheme: dark)');
  let choice;
  try{choice=localStorage.getItem(key);}catch{}
  if(!['light','dark'].includes(choice))choice=null;
  const apply=()=>{
    const theme=choice||(preference.matches?'dark':'light');
    document.documentElement.dataset.theme=theme;
    const control=document.getElementById('thread-theme');
    if(control){
      control.setAttribute('aria-checked',String(theme==='dark'));
      control.title=theme==='dark'?'Switch to Light':'Switch to Dark';
    }
  };
  apply();
  preference.addEventListener('change',()=>{if(!choice)apply();});
  document.addEventListener('DOMContentLoaded',()=>{
    apply();
    const control=document.getElementById('thread-theme');
    control.addEventListener('pointerdown',event=>{
      if(document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))event.preventDefault();
    });
    control.onclick=()=>{
      choice=document.documentElement.dataset.theme==='dark'?'light':'dark';
      try{localStorage.setItem(key,choice);}catch{}
      apply();
    };
  });
})();
