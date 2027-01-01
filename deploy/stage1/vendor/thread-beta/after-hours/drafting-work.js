(() => {
  const marks={Layout:'M3 3h18v18H3zM3 13h9V3m0 10h9',Review:'M4 5h12v15H4zM8 9h5m-5 4h5m-5 4h5m3-9h5v14H9',Invoice:'M5 3h10l4 4v14H5zM15 3v5h4M8 12h8m-8 4h8',Appointment:'M4 5h16v15H4zM8 3v4m8-4v4M4 10h16m-9 5h2'};
  function el(tag,text,className){const n=document.createElement(tag);if(text!=null)n.textContent=text;if(className)n.className=className;return n;}
  function button(text,run){const n=el('button',text);n.type='button';n.onclick=run;return n;}
  function field(label,type,value=''){const wrap=el('label',label),input=el('input');input.type=type;input.value=value;wrap.append(input);return [wrap,input];}
  const nowDate=()=>{const p=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());return ['year','month','day'].map(k=>p.find(x=>x.type===k).value).join('-');};
  const offsetDay=(day,n)=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  const dueText=a=>{if(!a?.effectiveDue)return '';const today=nowDate(),day=a.effectiveDue;const difference=Math.round((Date.parse(day)-Date.parse(today))/86400000);return a.urgency==='Waiting'?'Paused':difference<0?difference===-1?'Was due yesterday':`${-difference} days overdue`:difference===0?'Due today':`Due ${new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(day))}`;};
  function icons(data){
    const row=el('div',null,'drafting-icon-row');
    for(const [name,path] of Object.entries(marks)){
      const evidence=data.icons?.[name];if(!evidence)continue;
      const active=evidence.status==='Shared';const badge=el('span',null,'drafting-icon '+(active?'shared':'internal'));
      const detail=name==='Appointment'?(active?'Confirmed':'Proposed'):(active?'Shared with client':'Saved internally');
      const label=`${name} · ${detail}`;badge.title=label;badge.setAttribute('aria-label',label);
      const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
      const shape=document.createElementNS(svg.namespaceURI,'path');shape.setAttribute('d',path);svg.append(shape);
      badge.append(svg,el('span',name));row.append(badge);
    }
    return row;
  }
  function card(row,person,salesLabel,open){
    const data=row.drafting,headline=data.headline;const card=button('',open);card.className='review-row sales-card drafting-card';
    card.dataset.status=data.urgency;card.dataset.recordKey=row.key||row.id;
    card.append(el('small',data.urgency,'sales-status'),el('strong',row.project),el('span',person.name,'drafting-card-customer'));
    const main=el('div',null,'drafting-card-action');main.append(el('strong',headline?.title||'No open commitment'),el('small',dueText(headline)));
    if(data.openCount>1)main.append(el('small',`+${data.openCount-1} open`,'drafting-other-actions'));
    const respond=data.actions.find(a=>a.kind==='Respond'&&a.status==='Open');
    if(respond){const badge=el('small','Respond · '+(respond.urgency==='Upcoming'?'pending':respond.urgency),'drafting-response-flag');badge.dataset.urgency=respond.urgency;card.append(badge);}
    card.append(main,icons(data),el('small',[salesLabel,data.owner?.name||'Owner not assigned',row.store].filter(Boolean).join(' · '),'sales-card-meta'));
    if(data.hold)card.append(el('small','Postponed until '+data.hold.until,'drafting-hold'));
    return card;
  }
  function toEastern(value){
    if(!value)return '';
    const target=new Date(value+'Z').getTime();let estimate=target;
    for(let i=0;i<2;i++){
      const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(estimate));
      const p=k=>parts.find(x=>x.type===k)?.value;const displayed=Date.parse(`${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}:00Z`);
      estimate+=target-displayed;
    }
    return new Date(estimate).toISOString();
  }
  function panel({row,id,onUpdated,legacy,readonly=false}){
    const root=el('section',null,'drafting-work-panel');let data=row.drafting,working=false;
    const status=el('p',null,'drafting-work-message');status.setAttribute('role','status');
    async function request(action,fields){if(working)return;working=true;status.textContent='';try{
      const result=await window.TXTURSalesLink.request(action,{id,version:data.version,...fields});data=result.opportunity.drafting;row.drafting=data;onUpdated(result.opportunity);draw();
    }catch(error){status.textContent=error.message;}finally{working=false;}}
    const mutate=fields=>request('draftingAction',fields);
    function promptReason(title,required,done){
      const dialog=el('dialog',null,'drafting-confirm-dialog');dialog.setAttribute('aria-label',title);
      const form=el('form');const label=el('label',title);const input=el('textarea');input.rows=3;input.required=required;input.maxLength=500;label.append(input);
      const submit=el('button','Confirm');submit.type='submit';
      form.append(label,submit,button('Cancel',()=>dialog.close()));
      form.onsubmit=event=>{event.preventDefault();const value=input.value.trim();if(required&&!value){input.setCustomValidity('Enter an explanation.');input.reportValidity();return;}dialog.close();done(value);};
      input.oninput=()=>input.setCustomValidity('');dialog.append(form);dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();input.focus();
    }
    function confirmEvent(kind,record,revision='1'){
      const send=reference=>request('draftingConfirm',{kind,record:reference,revision});
      if(!record){promptReason('Enter a reference for the confirmed event',true,send);return;}
      const dialog=el('dialog',null,'drafting-confirm-dialog');dialog.append(el('h3','Confirm client activity'),el('p',`Record this event for revision ${revision}?`),button('Confirm',()=>{dialog.close();send(record);}),button('Cancel',()=>dialog.close()));
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});document.body.append(dialog);dialog.showModal();
    }
    function draw(){
      root.replaceChildren();
      const head=el('div',null,'drafting-panel-header');head.append(el('h4','Where we left off'),el('small',`Owner · ${data.owner?.name||'Needs owner review'}`));
      root.append(head,icons(data));
      const summary=el('p',data.memo||'No project memo yet.');root.append(summary);
      if(legacy?.next||legacy?.due||legacy?.postponed||legacy?.draftingNotes){const previous=el('details');previous.append(el('summary','Earlier browser-local details · retained for review'),el('p',[legacy.next,legacy.due,legacy.postponed?.reason,legacy.draftingNotes].filter(Boolean).join(' · ')));root.append(previous);}
      if(data.hold)root.append(el('p',`Postponed until ${data.hold.until} · ${data.hold.reason}`,'drafting-hold'));
      const open=data.actions.filter(a=>a.status==='Open');root.append(el('h4',`Open commitments · ${open.length}`));
      if(!open.length)root.append(el('p','No open commitments.'));
      for(const a of open){
        const item=el('article',null,'drafting-commitment');item.dataset.urgency=a.urgency;
        item.append(el('strong',a.title),el('small',[a.kind,a.urgency,dueText(a)].filter(Boolean).join(' · ')));
        if(!readonly){const controls=el('div',null,'workspace-actions');
          if(a.id==='attention-flag')controls.append(button('Clear attention',()=>mutate({operation:'clearFlag'})));
          else if(a.id==='hold-review'||a.id==='hold-resume')controls.append(button(a.id==='hold-review'?'Record review':'Resume project',()=>promptReason('Record the reason or outcome',true,memo=>mutate({operation:a.id==='hold-review'?'holdReview':'resume',reason:memo}))));
          else if(a.id==='appointment-reminder')controls.append(button('Appointment details',()=>appointmentEdit.open=true));
          else{
            if(!['Layout','Respond','Invoice'].includes(a.kind))controls.append(button('Complete',()=>promptReason('Record the outcome',a.kind!=='Manual',memo=>mutate({operation:'complete',actionId:a.id,reason:memo}))));
            controls.append(button('Dismiss',()=>promptReason('Why dismiss this commitment?',true,memo=>mutate({operation:'dismiss',actionId:a.id,reason:memo}))));
          }item.append(controls);
        }
        root.append(item);
      }
      const appointmentEdit=el('details');appointmentEdit.className='drafting-appointment-edit';
      if(!readonly){
        const actions=el('div',null,'drafting-panel-actions');
        const add=el('details');add.append(el('summary','Add action'));
        const [titleWrap,title]=field('Commitment','text');title.maxLength=160;
        const [dateWrap,due]=field('Due date','date',nowDate());due.min=nowDate();due.max=offsetDay(nowDate(),data.manualMaxDays||7);
        add.append(titleWrap,dateWrap,button('Save action',()=>mutate({operation:'add',title:title.value,due:due.value})));
        const flag=button(data.flag?'Clear attention':'Flag for attention',()=>{if(data.flag)mutate({operation:'clearFlag'});else promptReason('Why does this project need attention?',true,memo=>mutate({operation:'flag',reason:memo}));});
        const memo=el('details');memo.append(el('summary','Edit memo'));const memoField=el('textarea',data.memo);memoField.value=data.memo||'';memoField.rows=3;memoField.maxLength=1000;memo.append(memoField,button('Save memo',()=>mutate({operation:'memo',memo:memoField.value})));
        const hold=el('details');hold.append(el('summary',data.hold?'Postponement details':'Postpone'));
        if(data.hold){hold.append(el('p',`${data.hold.reason} · Resume ${data.hold.until}`),button('Resume now',()=>promptReason('Why resume this project?',true,why=>mutate({operation:'resume',reason:why}))));}
        else{const [rwrap,why]=field('Reason','text');const [dwrap,until]=field('Reactivation date','date');until.min=offsetDay(nowDate(),1);hold.append(rwrap,dwrap,button('Postpone project',()=>mutate({operation:'postpone',reason:why.value,until:until.value})));}
        appointmentEdit.append(el('summary','Appointment'));
        if(data.appointment)appointmentEdit.append(el('p',`${data.appointment.status} · ${data.appointment.title||''}${data.appointment.start?' · '+new Date(data.appointment.start).toLocaleString('en-US',{timeZone:'America/New_York'}):''}`));
        const [aWrap,aTitle]=field('Appointment title','text',data.appointment?.title||'');
        const localTime=value=>{if(!value)return '';const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(value));const p=k=>parts.find(x=>x.type===k).value;return `${p('year')}-${p('month')}-${p('day')}T${p('hour')}:${p('minute')}`;};
        const [sWrap,start]=field('Starts (ET)','datetime-local',localTime(data.appointment?.start));const [eWrap,end]=field('Ends (ET)','datetime-local',localTime(data.appointment?.end));
        const categoryWrap=el('label','Appointment type'),category=el('select');
        for(const type of ['Other','Showroom consultation','Remote consultation','In-home consultation'])category.append(new Option(type,type));
        category.value=data.appointment?.category||'Other';categoryWrap.append(category);
        const appt=status=>mutate({operation:'appointment',status,title:aTitle.value,start:toEastern(start.value),end:toEastern(end.value),category:category.value});
        appointmentEdit.append(categoryWrap,aWrap,sWrap,eWrap,button('Save proposed',()=>appt('Proposed')),button('Confirm appointment',()=>appt('Confirmed')));
        if(data.appointment&&['Proposed','Confirmed'].includes(data.appointment.status))for(const status of ['Completed','Missed','Cancelled'])appointmentEdit.append(button(status==='Completed'?'Record outcome':status==='Missed'?'Mark missed':'Cancel appointment',()=>promptReason('Record the reason or outcome',true,memo=>mutate({operation:'appointment',status,reason:memo}))));
        actions.append(add,flag,memo,hold,appointmentEdit);root.append(actions);
        const evidence=el('details');evidence.append(el('summary','Confirm client activity'));
        for(const [name,kind] of [['Layout','layoutShared'],['Review','reviewShared']]){
          const icon=data.icons?.[name];if(!icon)continue;
          const rev=icon.revision||'1';evidence.append(el('p',`${name} · latest revision ${rev}${icon.sharedRevision?' · shared revision '+icon.sharedRevision:''}`));
          const selector=el('select');selector.setAttribute('aria-label',name+' revision shared');
          for(const doc of data.documents?.[name]||[]){for(const revision of doc.revisions){const option=new Option(`${doc.title} · Rev ${revision}`,JSON.stringify([doc.record,revision]));option.selected=doc.record===icon.record&&revision===rev;selector.append(option);}}
          if(selector.options.length){evidence.append(selector,button(`Confirm ${name.toLowerCase()} shared`,()=>{const [record,revision]=JSON.parse(selector.value);confirmEvent(kind,record,revision);}));}
        }
        evidence.append(button('Confirm vendor sample request',()=>confirmEvent('samplesRequested')),button('Confirm awaiting customer input',()=>confirmEvent('awaitInput')),button('Confirm payable invoice sent',()=>confirmEvent('invoiceSent')),button('Record payable invoice drafted',()=>confirmEvent('invoiceDrafted')));
        root.append(evidence);
      }
      const history=el('details');history.append(el('summary','Commitment history · '+data.history.length));
      for(const event of [...data.history].reverse())history.append(el('p',`${event.label} · ${event.by} · ${new Date(event.at).toLocaleString('en-US',{timeZone:'America/New_York'})}${event.detail?' · '+event.detail:''}`));
      for(const a of data.actions.filter(a=>a.status!=='Open'))history.append(el('p',`${a.title} · ${a.status} · originally due ${a.due} · owner ${a.ownerAtCreation?.name||'Unassigned'} · ${a.resolvedBy||''} · ${a.reason||''}`));
      root.append(history,status);
    }
    draw();return root;
  }
  window.ThreadDrafting={card,panel};
})();
