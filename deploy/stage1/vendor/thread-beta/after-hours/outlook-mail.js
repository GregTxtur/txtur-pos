(() => {
  // The hosted server sets threadHosted and identifies staff by their Microsoft sign-in, so it needs no shared token.
  const hosted=window.threadHosted;
  if(!hosted&&(location.protocol!=='file:'||!window.txturSalesBridgeToken))return;
  const key='txtur-outlook-browser-session';
  let browser=sessionStorage.getItem(key)||crypto.randomUUID();
  sessionStorage.setItem(key,browser);
  const versionKey='txtur-outlook-recipient-replies';
  const updatedPort=60477;
  const version=sessionStorage.getItem(versionKey);
  let activePort=window.txturCentralStaffEnabled?updatedPort:version==='5'?updatedPort:version==='4'?60476:version==='3'?60475:version==='2'?60474:version==='1'?60473:60465;
  let staffSession=sessionStorage.getItem('txtur-thread-staff-session')||'';
  let staffProfile=null,centralAdmin=false,recoveryAdmin=false,lastStaffState='';
  function emitStaff(){const key=JSON.stringify([staffProfile?.id,staffProfile?.role,centralAdmin,recoveryAdmin,accountAddress]);if(key!==lastStaffState){lastStaffState=key;window.dispatchEvent(new Event('txtur-staff-account'));}}
  async function call(action,fields,port,session=browser){
    let response;
    try{
      response=await fetch(hosted?'/mail':'http://127.0.0.1:'+port+'/mail',{
        method:'POST',headers:{'Content-Type':'application/json',...(!hosted&&{'X-TXTUR-Sales':window.txturSalesBridgeToken})},
        body:JSON.stringify({browser:session,action,staffSession,...fields}),signal:AbortSignal.timeout(fields.files?.length?110000:35000)
      });
    }catch{throw Error(hosted?'Thread could not reach the server.':'The local Outlook connection is unavailable.');}
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Outlook could not complete this action.');
    return result;
  }
  let accountAddress=hosted?.email||'';
  let reportTimer;
  function checkOwnReports(){
    if(accountAddress.toLowerCase().endsWith('@txtur.com'))campaignRequest('checkOwnReports').catch(()=>{});
  }
  function setAccount(address=''){
    if(hosted||accountAddress===address)return;
    accountAddress=address;
    clearInterval(reportTimer);
    if(address){checkOwnReports();reportTimer=setInterval(checkOwnReports,300000);}
    window.dispatchEvent(new Event('txtur-microsoft-account'));
  }
  async function request(action,fields={}){
    const response=await call(action,fields,activePort);
    if(action==='status'){
      if(response.managed){staffProfile=response.staff||null;centralAdmin=Boolean(response.centralAdmin);recoveryAdmin=Boolean(response.recoveryAdmin);window.threadCentralRoster=response.staffDirectory||[];window.TXTURSalesGrowth?.setRoster(window.threadCentralRoster);}
      setAccount(response.address);emitStaff();
    }
    return response;
  }
  async function campaignRequest(action,fields={}){
    const response=await fetch(hosted?'/thread-campaigns':'http://127.0.0.1:60482/thread-campaigns',{
      method:'POST',headers:{'Content-Type':'application/json',...(!hosted&&{'X-TXTUR-Sales':window.txturSalesBridgeToken})},
      body:JSON.stringify({...fields,action,browser,outlookPort:activePort}),
      signal:AbortSignal.timeout(['submitLobTest','submitCampaignProof','deliverySandbox'].includes(action)?150000:['checkReports','checkOwnReports'].includes(action)?75000:action==='homeownerAppointment'?65000:15000),
    });
    if(response.ok&&['downloadDryRun','downloadLobTest','downloadCampaignArt','downloadCampaignPreview'].includes(action))return response.blob();
    const result=await response.json();
    if(!response.ok)throw Error(result.detail||'Campaigns could not load.');
    return result;
  }
  async function connect(container,{teamsFiles=false,calendar=false,address}={}){
    if(!teamsFiles&&!calendar)setAccount();
    let includeTeamsFiles=teamsFiles,includeCalendar=calendar;
    if(teamsFiles||calendar){
      try{
        const previous=await call('status',{},activePort);
        includeTeamsFiles ||= Boolean(previous.teamsFiles);
        includeCalendar ||= Boolean(previous.calendar);
      }catch{}
    }
    const session=crypto.randomUUID();
    const {url}=await call('connect',{teamsFiles:includeTeamsFiles,calendar:includeCalendar},updatedPort,session);
    const link=document.createElement('a');
    link.href=url;
    link.target='_blank';
    link.rel='noopener noreferrer';
    link.textContent='Open Microsoft sign-in';
    container.replaceChildren(link);
    link.focus();
    try{
      for(let attempt=0;attempt<120;attempt++){
        await new Promise(resolve=>setTimeout(resolve,1500));
        if(!container.isConnected||container.closest('dialog:not([open])'))throw Error('Sign-in window closed.');
        const status=await call('status',{},updatedPort,session);
        if(status.address){
          if(address&&status.address.toLowerCase()!==address)throw Error('Choose the same work account to enable the requested Microsoft access.');
          if(teamsFiles&&!status.teamsFiles)throw Error('Microsoft did not grant Teams file access.');
          if(calendar&&!status.calendar)throw Error('Microsoft did not grant calendar access.');
          activePort=updatedPort;
          browser=session;sessionStorage.setItem(key,browser);
          sessionStorage.setItem(versionKey,'5');
          if(status.managed){staffProfile=status.staff||null;centralAdmin=Boolean(status.centralAdmin);recoveryAdmin=Boolean(status.recoveryAdmin);window.threadCentralRoster=status.staffDirectory||[];window.TXTURSalesGrowth?.setRoster(window.threadCentralRoster);}
          setAccount(status.address);emitStaff();
          return status;
        }
        if(status.error)throw Error(status.error);
      }
      throw Error('Microsoft sign-in timed out. Try Connect Microsoft again.');
    }finally{link.remove();}
  }
  async function staffSignIn(pin){
    const result=await call('staffPinSignIn',{pin},activePort);
    staffSession=result.session;sessionStorage.setItem('txtur-thread-staff-session',staffSession);staffProfile=result.staff;
    await request('status');return staffProfile;
  }
  async function staffSignOut(){
    await call('staffPinSignOut',{},activePort);
    sessionStorage.removeItem('txtur-thread-staff-session');staffSession='';staffProfile=null;
    centralAdmin=false;recoveryAdmin=false;setAccount('');emitStaff();
  }
  window.TXTUROutlookMail={request,connect,campaignRequest,staffSignIn,staffSignOut,get accountAddress(){return accountAddress;},
    get staffProfile(){return staffProfile;},get staffAddress(){return staffProfile?.email||accountAddress;},
    get centralAdmin(){return centralAdmin;},get recoveryAdmin(){return recoveryAdmin;}};
  // Hosted Thread already knows the person from their Microsoft sign-in, so it never asks for a PIN.
  if(hosted)document.addEventListener('DOMContentLoaded',()=>request('status').catch(()=>{}));
  else if(window.txturCentralStaffEnabled)document.addEventListener('DOMContentLoaded',()=>{
    const gate=document.createElement('dialog');gate.className='growth-dialog';gate.setAttribute('aria-label','Staff sign in');
    const form=document.createElement('form');form.innerHTML='<h2>Sign in to Thread</h2><label>Four-digit PIN<input type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off" required></label><button type="submit">Sign in</button>';
    const message=document.createElement('p');message.setAttribute('role','status');
    const microsoft=document.createElement('button');microsoft.type='button';microsoft.textContent='Sign in with Microsoft';
    const link=document.createElement('div');gate.append(form,microsoft,link,message);document.body.append(gate);
    const switcher=document.createElement('button');switcher.type='button';switcher.textContent='Switch staff';switcher.hidden=true;
    document.querySelector('.masthead > div')?.prepend(switcher);
    function paint(){const authenticated=Boolean(staffProfile||recoveryAdmin);switcher.hidden=!authenticated;if(authenticated&&gate.open)gate.close();if(!authenticated&&!gate.open)gate.showModal();}
    gate.addEventListener('cancel',event=>event.preventDefault());
    form.onsubmit=async event=>{event.preventDefault();const field=form.querySelector('input');try{await staffSignIn(field.value);message.textContent='';paint();}catch(error){message.textContent=error.message;}finally{field.value='';}};
    microsoft.onclick=async()=>{try{await connect(link);paint();if(!staffProfile&&!recoveryAdmin)message.textContent='This account has no active staff profile.';}catch(error){message.textContent=error.message;}};
    switcher.onclick=async()=>{try{await staffSignOut();browser=crypto.randomUUID();sessionStorage.setItem(key,browser);paint();}catch(error){message.textContent=error.message;}};
    window.addEventListener('txtur-staff-account',paint);gate.showModal();request('status').then(paint).catch(error=>{message.textContent=error.message;});
  });
})();
