(() => {
  const types=[['appointment','Appointments'],['deadline','Pipeline deadlines'],['delivery','Deliveries'],['shift','Staff shifts'],['timeoff','Time off']];
  const dayKey=date=>new Date(Date.UTC(date.getFullYear(),date.getMonth(),date.getDate())).toISOString().slice(0,10);
  const today=()=>{const parts=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());return ['year','month','day'].map(type=>parts.find(p=>p.type===type).value).join('-');};
  const formatDate=value=>new Date(value+'T12:00:00').toLocaleDateString('en-US',{month:'short',day:'numeric',weekday:'short'});
  const formatTime=value=>value ? new Date('2000-01-01T'+value.slice(0,5)+':00').toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}) : '';

  function create({element,button,openProject}) {
    let current=new Date(today()+'T12:00:00');current.setDate(1);
    let selected=today(),enabled=new Set(types.map(([key])=>key)),allStaff=false,deliveryFilter='All delivery types',scope='Everyone',pane='Calendar';
    let data={events:[],staff:[],requests:[],admin:false,me:'',deliveryError:''},busy=false,error='',revision=0,editing=null;
    function bounds(){
      const first=new Date(current.getFullYear(),current.getMonth(),1);first.setDate(first.getDate()-first.getDay());
      const last=new Date(first);last.setDate(last.getDate()+41);
      return {start:dayKey(first),end:dayKey(last)};
    }
    async function read(){
      const generation=++revision;
      busy=true;error='';
      try {
        const range=bounds();
        const result=await bridge('calendarRead',{...range,deliveries:enabled.has('delivery'),allStaff});
        if(generation===revision)data=result;
      }catch(e){if(generation===revision)error=e.message;}
      finally{if(generation===revision)busy=false;}
    }
    async function bridge(action,args){
      if(window.TXTURSalesLink?.request)return window.TXTURSalesLink.request(action,args);
      if(window.TXTUROutlookMail?.request)return window.TXTUROutlookMail.request('projectBridge',{request:{action,...args}});
      throw Error('Connect your signed-in Thread staff account to load Calendar.');
    }
    const mutate=(action,args)=>bridge(action,args);
    function filtered(){
      return data.events.filter(e=>enabled.has(e.kind)&&
        (e.kind!=='delivery'||deliveryFilter==='All delivery types'||['ROA Delivery','RVA Delivery'].includes(e.deliveryType))&&
        (!['shift','timeoff'].includes(e.kind)||scope==='Everyone'||e.staff===data.me))
        .sort((a,b)=>String(a.time||'').localeCompare(String(b.time||''))||a.title.localeCompare(b.title));
    }
    function field(label,type,value='',choices=[]){
      const wrap=element('label',label);const input=element(type==='select'?'select':'input');
      if(type==='select')for(const [key,name] of choices){const option=element('option',name);option.value=key;input.append(option);}else input.type=type;
      input.value=value;wrap.append(input);return {wrap,input};
    }
    function eventsFor(day){return filtered().filter(e=>e.day===day);}
    function eventCard(e,small=false){
      const card=element('article',null,'thread-calendar-event '+e.kind+(small?' compact':''));
      card.append(element('strong',(e.time?formatTime(e.time)+' · ':'')+e.title));
      if(!small){
        if(e.kind==='delivery')card.append(element('small',[e.customer,'Order '+e.order,e.lines+' line'+(e.lines===1?'':'s')].filter(Boolean).join(' · ')));
        else if(e.owner||e.status)card.append(element('small',[e.owner,e.status,e.salesId&&'Sales '+e.salesId].filter(Boolean).join(' · ')));
        if(e.project&&openProject)card.append(button('Open project',()=>openProject(e.project)));
        if(e.kind==='shift'&&data.admin)card.append(button('Edit shift',()=>{editing=e;pane='Staff schedule';mountView();}));
      }
      return card;
    }
    let root;
    function mountView(){
      if(!root?.isConnected)return;root.replaceChildren();
      const header=element('div',null,'calendar-toolbar');
      const intro=element('div');intro.append(element('h3','Schedule'),element('p',window.threadCalendarPreview?'Review build · Live Airtable deliveries · sample pipeline':'Eastern time · staff, sales and logistics','growth-muted'));
      const tabs=element('div',null,'workspace-switcher');
      for(const name of ['Calendar','Staff schedule']){const b=button(name,()=>{pane=name;editing=null;mountView();});b.setAttribute('aria-pressed',String(pane===name));tabs.append(b);}
      header.append(intro,tabs);root.append(header);
      if(error)root.append(element('p',error,'calendar-error'));
      if(data.deliveryError&&enabled.has('delivery'))root.append(element('p',data.deliveryError,'calendar-error'));
      if(pane==='Staff schedule'){schedulePanel();return;}
      const toolbar=element('div',null,'calendar-monthbar');const group=element('div',null,'calendar-monthnav');
      const change=delta=>{current.setMonth(current.getMonth()+delta);selected=dayKey(current);read().then(mountView);mountView();};
      group.append(button('‹',()=>change(-1)),element('h3',current.toLocaleDateString('en-US',{month:'long',year:'numeric'})),button('›',()=>change(1)),button('Today',()=>{current=new Date(today()+'T12:00:00');current.setDate(1);selected=today();read().then(mountView);mountView();}));
      const refresh=button(busy?'Loading…':'Refresh',()=>read().then(mountView));refresh.disabled=busy;toolbar.append(group,refresh);root.append(toolbar);
      const filters=element('div',null,'calendar-filters');
      for(const [key,name] of types){const label=element('label',null,'calendar-filter '+key);const cb=element('input');cb.type='checkbox';cb.checked=enabled.has(key);cb.onchange=()=>{cb.checked?enabled.add(key):enabled.delete(key);if(key==='delivery'&&cb.checked)read().then(mountView);mountView();};label.append(cb,element('span',name));filters.append(label);}
      const delivery=field('Delivery scope','select',deliveryFilter,[['All delivery types','All delivery types'],['Local deliveries','ROA / RVA deliveries']]);delivery.input.onchange=()=>{deliveryFilter=delivery.input.value;mountView();};filters.append(delivery.wrap);
      const staffScope=field('Staff schedule','select',scope,[['Everyone','Everyone'],['Mine','Mine']]);staffScope.input.onchange=()=>{scope=staffScope.input.value;mountView();};filters.append(staffScope.wrap);
      if(data.admin){const pipeline=field('Pipeline','select',allStaff?'All':'Mine',[['Mine','My pipeline'],['All','All pipeline']]);pipeline.input.onchange=()=>{allStaff=pipeline.input.value==='All';read().then(mountView);};filters.append(pipeline.wrap);}
      root.append(filters);
      const body=element('div',null,'calendar-layout'),grid=element('div',null,'calendar-grid');
      for(const weekday of ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'])grid.append(element('div',weekday,'calendar-weekday'));
      const first=new Date(bounds().start+'T12:00:00');
      for(let i=0;i<42;i++){
        const d=new Date(first);d.setDate(d.getDate()+i);const key=dayKey(d);const items=eventsFor(key);
        const cell=element('button',null,'calendar-cell'+(d.getMonth()!==current.getMonth()?' outside':'')+(key===selected?' selected':'')+(key===today()?' today':''));cell.type='button';cell.setAttribute('aria-label',formatDate(key)+' · '+items.length+' events');
        cell.append(element('span',String(d.getDate()),'calendar-daynumber'));
        for(const e of items.slice(0,3)){const chip=element('span',(e.time?formatTime(e.time)+' ':'')+e.title,'calendar-chip '+e.kind);chip.title=e.title;cell.append(chip);}
        if(items.length>3)cell.append(element('small','+'+(items.length-3)+' more','calendar-more'));
        cell.onclick=()=>{selected=key;mountView();};grid.append(cell);
      }
      const agenda=element('aside',null,'calendar-agenda');agenda.append(element('h3',formatDate(selected)));
      const events=eventsFor(selected);agenda.append(element('p',events.length?events.length+' events':'No scheduled events','growth-muted'));
      for(const e of events)agenda.append(eventCard(e));
      if(data.admin)agenda.append(button('Add staff shift',()=>{pane='Staff schedule';editing=null;mountView();}));
      body.append(grid,agenda);root.append(body);
    }
    function schedulePanel(){
      const layout=element('div',null,'calendar-schedule-layout');
      if(data.admin){
        const card=element('section',null,'growth-card calendar-form');card.append(element('h3',editing?'Edit shift':'Add staff shift'));
        const form=element('form');const choices=data.staff.map(p=>[p.email,p.name+' · '+p.market]);
        const person=field('Staff member','select',editing?.staff||choices[0]?.[0]||'',choices),date=field('Date','date',editing?.day||selected),start=field('Start','time',editing?.time||'09:00'),end=field('End','time',editing?.end||'17:00'),location=field('Work location','text',editing?.location||'Showroom');
        for(const f of [person,date,start,end,location]){f.input.required=true;form.append(f.wrap);}
        const submit=element('button',editing?'Save shift':'Add shift');submit.type='submit';const msg=element('p','','growth-muted');form.append(submit,msg);
        form.onsubmit=async event=>{event.preventDefault();if(!form.reportValidity())return;submit.disabled=true;try{await mutate('calendarShiftSave',{id:editing?.id,version:editing?.version,staff:person.input.value,day:date.input.value,start:start.input.value,end:end.input.value,location:location.input.value});editing=null;await read();mountView();}catch(e){msg.textContent=e.message;submit.disabled=false;}};
        if(editing){const identity=editing;form.append(button('Remove shift',async()=>{if(!confirm('Remove this staff shift?'))return;await mutate('calendarShiftRemove',{id:identity.id,version:identity.version});editing=null;await read();mountView();}),button('Cancel',()=>{editing=null;mountView();}));}
        card.append(form);layout.append(card);
      }
      const requestCard=element('section',null,'growth-card calendar-form');requestCard.append(element('h3','Request time off'),element('p','Requests are reviewed here by an administrator.','growth-muted'));
      const form=element('form'),start=field('First day','date',selected),end=field('Last day','date',selected),reason=field('Optional note','text');
      start.input.required=end.input.required=true;form.append(start.wrap,end.wrap,reason.wrap);
      const submit=element('button','Submit request');submit.type='submit';const msg=element('p','','growth-muted');form.append(submit,msg);
      form.onsubmit=async event=>{event.preventDefault();if(!form.reportValidity())return;submit.disabled=true;try{await mutate('calendarTimeOffRequest',{start:start.input.value,end:end.input.value,reason:reason.input.value});await read();mountView();}catch(e){msg.textContent=e.message;submit.disabled=false;}};requestCard.append(form);layout.append(requestCard);
      const review=element('section',null,'growth-card calendar-form calendar-requests');review.append(element('h3',data.admin?'Time-off requests':'My time-off requests'));
      const requests=data.requests.filter(r=>r.status!=='Withdrawn');if(!requests.length)review.append(element('p','No time-off requests this month.','growth-muted'));
      for(const r of requests){const row=element('div',null,'calendar-request-row');row.append(element('strong',r.name+' · '+formatDate(r.start_day)+' – '+formatDate(r.end_day)),element('small',r.status+(r.reason?' · '+r.reason:'')));
        const actions=element('div',null,'workspace-actions');if(r.status==='Pending'){
          if(data.admin)for(const status of ['Approved','Declined'])actions.append(button(status==='Approved'?'Approve':'Decline',async()=>{try{await mutate('calendarTimeOffReview',{id:r.id,status});await read();mountView();}catch(e){error=e.message;mountView();}}));
          if(r.staff===data.me)actions.append(button('Withdraw',async()=>{await mutate('calendarTimeOffWithdraw',{id:r.id});await read();mountView();}));
        }row.append(actions);review.append(row);}
      layout.append(review);root.append(layout);
      const shifts=element('section',null,'growth-card calendar-form');shifts.append(element('h3','Scheduled shifts'));
      for(const shift of data.events.filter(e=>e.kind==='shift').sort((a,b)=>a.day.localeCompare(b.day))) {const line=element('div',null,'calendar-shift-row');line.append(element('span',formatDate(shift.day)),eventCard(shift));shifts.append(line);}root.append(shifts);
    }
    function mount(target){root=element('section',null,'thread-calendar');target.append(root);mountView();read().then(mountView);}
    return {mount};
  }
  window.TXTURCalendar={create};
})();
