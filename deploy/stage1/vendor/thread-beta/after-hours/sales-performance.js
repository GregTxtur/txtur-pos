(() => {
  const element=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;};
  const button=(text,action)=>{const node=element('button',text);node.type='button';node.onclick=action;return node;};
  const request=(action,fields={})=>window.TXTURSalesLink.request(action,fields);
  const money=cents=>cents==null?'—':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(cents/100);
  const percent=value=>value==null?'—':`${value}%`;
  function table(headers,rows){const wrap=element('div',null,'performance-table-wrap'),table=element('table'),head=element('thead'),hr=element('tr'),body=element('tbody');headers.forEach(name=>hr.append(element('th',name)));head.append(hr);for(const fields of rows){const row=element('tr');for(const field of fields){const td=element('td');if(field instanceof Node)td.append(field);else td.textContent=String(field??'—');row.append(td);}body.append(row);}table.append(head,body);wrap.append(table);return wrap;}
  function select(label,options,value){const field=element('select');field.setAttribute('aria-label',label);for(const [id,name] of options){const item=element('option',name);item.value=id;field.append(item);}field.value=value;return field;}
  function input(label,type,value=''){const wrap=element('label',label),field=element('input');field.type=type;field.value=value;wrap.append(field);return [wrap,field];}
  function section(title,note){const panel=element('section',null,'growth-card performance-section');panel.append(element('h3',title));if(note)panel.append(element('p',note,'growth-muted'));return panel;}
  async function mount(target,{reloadDirectory,initialPane='Overview',onPaneChanged}={}){
    const host=element('div',null,'sales-performance'),status=element('p','Loading sales performance…','growth-muted');host.append(status);target.append(host);
    const parts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
    const currentYear=parts.find(part=>part.type==='year').value,currentMonth=currentYear+'-'+parts.find(part=>part.type==='month').value;
    const currentDay=currentMonth+'-'+parts.find(part=>part.type==='day').value;
    let periodMode='month',selectedMonth=currentMonth,selectedYear=currentYear,selectedWeek=currentDay,pane=initialPane,generation=0,showroom='Company-wide',associate='all';
    async function render(){
      const token=++generation;
      try{
        const data=await request('salesPerformance',{period:periodMode,month:selectedMonth,year:selectedYear,week:selectedWeek});if(!host.isConnected||token!==generation)return;host.replaceChildren();
        const top=element('section',null,'growth-card performance-section performance-period');
        const selector=select('Reporting period',[['week','Week'],['month','Month'],['ytd','Year to date'],['year','Full year'],['all','All recorded history']],periodMode);
        const picker=element('input');picker.type=periodMode==='year'?'number':periodMode==='week'?'date':'month';
        picker.setAttribute('aria-label',periodMode==='year'?'Select year':periodMode==='week'?'Select a date in the week':'Select month');
        picker.value=periodMode==='year'?selectedYear:periodMode==='week'?selectedWeek:selectedMonth;
        picker.max=periodMode==='year'?currentYear:periodMode==='week'?currentDay:currentMonth;
        picker.min=periodMode==='year'?'2000':periodMode==='week'?'2000-01-01':'2000-01';picker.hidden=['ytd','all'].includes(periodMode);
        const range=element('div',null,'workspace-actions performance-range');
        const setPeriod=()=>{periodMode=selector.value;render();};
        selector.onchange=setPeriod;
        picker.onchange=()=>{if(!picker.value||!picker.checkValidity())return;if(periodMode==='year')selectedYear=picker.value;else if(periodMode==='week')selectedWeek=picker.value;else selectedMonth=picker.value;render();};
        const marketFilter=select('Showroom',[['Company-wide','Company-wide'],['Richmond','Richmond'],['Roanoke','Roanoke']],showroom);marketFilter.onchange=()=>{showroom=marketFilter.value;associate='all';render();};
        const marketMembers=data.metrics.filter(row=>showroom==='Company-wide'||row.market===showroom);
        if(data.admin){
          const individual=select('Associate',[['all','All associates'],...marketMembers.map(row=>[row.email,row.name])],associate);
          individual.onchange=()=>{associate=individual.value;render();};range.append(marketFilter,individual);
        }
        range.append(selector,picker,button('Current month',()=>{periodMode='month';selectedMonth=currentMonth;selectedYear=currentYear;render();}));
        top.append(element('h2',data.period?.label||'Current month'),range,element('small',data.period?data.period.start+' through '+data.period.end:'','growth-muted'));
        host.append(top);
        const overview=element('div',null,'performance-pane');
        host.append(overview);
        const summary=element('div',null,'performance-summary');
        const visible=marketMembers.filter(row=>associate==='all'||row.email===associate);
        const revenue=data.admin?(data.error?null:associate!=='all'?visible[0]?.monthlyCents:showroom==='Company-wide'?Object.values(data.totals).reduce((sum,value)=>sum+value,0):data.totals[showroom]||0):visible[0]?.monthlyCents;
        const metricsSummary=[['Attributed paid revenue',money(revenue)],['Active pipeline',visible.reduce((sum,row)=>sum+(row.activePipeline||0),0)],
          ['Recorded activity',visible.reduce((sum,row)=>sum+(row.monthlyActivity||0),0)],['Overdue at period end',visible.reduce((sum,row)=>sum+(row.currentlyOverdue||0),0)]];
        for(const [label,value] of metricsSummary){const tile=element('div',null,'growth-card performance-summary-item');tile.append(element('small',label),element('strong',String(value)));summary.append(tile);}
        if(data.metrics.length)overview.append(summary);
        if(data.ambassadorMetrics?.length&&associate==='all'){
          const ambassadors=section('Ambassador lead generation','Introductions and directly initiated projects. Ownership remains with the assigned sales associate.');
          ambassadors.append(table(['Ambassador','Showroom','Leads generated','Assigned','Awaiting review'],
            data.ambassadorMetrics.filter(row=>showroom==='Company-wide'||row.market===showroom).map(row=>[row.name,row.market,row.generated,row.assigned,row.review])));
          overview.append(ambassadors);
        }
        if(!data.admin&&!data.metrics.length)return;
        const metrics=section('Sales performance','Revenue, conversion, activity and speed reflect the selected reporting period. Rolling revenue covers the 90 days ending at the reporting boundary.');
        if(data.error)metrics.append(element('p',data.error,'growth-muted'));
        if(!data.fullOrderHistory&&!data.error)metrics.append(element('p','Historical revenue is limited to available linked orders in the current Shopify snapshot.','growth-muted'));
        if(data.snapshotAt)metrics.append(element('small',`Shopify snapshot ${new Date(data.snapshotAt).toLocaleString()}`,'growth-muted'));
        if(data.admin&&associate==='all'){for(const [market,total] of Object.entries(data.totals).filter(([market])=>showroom==='Company-wide'||market===showroom))metrics.append(element('p',`${market} · linked paid revenue ${money(total)}`));metrics.append(element('small',`${data.unlinked??0} paid orders in this period lack an eligible Sales ID or owner; excluded from individual attribution.`,'growth-muted'));}
        const staffCards=element('div',null,'performance-staff-cards');
        for(const row of visible){
          const card=element('article',null,'performance-person');
          const head=element('div',null,'performance-person-heading');head.append(element('h3',row.name),element('small',row.market));
          if(data.admin)head.append(element('small',row.rotationRank?`Allocation rank ${row.rotationRank}`:'Allocation rank pending','growth-muted'));
          card.append(head);
          const measure=element('div',null,'performance-person-measures');
          for(const [label,value] of [['Revenue',money(row.monthlyCents)],['Showroom revenue share',percent(row.share)],['Active pipeline',row.activePipeline],['Lead conversion',percent(row.leadConversion)],['Drafting conversion',percent(row.draftConversion)],['On-time commitments',percent(row.hygiene)],['Overdue commitments',row.currentlyOverdue],['Median days to sale',row.saleDays??'—']]){
            const item=element('div');item.append(element('small',label),element('strong',String(value??'—')));measure.append(item);
          }
          const details=element('details');details.append(element('summary','Additional activity'),table(['90-day revenue','Overdue days','Missed appointments','Recorded activity','Substantive points'],[[money(row.rollingCents),row.overdueDays,row.missedAppointments,row.monthlyActivity,row.monthlyPoints]]));card.append(measure,details);staffCards.append(card);
        }
        if(!visible.length)staffCards.append(element('p','No staff records for this showroom.','growth-muted'));
        metrics.append(staffCards);
        const speeds=section('Pipeline speed','Median elapsed calendar days through the paid Shopify order’s recorded transaction date. Missing stage evidence is shown as unavailable.');speeds.append(table(['Associate','Lead → Drafting','Drafting → Invoiced','Invoiced → Paid'],visible.map(row=>[row.name,...Object.values(row.stageDurations)])));overview.append(metrics,speeds);
        if(!data.admin)return;
        const queue=await request('leadQueue');if(!host.isConnected||token!==generation)return;
        const review=section(`Consultation and introduction review · ${queue.review.length}`,'Several rooms, an entire home, or unresolved eligibility or market routing require review before the lead enters an associate’s pipeline.');
        if(!queue.review.length)review.append(element('p','No leads awaiting review.','growth-muted'));
        const people=queue.staff,byEmail=Object.fromEntries(people.map(p=>[p.email,p]));
        for(const entry of queue.review){const item=element('article',null,'performance-review'),record=entry.opportunity,info=entry.intake,f=info.fields||{};
          item.append(element('strong',`${record.salesId} · ${record.title}`),element('p',`${info.reason} · ${info.preference||'General interest'} · ${info.scope||'Scope unspecified'} · Follow-up ${info.overdue?'overdue':'due '+info.due}`),element('p',[f.product||f.collection||f.category,f.note,f.address,[f.preferredDate,f.preferredWindow].filter(Boolean).join(' · ')].filter(Boolean).join(' · ')),element('small',`Proposed assignee: ${byEmail[entry.proposed]?.name||'Review required'}`,'growth-muted'));
          if(info.subject||info.body){const details=element('details');details.append(element('summary','Introduction email'),element('strong',info.subject),element('p',info.body,'intro-email-body'));item.append(details);}
          const market=select('Showroom',[['','Choose showroom'],['Richmond','Richmond'],['Roanoke','Roanoke']],entry.market),assignee=select('Assign lead',[['normal','Release to normal allocation'],...people.filter(p=>p.role==='Sales'||p.role==='Management').map(p=>[p.email,`${p.name} · ${p.market}`])],'normal');
          const [reason,reasonField]=input('Reason for discretionary assignment','text');reason.hidden=true;assignee.onchange=()=>reason.hidden=assignee.value==='normal';
          const message=element('p',null,'growth-muted');item.append(market,assignee,reason,button('Assign lead',async()=>{try{await request('leadReview',{id:record.id,market:market.value,assignee:assignee.value,reason:reasonField.value});await reloadDirectory?.();await render();}catch(error){message.textContent=error.message;}}),message);review.append(item);
        }

        const eligibility=section('Sales eligibility and rotation order','Rank only sets the starting order for a new rotation. Every eligible associate receives one turn. Monthly performance establishes the starting order when complete data is available; manual overrides are managed in staff profiles.');
        function staffEditor(person={email:'',name:'',market:'Richmond',role:'Sales',eligibility:[],priority:100}){const form=element('form',null,'performance-staff-form');const [nw,n]=input('Name','text',person.name),[ew,e]=input('Email','email',person.email),[pw,p]=input('Rotation priority','number',person.priority);p.min=0;p.step=1;e.required=n.required=true;e.readOnly=Boolean(person.email);const market=select('Market',[['Richmond','Richmond'],['Roanoke','Roanoke']],person.market),role=select('Role',[['Sales','Sales associate'],['Ambassador','Bistro ambassador'],['Management','Manager']],person.role);const checks=['Showroom','Remote','In-home'].map(type=>{const l=element('label',type),c=element('input');c.type='checkbox';c.checked=person.eligibility.includes(type);l.prepend(c);return [type,l,c];});const submit=element('button','Save profile');submit.type='submit';const status=element('small','');form.append(nw,ew,market,role,pw,...checks.map(x=>x[1]),submit,status);form.onsubmit=async event=>{event.preventDefault();if(!form.reportValidity())return;submit.disabled=true;try{await request('leadStaffSave',{email:e.value,name:n.value,market:market.value,role:role.value,priority:Number(p.value),eligibility:checks.filter(x=>x[2].checked).map(x=>x[0])});await render();}catch(error){status.textContent=error.message;submit.disabled=false;}};return form;}
        if(window.txturCentralStaffEnabled)eligibility.append(element('p','Manage staff identities, qualifications and rotation in Thread → Admin.'));
        else {for(const person of people){const details=element('details');details.append(element('summary',`${person.name} · ${person.market} · ${person.role}`),staffEditor(person));eligibility.append(details);}const add=element('details');add.append(element('summary','Add staff profile'),staffEditor());eligibility.append(add);}
        const contributions=section('Showroom contribution activity','Activity within the selected period is shown independently of attributed paid revenue. These figures support bonus review; they do not change the existing bonus qualification rule.');
        contributions.append(table(['Showroom','Associate','Recorded activity','Activity share','Qualifying points','Point share','Assisting points','Assisted paid orders','Attributed revenue','Revenue share'],
          (data.marketActivity||[]).filter(row=>(showroom==='Company-wide'||row.market===showroom)&&(associate==='all'||row.email===associate)).map(row=>[row.market,row.name,row.activity,percent(row.activityShare),row.points,percent(row.pointShare),row.assistPoints,row.assistedOrders,money(row.cents),percent(row.revenueShare)])));
        overview.append(contributions);
        const credit=section('Transaction attribution',data.attributionRule);
        const markets=select('Filter transaction showroom',[['all','All showrooms'],...[...new Set(data.orders.map(order=>order.market).filter(Boolean))].map(market=>[market,market])],'all');
        const results=element('div'),controls=element('div',null,'workspace-actions');
        controls.append(markets);credit.append(controls,results);
        const displayName=email=>byEmail[email]?.name||email;
        function showTransactions(){
          const orders=data.orders.filter(order=>(markets.value==='all'||order.market===markets.value)&&(showroom==='Company-wide'||order.market===showroom)&&(associate==='all'||order.owner===associate||Object.hasOwn(order.allocations,associate)||order.participants.includes(associate)));
          results.replaceChildren();
          if(!orders.length){results.append(element('p','No linked paid orders in this view.','growth-muted'));return;}
          for(const order of orders){
            const details=element('details'),label=order.confirmed?'Historical attribution':order.review?'Review flagged':'Automatic';
            details.append(element('summary',[order.order,order.salesId&&'Sales ID '+order.salesId,order.market,money(order.cents),label].filter(Boolean).join(' · ')));
            if(order.review)details.append(element('p',order.review,'review-alert'));
            const total=order.totalPoints||0;
            const participants=[...new Set([order.owner,...order.participants,...Object.keys(order.allocations)])];
            details.append(table(['Associate','Role','Points','Contribution share','Revenue attribution','Attributed revenue'],
              participants.map(email=>[displayName(email),email===order.owner?'Primary owner':'Contributor',order.points[email]||0,
                total?percent(Math.round((order.points[email]||0)/total*1000)/10):'—',percent(order.allocations[email]||0),
                money(order.allocationCents?.[email]||0)])));
            const ledger=element('details');ledger.append(element('summary','Recorded activity · '+order.activity.length),
              table(['When','Associate','Action','Details','Points','Reason'],order.activity.map(entry=>[
                new Date(entry.at).toLocaleString('en-US',{timeZone:'America/New_York'}),displayName(entry.email),entry.action,
                entry.detail,entry.points,entry.pointReason])));
            details.append(ledger);results.append(details);
          }
        }
        markets.onchange=showTransactions;showTransactions();
        const routing=element('div',null,'performance-pane');routing.append(review,eligibility);
        const views=[['Overview',overview],['Transactions',credit],['Lead allocation',routing]];
        const navigation=element('div',null,'workspace-switcher');
        const controlsByName=new Map();
        function showPane(name){
          pane=name;onPaneChanged?.(name);for(const [key,view] of views){view.hidden=key!==name;controlsByName.get(key).setAttribute('aria-pressed',String(key===name));}
        }
        for(const [name] of views){const control=button(name,()=>showPane(name));controlsByName.set(name,control);navigation.append(control);}
        top.append(navigation);host.append(credit,routing);showPane(pane);
      }catch(error){if(host.isConnected&&token===generation)host.replaceChildren(element('p',error.message,'growth-muted'));}
    }
    await render();
  }
  function leadPanel(row,onUpdated){const sectionNode=section('Introduction and follow-up','');const info=row.leadIntake;sectionNode.append(element('p',`${info.introduction} · Follow-up ${info.followed?'recorded':'due '+info.due}`));const contents=element('div');sectionNode.append(contents);request('get',{id:row.salesId||row.id}).then(({opportunity})=>{const detail=opportunity.leadIntake;if(!sectionNode.isConnected||!detail)return;const f=detail.fields||{};if(detail.source==='Senior living campaign'){contents.append(element('h4',f.requestType||'Senior living request'));for(const [label,value] of [['Organization',f.company],['Requester',f.name],['Email',f.email],['Phone',f.phone],['Meeting',f.method],['Date',f.date],['Time zone',f.timeZone],['Project details',f.notes],['Campaign',f.campaign],['Link recipient reference',f.recipientReference],['Request ID',f.lastRequestId]])if(value)contents.append(element('p',label+': '+value));if(f.forwarded)contents.append(element('p','Submitted by a different requester using a shared link.'));for(const mail of detail.mail||[])if(mail.kind==='seniorLivingNotification')contents.append(element('p','Nick notification: '+mail.status));}contents.append(element('p',[detail.preference,detail.scope,f.product||f.collection||f.category,f.note,f.address,f.preferredDate,f.preferredWindow].filter(Boolean).join(' · ')));if(detail.body){const draft=element('details');draft.append(element('summary','Introduction email'),element('strong',detail.subject),element('p',detail.body,'intro-email-body'));for(const mail of detail.mail||[])draft.append(element('small',`${mail.kind==='copy'?'Staff copy':'Customer email'} · ${mail.status} ${mail.detail||''}`));contents.append(draft);}if(!detail.followed){const [wrap,note]=input('How did you follow up?','text');const message=element('small','');contents.append(wrap,button('Record follow-up',async()=>{try{const result=await request('leadFollowup',{id:opportunity.id,note:note.value});onUpdated(result.opportunity);}catch(error){message.textContent=error.message;}}),message);}}).catch(error=>contents.append(element('p',error.message,'growth-muted')));return sectionNode;}
  window.TXTURSalesPerformance={mount,leadPanel};
})();
