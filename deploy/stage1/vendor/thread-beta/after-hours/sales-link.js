(() => {
  const fileThread = location.protocol === 'file:';
  const hosted = Boolean(window.threadHosted);
  const localApp = location.hostname === '127.0.0.1' && (['60445','60454','60455','60528'].includes(location.port)||window.threadDraftingPreview===true);
  if(!hosted&&!fileThread&&!localApp)return;
  const request = async (action, fields={}) => {
    let response;
    const emailQuote=action==='quoteStage';
    if(!emailQuote){
      const outlook=window.TXTUROutlookMail;
      if(!outlook?.staffAddress&&!outlook?.accountAddress)throw Error('Sign in with your staff PIN or Microsoft account to access shared projects.');
      return outlook.request('projectBridge',{request:{action,...fields}});
    }

    try {
      response=await fetch(hosted?'/sales':'http://127.0.0.1:'+(emailQuote?60472:60459)+'/sales',{
        method:'POST',headers:{'Content-Type':'application/json',
          ...(fileThread&&{'X-TXTUR-Sales':window.txturSalesBridgeToken||''})},
        body:JSON.stringify({action,...fields}),signal:AbortSignal.timeout(4000)
      });
    }catch{throw Error(emailQuote?'The local email quote service is unavailable.':'The local Sales link service is unavailable.');}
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
          const {opportunity}=await request('create',{kind:'project',email,customer,title:input.value.trim()});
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
  function customerHistoryPanel(customerId) {
    const section = document.createElement('details');
    section.className = 'shared-customer-history';
    const summary = document.createElement('summary');
    summary.textContent = 'Customer revision history';
    const list = document.createElement('div');
    const status = document.createElement('p');
    status.setAttribute('role','status');
    const more = document.createElement('button');
    more.type='button';more.textContent='Load older revisions';more.hidden=true;
    const names={name:'Customer name',email:'Email',phone:'Phone'};
    let next=null, loaded=false, busy=false;
    function text(tag,content) {
      const el=document.createElement(tag);el.textContent=content;return el;
    }
    async function load(older=false) {
      if(busy||older&&next===null)return;
      busy=true;more.disabled=true;status.textContent='Loading revisions…';
      try {
        const data=await request('customerHistory',{customerId,...(older&&{beforeVersion:next})});
        if(!older)list.replaceChildren();
        for(const revision of data.revisions){
          const entry=document.createElement('article');
          entry.className='shared-project-event';
          const date=new Date(revision.occurred);
          entry.append(text('strong','Revision '+revision.version),
            text('small',[revision.associate,revision.app,date.toLocaleString()].join(' · ')));
          for(const change of revision.changes){
            const field=document.createElement('div');
            field.append(text('strong',names[change.field]||change.field),
              text('p','Previous: '+(change.before||'—')),
              text('p','New: '+(change.after||'—')));
            entry.append(field);
          }
          list.append(entry);
        }
        if(!older&&!data.revisions.length)list.append(text('p','No customer revisions recorded yet.'));
        next=data.nextBeforeVersion;more.hidden=next===null;loaded=true;status.textContent='';
      }catch(error){status.textContent=error.message;}
      finally{busy=false;more.disabled=false;}
    }
    section.addEventListener('toggle',()=>{if(section.open&&!loaded)load();});
    more.onclick=()=>load(true);
    section.append(summary,list,status,more);
    return section;
  }
  window.TXTURSalesLink={request,incoming,choose,customerHistoryPanel};
})();
