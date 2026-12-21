(() => {
  const hosted=Boolean(window.threadHosted);
  if(!hosted&&location.protocol!=='file:')return;
  window.TXTURPolishDraft=async (draft,channel,signal)=>{
    const token=window.txturSalesBridgeToken;
    if(!hosted&&!token)throw Error('Thread could not load its local Polish connection. Refresh the beta.');
    let response;
    try{
      response=await fetch(hosted?'/polish':'http://127.0.0.1:60469/polish',{
        method:'POST',headers:{'Content-Type':'application/json',...(!hosted&&{'X-TXTUR-Sales':token})},
        body:JSON.stringify({draft,channel}),signal:AbortSignal.any([signal,AbortSignal.timeout(35000)])
      });
    }catch(error){
      if(signal.aborted)throw error;
      throw Error('Thread could not reach Draft Polish.');
    }
    const result=await response.json();
    if(!response.ok)throw Error(result.error||'Polish couldn’t complete.');
    if(typeof result.text!=='string'||!result.text.trim())throw Error('Polish returned no draft.');
    return result.text;
  };
})();
