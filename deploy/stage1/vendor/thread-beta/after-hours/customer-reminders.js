(() => {
  const storageKey='txtur-customer-reminders-v1';
  const changed='txtur-customer-reminders-changed';
  const dueLabel=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short'});
  const clockLabel=new Intl.DateTimeFormat('en-US',{timeStyle:'short'});

  function dayStart(value){
    const date=new Date(value);
    date.setHours(0,0,0,0);
    return date;
  }
  function reminderPhase(record,now){
    if(record.done)return 'completed';
    const day=dayStart(record.due);
    const today=dayStart(now);
    if(day>today)return 'scheduled';
    return day<today?'overdue':'today';
  }
  function nextDay(now){
    const date=dayStart(now);
    date.setDate(date.getDate()+1);
    return date;
  }

  function remindersFor(records,owner,customer,canonical){
    return records.filter(record=>record.owner===owner&&
      (customer==null||canonical(record.customer)===canonical(customer)))
      .sort((a,b)=>a.due.localeCompare(b.due)||a.id.localeCompare(b.id));
  }

  function create({element:el,button,getOwner,canonical,findCustomer,openCustomer,refresh}){
    let taskTimer;
    function read(){
      try{
        const records=JSON.parse(localStorage.getItem(storageKey));
        return Array.isArray(records)?records:[];
      }catch{return [];}
    }
    function save(record){
      const records=read().filter(item=>item.id!==record.id);
      try{localStorage.setItem(storageKey,JSON.stringify([...records,record]));}
      catch{return false;}
      return true;
    }
    function rows(customer){
      return remindersFor(read(),getOwner(),customer,canonical);
    }
    function announce(){
      window.dispatchEvent(new Event(changed));
    }
    function localValue(value){
      if(!value)return '';
      const date=new Date(value);
      return new Date(date.getTime()-date.getTimezoneOffset()*60000).toISOString().slice(0,16);
    }
    function edit(contact,previous,origin){
      const owner=getOwner();
      const dialog=el('dialog',null,'contact-merge-dialog customer-reminder-dialog');
      const heading=el('h3',previous?'Edit customer reminder':'Add customer reminder');
      heading.id='customer-reminder-title';
      dialog.setAttribute('aria-labelledby',heading.id);
      const form=el('form');
      const due=el('input');
      due.type='datetime-local';
      due.required=true;
      due.value=localValue(previous?.due);
      const dueWrap=el('label','Remind me on');
      dueWrap.append(due);
      const memo=el('textarea');
      memo.rows=4;
      memo.required=true;
      memo.maxLength=1000;
      memo.value=previous?.memo||'';
      const memoWrap=el('label','Memo');
      memoWrap.append(memo);
      const status=el('p');
      status.setAttribute('role','status');
      const submit=el('button','Save reminder','primary-action');
      submit.type='submit';
      const actions=el('div',null,'workspace-actions');
      actions.append(submit,button('Cancel',()=>dialog.close()));
      form.append(dueWrap,memoWrap,status,actions);
      let saved=false;
      form.onsubmit=event=>{
        event.preventDefault();
        if(getOwner()!==owner){status.textContent='The signed-in account changed. Reopen this reminder to continue.';return;}
        const at=new Date(due.value);
        if(!Number.isFinite(at.getTime())||localValue(at)!==due.value||!memo.value.trim()){
          status.textContent='Enter a valid date and time and a memo.';
          return;
        }
        saved=save({id:previous?.id||crypto.randomUUID(),customer:previous?.customer??contact.id,
          owner,due:at.toISOString(),memo:memo.value.trim(),done:previous?.done||false});
        if(!saved){status.textContent='Thread could not save this reminder in this browser.';return;}
        dialog.close();
      };
      dialog.append(heading,el('p',contact.name),form);
      dialog.addEventListener('close',()=>{
        dialog.remove();
        if(saved){announce();refresh();}
        if(origin?.isConnected)origin.focus();
        else document.querySelector('[data-customer-reminder-add]')?.focus();
      },{once:true});
      document.body.append(dialog);
      dialog.showModal();
      (previous?memo:due).focus();
    }
    function item(record,contact,inTasks,notice,now=Date.now()){
      const row=el('div',null,'task-row customer-reminder-item');
      if(inTasks&&contact){
        row.append(button(contact.name,()=>openCustomer(contact)));
      }
      const date=new Date(record.due);
      const phase=reminderPhase(record,now);
      const label=phase==='today'?'Today at '+clockLabel.format(date):
        ({completed:'Completed',overdue:'Overdue',scheduled:'Scheduled'}[phase])+' · '+dueLabel.format(date);
      row.append(el('small',label,'task-source'),
        el('p',record.memo));
      const actions=el('div',null,'workspace-actions');
      if(!inTasks&&contact)actions.append(button('Edit',event=>edit(contact,record,event.currentTarget)));
      actions.append(button(record.done?'Reopen':'Complete',()=>{
        if(record.owner!==getOwner())return;
        if(!save({...record,done:!record.done})){
          notice.textContent='Thread could not update this reminder in this browser.';
          return;
        }
        announce();
        if(!inTasks)refresh();
      }));
      row.append(actions);
      return row;
    }
    function profilePanel(contact){
      const section=el('section',null,'customer-reminder-panel');
      const header=el('header',null,'customer-reminder-heading');
      const add=button('Add reminder',event=>edit(contact,null,event.currentTarget));
      add.dataset.customerReminderAdd='';
      header.append(el('h4','Customer reminders'),add);
      section.append(header);
      const notice=el('p');
      notice.setAttribute('role','status');
      const records=rows(contact.id);
      const open=records.filter(record=>!record.done);
      const completed=records.filter(record=>record.done);
      section.append(...open.map(record=>item(record,contact,false,notice)));
      if(!open.length)section.append(el('small','No open reminders.'));
      if(completed.length){
        const history=el('details');
        history.append(el('summary','Completed reminders'),...completed.map(record=>item(record,contact,false,notice)));
        section.append(history);
      }
      section.append(notice);
      return section;
    }
    function renderTasks(){
      const shelf=document.getElementById('customer-reminder-tasks');
      const main=document.getElementById('customer-reminders-due');
      if(!shelf||!main)return;
      clearTimeout(taskTimer);
      const records=rows();
      const now=Date.now();
      const due=[],upcoming=[],completed=[];
      for(const record of records){
        const phase=reminderPhase(record,now);
        (phase==='completed'?completed:phase==='scheduled'?upcoming:due).push(record);
      }
      if(due.length||upcoming.length)taskTimer=setTimeout(renderTasks,nextDay(now).getTime()-now);
      const notice=el('p');
      notice.setAttribute('role','status');
      const renderItem=record=>item(record,findCustomer(canonical(record.customer)),true,notice,now);
      main.hidden=!due.length;
      main.replaceChildren(...due.map(renderItem));
      shelf.hidden=!records.length;
      const organizer=el('details');
      const previous=shelf.firstElementChild;
      organizer.open=Boolean(previous?.open);
      organizer.append(el('summary','Customer reminders · '+upcoming.length+' upcoming'),
        ...upcoming.map(renderItem));
      if(!upcoming.length)organizer.append(el('small','No upcoming reminders.'));
      if(completed.length){
        const history=el('details');
        history.open=Boolean(previous?.querySelector('details')?.open);
        history.append(el('summary','Completed reminders'),...completed.map(renderItem));
        organizer.append(history);
      }
      shelf.replaceChildren(organizer);
      (due.length?main:shelf).append(notice);
    }
    window.addEventListener(changed,renderTasks);
    window.addEventListener('txtur-microsoft-account',renderTasks);
    window.addEventListener('storage',event=>{if(event.key===storageKey)renderTasks();});
    window.addEventListener('focus',renderTasks);
    document.addEventListener('txtur:comms-home',renderTasks);
    renderTasks();
    return {profilePanel};
  }

  const api={create,remindersFor,reminderPhase,nextDay};
  if(typeof module==='object')module.exports=api;
  if(typeof window!=='undefined')window.TXTURCustomerReminders=api;
})();
