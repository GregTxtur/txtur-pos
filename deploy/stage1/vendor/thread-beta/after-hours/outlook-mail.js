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
  let activePort=version==='5'?updatedPort:version==='4'?60476:version==='3'?60475:version==='2'?60474:version==='1'?60473:60465;
  async function call(action,fields,port,session=browser){
    let response;
    try{
      response=await fetch(hosted?'/mail':'http://127.0.0.1:'+port+'/mail',{
        method:'POST',headers:{'Content-Type':'application/json',...(!hosted&&{'X-TXTUR-Sales':window.txturSalesBridgeToken})},
        body:JSON.stringify({browser:session,action,...fields}),signal:AbortSignal.timeout(fields.files?.length?110000:35000)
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
    if(action==='status')setAccount(response.address);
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
          setAccount(status.address);
          return status;
        }
        if(status.error)throw Error(status.error);
      }
      throw Error('Microsoft sign-in timed out. Try Connect Microsoft again.');
    }finally{link.remove();}
  }
  window.TXTUROutlookMail={request,connect,campaignRequest,get accountAddress(){return accountAddress;}};
})();
