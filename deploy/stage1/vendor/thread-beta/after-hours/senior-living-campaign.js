(function(){
  function create({element,button,openLead}){
    const canOpen=()=>String(window.TXTUROutlookMail?.staffAddress||window.TXTUROutlookMail?.accountAddress||'').toLowerCase()==='nick@txtur.com';
    let filter='All recipients';
    function mount(parent,{campaignId=null}={}){
      const region=element('section',null,'postcard-workspace');region.append(element('p','Recipient-link activity can reflect a forwarded link. Follow-up remains a staff decision.','growth-muted'));parent.append(region);
      if(!canOpen()){region.append(element('p','Sign in as the campaign owner.'));return;}
      const select=element('select');select.setAttribute('aria-label','Filter recipients');
      for(const value of ['All recipients','Visited','No known visit','Engaged','Submitted request','Eligible for manual follow-up','Suppressed','Do Not Contact']){const option=element('option',value);option.value=value;select.append(option);}select.value=filter;
      const list=element('div');region.append(select,button('Refresh',load),list);select.onchange=()=>{filter=select.value;load();};
      function requestRow(q){const line=element('div',null,'postcard-detail-row');line.append(element('p',`${q.request_type} · ${q.requester_email} · ${q.status}${q.forwarded?' · different requester':''}`),button('Open lead',()=>openLead(q.opportunity)));if(q.status==='Delivery review')line.append(button('Retry notification',async()=>{if(!window.confirm('Confirm you checked the sending mailbox and this notification was not sent.'))return;try{await window.TXTURSalesLink.request('seniorLivingRetryMail',{id:q.id,confirmedNotSent:true});load();}catch(error){line.append(element('p',error.message));}}));return line;}
      async function stopContact(email,reason,into){try{await window.TXTURSalesLink.request('doNotContactAdd',{email,reason});load();}catch(error){into.append(element('p',error.message));}}
      function doNotContactPanel(){
        const box=element('details',null,'growth-card postcard-section');box.append(element('summary','Do Not Contact'),element('p','Applies to every marketing campaign, now and later. Record a request to stop as soon as it arrives.','growth-muted'));
        const email=element('input'),reason=element('input'),rows=element('div');email.type='email';email.placeholder='Email address';email.setAttribute('aria-label','Email address');reason.placeholder='Reason (optional)';reason.setAttribute('aria-label','Reason');
        box.append(email,reason,button('Add to Do Not Contact',()=>stopContact(email.value,reason.value,rows)),rows);
        box.ontoggle=async()=>{if(!box.open)return;try{const {doNotContact}=await window.TXTURSalesLink.request('doNotContactList');rows.replaceChildren();
          for(const entry of doNotContact){const row=element('div',null,'postcard-detail-row');row.append(element('p',`${entry.email} · ${entry.reason} · ${entry.at.slice(0,10)}`),button('Allow contact again',async()=>{const why=window.prompt('Why may this person be contacted again?');if(!why)return;try{await window.TXTURSalesLink.request('doNotContactRemove',{email:entry.email,reason:why,confirmed:true});load();}catch(error){row.append(element('p',error.message));}}));rows.append(row);}
          if(!doNotContact.length)rows.append(element('p','No one is on the list.','growth-muted'));}catch(error){rows.replaceChildren(element('p',error.message));}};
        return box;
      }
      async function load(){list.replaceChildren(element('p','Loading campaign engagement…'));try{
        const data=await window.TXTURSalesLink.request('seniorLivingOverview');if(!list.isConnected)return;list.replaceChildren();
        const campaigns=data.campaigns.filter(c=>!campaignId||c.id===campaignId);
        const outreach=window.TXTURSeniorLivingOutreach?.create({element,button,refresh:load});
        if(outreach)list.append(outreach.panel(data,campaigns));list.append(doNotContactPanel());
        for(const campaign of campaigns){const card=element('section',null,'postcard-section');card.append(element('h4',campaign.name),element('p',`${campaign.recipients.length} recipients`));
          const metrics=element('div',null,'postcard-scoreboard');
          for(const [label,value,target] of [['Recipients',campaign.recipients.length,'All recipients'],['Visited',campaign.recipients.filter(r=>r.visits>0).length,'Visited'],['Engaged',campaign.recipients.filter(r=>r.engaged).length,'Engaged'],['Requests',campaign.recipients.reduce((n,r)=>n+r.requests.length,0),'Submitted request']]){const tile=button('',()=>{filter=target;select.value=target;load();});tile.classList.add('postcard-score');tile.append(element('span',label),element('strong',String(value)));metrics.append(tile);}card.append(metrics);
          const rows=campaign.recipients.filter(r=>({'All recipients':true,'Visited':r.visits>0,'No known visit':r.visits===0,'Engaged':r.engaged,'Submitted request':r.requests.length>0,'Do Not Contact':r.doNotContact,'Eligible for manual follow-up':!r.suppressed&&!r.doNotContact&&r.visits>0&&!r.requests.length,'Suppressed':r.suppressed})[filter]);
          for(const r of rows){const row=element('details',null,'postcard-mailpiece');row.append(element('summary',`${r.organization} · ${r.name} · ${r.visits} visits · ${r.clicks} clicks · ${r.requests.length} requests`));
            row.append(element('p',[r.email,r.geography,r.recipientType,r.doNotContact?'Do Not Contact':r.suppressed?'Suppressed':'Eligible for manual review',r.firstVisit?'First observed visit '+r.firstVisit:'No known visit',r.lastVisit?'Last observed visit '+r.lastVisit:''].filter(Boolean).join(' · ')));
            const link=element('input');link.readOnly=true;link.value=r.url;link.setAttribute('aria-label','Assigned recipient link');row.append(link,button(r.suppressed?'Restore tracking':'Suppress tracking',async()=>{try{await window.TXTURSalesLink.request('seniorLivingSuppress',{id:r.id,suppressed:!r.suppressed});load();}catch(error){row.append(element('p',error.message));}}));
            if(!r.doNotContact)row.append(button('Do Not Contact',()=>{if(window.confirm('Stop all marketing email to '+r.email+'?'))stopContact(r.email,'Asked not to be contacted',row);}));
            for(const q of r.requests)row.append(requestRow(q));card.append(row);
          }
          if(!rows.length)card.append(element('p','No matching recipients.'));list.append(card);
        }
        if(data.directRequests.length){const direct=element('section');direct.append(element('h4','Direct or unattributed requests'));for(const q of data.directRequests)direct.append(requestRow(q));list.append(direct);}
      }catch(error){list.replaceChildren(element('p',error.message));}}
      load();
    }
    return {canOpen,mount};
  }
  window.TXTURSeniorLivingCampaign={create};
})();
