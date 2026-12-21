(() => {
  const get=id=>document.getElementById(id);
  const dialog=get('outreach-drafts-dialog');
  const trigger=get('open-outreach-drafts');
  const count=get('outreach-drafts-count');
  const status=get('outreach-drafts-status');
  const list=get('outreach-drafts-list');
  const reload=get('refresh-outreach-drafts');
  const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text||''});
  const button=(title,run)=>Object.assign(el('button',title),{type:'button',onclick:run});
  let generation=0,editing=null,busy=false;
  const sent=new Set();
  const showCount=total=>{count.textContent=total+' Outlook '+(total===1?'draft':'drafts');};
  const recipients=contacts=>contacts?.map(person=>person.name&&person.name!==person.address?
    person.name+' <'+person.address+'>':person.address).join(', ');
  function renderDraft(row,open){
    const item=el('details');
    item.dataset.id=row.id;
    item.open=open.has(row.id);
    item.append(el('summary',row.title),el('p','To: '+(recipients(row.to)||'No recipient')));
    if(row.cc?.length)item.append(el('p','CC: '+recipients(row.cc)));
    if(row.bcc?.length)item.append(el('p','BCC: '+row.bcc.join(', ')));
    item.append(el('pre',row.body||row.preview||'No message text.'));
    const actions=el('div');actions.className='workspace-actions';
    try {
      const url=new URL(row.url);
      if(url.protocol==='https:'&&['outlook.office.com','outlook.office365.com','outlook.live.com'].includes(url.hostname)){
        const link=el('a','Open draft in Outlook');
        link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';actions.append(link);
      }
    }catch{}
    if(row.revision){
      const edit=button('Edit draft',()=>editDraft(row,item));
      const send=button('Send',()=>{
        if(busy||editing)return;
        const confirm=button('Send now',async()=>{
          if(busy||editing)return;
          busy=true;edit.disabled=confirm.disabled=true;
          try{
            const result=await window.TXTUROutlookMail.request('outreachSend',{id:row.id,revision:row.revision});
            if(!result.accepted)throw Error('Outlook did not confirm acceptance.');
            sent.add(row.id);item.remove();
            showCount(list.querySelectorAll('details').length);
            status.textContent='Outlook accepted the draft for sending.';
          }catch(error){status.textContent=error.message;confirm.disabled=edit.disabled=false;}
          finally{busy=false;}
        });
        actions.replaceChildren(el('span','Send to '+recipients(row.to)+'?'),confirm,
          button('Cancel',()=>actions.replaceChildren(edit,send)));
      });
      send.disabled=!row.to?.length;
      send.className='primary-action';
      actions.prepend(edit,send);
    }else actions.prepend(el('small','Reconnect Microsoft to edit and send from Thread.'));
    item.append(actions);
    return item;
  }
  function editDraft(row,item){
    if(editing||busy)return;
    editing=row.id;
    const subjectLabel=el('label','Subject'),bodyLabel=el('label','Message');
    const subject=Object.assign(el('input'),{value:row.title==='Untitled email'?'':row.title,maxLength:255});
    const body=Object.assign(el('textarea'),{value:row.body||'',rows:9,maxLength:12000,readOnly:!row.bodyEditable});
    subjectLabel.append(subject);bodyLabel.append(body);
    const initialSubject=subject.value,initialBody=body.value;
    const actions=el('div');actions.className='workspace-actions';
    const cancel=button('Cancel edits',()=>{editing=null;item.replaceWith(renderDraft(row,new Set([row.id])));});
    const save=button('Save changes',async()=>{
      if(busy)return;
      const changes={id:row.id,revision:row.revision};
      if(subject.value!==initialSubject)changes.subject=subject.value;
      if(!body.readOnly&&body.value!==initialBody)changes.body=body.value;
      if(Object.keys(changes).length===2){cancel.onclick();return;}
      busy=true;save.disabled=cancel.disabled=true;
      try{
        const result=await window.TXTUROutlookMail.request('outreachSave',changes);
        if(!result.saved)throw Error('Outlook did not confirm the save.');
        editing=null;busy=false;
        await refresh();
        status.textContent='Changes saved to the Outlook draft.';
      }catch(error){status.textContent=error.message;}
      finally{busy=false;save.disabled=cancel.disabled=false;}
    });
    save.className='primary-action';
    actions.append(save,cancel);
    item.replaceChildren(el('summary',row.title),el('p','To: '+(recipients(row.to)||'No recipient')),
      subjectLabel,bodyLabel,el('small',body.readOnly?'Open in Outlook to edit the full message.':'Message edits are saved as plain text.'),actions);
    subject.focus();
  }
  async function refresh(){
    if(editing||busy)return;
    const run=++generation;
    const mail=window.TXTUROutlookMail;
    reload.disabled=true;
    status.textContent='Checking Outlook…';
    try {
      if(!mail||!(await mail.request('status')).address)throw Error('Connect Microsoft in Comms to see your Outlook drafts.');
      const {items,folderFound,limitReached}=await mail.request('outreachDrafts');
      if(run!==generation)return;
      if(!folderFound){
        count.textContent='Outlook folder not found';
        status.textContent='Create Agent Outreach inside Drafts in the connected Outlook mailbox.';
        list.replaceChildren();
        return;
      }
      const drafts=items.filter(row=>!sent.has(row.id));
      showCount(drafts.length);
      status.textContent=limitReached?'Showing drafts among the 100 most recently modified items.':
        drafts.length?'':'No unsent drafts in this folder.';
      const open=new Set([...list.querySelectorAll('details[open]')].map(item=>item.dataset.id));
      list.replaceChildren(...drafts.map(row=>renderDraft(row,open)));
    }catch(error){
      if(run!==generation)return;
      count.textContent='Outlook drafts unavailable';
      status.textContent=error.message==='Choose at least one valid project.'?
        'Use Switch Microsoft account in Comms to reconnect to the updated Outlook service.':error.message;
      list.replaceChildren();
    }finally{if(run===generation)reload.disabled=false;}
  }
  trigger.onclick=()=>{dialog.showModal();refresh();};
  dialog.addEventListener('close',()=>{if(!busy)editing=null;});
  reload.onclick=refresh;
  window.TXTUROutreachDrafts={refresh};
})();
