(() => {
  const fileThread = location.protocol === 'file:';
  const localApp = location.hostname === '127.0.0.1' && ['60445','60454','60455'].includes(location.port);
  if(!fileThread&&!localApp)return;
  const request = async (action, fields={}) => {
    if(window.TXTURSalesLink.proxy)return window.TXTURSalesLink.proxy({action,...fields});
    let response;
    try {
      response=await fetch('http://127.0.0.1:60459/sales',{
        method:'POST',headers:{'Content-Type':'application/json',
          ...(fileThread&&{'X-TXTUR-Sales':window.txturSalesBridgeToken||''})},
        body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(4000)
      });
    }catch{throw Error('The local Sales link service is unavailable.');}
    const data=await response.json();
    if(!response.ok)throw Error(data.error||'Sales could not link this record.');
    return data;
  };
  const incoming = new URLSearchParams(location.search).get('sales')||'';
  const choose = async ({email,customer,title}) => {
    if(!email)throw Error('Add a customer email before linking a Sales opportunity.');
    const {opportunities}=await request('list',{email});
    return new Promise((resolve,reject)=>{
      const dialog=document.createElement('dialog');
      dialog.className='txtur-sales-picker';
      dialog.setAttribute('aria-label','Choose Sales opportunity');
      const heading=document.createElement('h2');heading.textContent='Choose Sales opportunity';
      const label=document.createElement('p');label.textContent=customer||email;
      const status=document.createElement('p');status.setAttribute('role','status');
      const input=document.createElement('input');
      input.setAttribute('aria-label','New project title');input.placeholder='New project title';input.value=title||'';
      const button=(name,run)=>{
        const control=document.createElement('button');control.type='button';control.textContent=name;control.onclick=run;
        return control;
      };
      let selected;
      dialog.append(heading,label);
      for(const opportunity of opportunities)dialog.append(button(opportunity.title,()=>{
        selected=opportunity;dialog.close();
      }));
      dialog.append(input,button('Create new opportunity',async event=>{
        if(!input.value.trim()){input.focus();return;}
        event.currentTarget.disabled=true;
        try{
          const {opportunity}=await request('create',{email,customer,title:input.value.trim()});
          selected=opportunity;dialog.close();
        }catch(error){status.textContent=error.message;event.target.disabled=false;}
      }),button('Cancel',()=>dialog.close()),status);
      dialog.addEventListener('close',()=>{
        dialog.remove();
        if(selected)resolve(selected);else reject(Error('Sales linking canceled.'));
      },{once:true});
      document.body.append(dialog);dialog.showModal();
    });
  };
  window.TXTURSalesLink={request,incoming,choose};
})();
