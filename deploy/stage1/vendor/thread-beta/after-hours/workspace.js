(() => {
  const day = 86400000;
  const nowParts = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
  const localPart = type => nowParts.find(part=>part.type===type).value;
  const today = ['year','month','day'].map(localPart).join('-');
  const date = offset => new Date(Date.parse(today) + offset * day).toISOString().slice(0,10);
  const stages = [['Leads',4],['Drafting',0],['Invoiced',1]];
  const stageName = stage => stage===4?'Leads':stage>=1&&stage<=3?'Invoiced':'Drafting';
  const dateOffset = (value,offset) => new Date(Date.parse(value)+offset*day).toISOString().slice(0,10);
  // Fictional walkthrough records stay in the local beta only.
  const samples = rows => window.threadHosted ? [] : rows;
  const contacts = samples([
    {id:1,name:'Morgan Ellis',city:'Richmond',address:'402 Grove Avenue',phone:'804-555-0142'},
    {id:2,name:'Robin Vale',city:'Roanoke',address:'15 Market Street',phone:'540-555-0136'},
    {id:3,name:'Jamie Chen',city:'Richmond',address:'91 Maple Avenue',phone:'804-555-0109'},
    {id:4,name:'Sam Wright',city:'Roanoke'},
    {id:5,name:'Jordan Brooks (sample)',city:'Richmond'},
    {id:6,name:'Avery Brooks',city:'Richmond'},
    {id:7,name:'Casey Bennett',city:'Richmond'},
    {id:8,name:'Drew Harper',city:'Richmond'},
    {id:9,name:'Ellis Monroe',city:'Roanoke'},
    {id:10,name:'Finley Reed',city:'Roanoke'},
    {id:11,name:'Harper James',city:'Roanoke'},
    {id:12,name:'Jules Sutton',city:'Roanoke'},
    {id:13,name:'Logan Price',city:'Roanoke'},
    {id:14,name:'Parker Lane',city:'Richmond'},
    {id:15,name:'Quinn Foster',city:'Richmond'},
    {id:16,name:'Riley Shaw',city:'Roanoke'},
  ]);
  for(const contact of contacts)contact.email=contact.name.split(' (')[0].toLowerCase().replaceAll(' ','.')+'@example.invalid';
  const snapshot = window.threadShopifySnapshot;
  const mailHistory = window.threadOutlookContactHistory;
  const isShopifyContact=contact=>String(contact.id).startsWith('gid://shopify/Customer/');
  const mailPeople = new Map(Object.entries(mailHistory?.people||{}));
  const mailMessages = mailHistory?.messages||[];
  const shopifyEmails=new Set((snapshot?.customers||[]).map(row=>row.defaultEmailAddress?.emailAddress?.trim().toLowerCase()).filter(Boolean));
  const outlookContacts=[...mailPeople].filter(([email,person])=>person.direct&&!shopifyEmails.has(email))
    .map(([email,person])=>({id:'outlook:'+email,name:person.name||email,email,source:'Outlook'}));
  contacts.push(...outlookContacts);
  const messageIndexesFor=contact=>{
    const group=isShopifyContact(contact)?members(contact.id):[contact];
    const indexes=new Set();
    for(const member of group)for(const index of mailPeople.get(member.email?.trim().toLowerCase())?.messages||[])indexes.add(index);
    return [...indexes].sort((a,b)=>b-a);
  };
  const formatAddress=address=>[address?.address1,address?.address2,address?.city,address?.provinceCode,address?.zip,address?.countryCodeV2].filter(Boolean).join(', ');
  const orderCoverage=window.threadHosted?(snapshot?.allOrdersAccess?'Shopify order history. New sales appear within seconds.':'Shopify orders from the last 60 days. New sales appear within seconds. Open the Shopify customer to see older orders.'):
    snapshot?.allOrdersAccess?'Shopify order history through the last import.':'Thread has the recent 60-day Shopify order snapshot. Open the Shopify customer to see older orders.';
  const shopifyContact = row => ({
    id:row.id,name:row.displayName||'Shopify customer',email:row.defaultEmailAddress?.emailAddress,
    address:formatAddress(row.defaultAddress),addresses:(row.addressesV2?.nodes||[]).map(formatAddress).filter(Boolean),
    city:row.defaultAddress?.city,createdAt:row.createdAt
  });
  const shopifyContacts = (snapshot?.customers || []).map(shopifyContact);
  contacts.push(...shopifyContacts);
  const contactById = new Map(contacts.map(row=>[row.id,row]));
  const linksKey='txtur-thread-contact-links-v1';
  let links={};
  try { links=JSON.parse(localStorage.getItem(linksKey))||{}; } catch {}
  function primaryId(id){
    let next=id;
    const visited=new Set();
    while(links[next]&&contactById.has(links[next])&&!visited.has(next)){
      visited.add(next);next=links[next];
    }
    return next;
  }
  const groups=new Map();
  function rebuildGroups(){
    groups.clear();
    for(const contact of shopifyContacts){
      const id=primaryId(contact.id);
      const group=groups.get(id)||[];
      group.push(contact);groups.set(id,group);
    }
  }
  rebuildGroups();
  const members=id=>groups.get(id)||[];
  const addressKey='txtur-thread-default-addresses-v1';
  let addresses={};
  try { addresses=JSON.parse(localStorage.getItem(addressKey))||{}; } catch {}
  const defaultAddress=contact=>addresses[contact.id]||contact.address||members(contact.id).find(member=>member.address)?.address;
  const profileEmail=contact=>contact.email||members(contact.id).find(member=>member.email)?.email;
  function saveLinks(next){
    try {localStorage.setItem(linksKey,JSON.stringify(next));}
    catch {return false;}
    links=next;rebuildGroups();
    return true;
  }
  function sourceRecord(row) {
    const money = row.totalPriceSet?.shopMoney;
    const customer = row.customer?.id;
    return {id:row.name,key:row.id,customer,customerName:row.customer?.displayName,
      source:'Shopify',sourceStatus:row.status,created:row.createdAt?.slice(0,10),
      updated:row.updatedAt,project:row.name,stage:0,total:money?.amount,currency:money?.currencyCode,
      fulfillment:row.displayFulfillmentStatus,transaction:row};
  }
  const handoff = {
    contact:5,draft:'D-1051',
    events:[
      {at:date(-51),author:'Amanda Angela',source:'Outlook',summary:'Confirmed the customer’s room measurements and delivery constraints.',
        body:'Jordan confirmed the wall measures 104 inches. The front entrance has a tight turn, so delivery access needs checking before we finalize.'},
      {at:date(-48),author:'Amanda Angela',source:'Area',summary:'Saved a seating plan with a sofa and two lounge chairs.'},
      {at:date(-46),author:'Amanda Angela',source:'Spec',summary:'Saved the showroom quote and linked it to the customer.'},
      {at:date(-45),author:'Amanda Angela',source:'Outlook',summary:'Customer paused the purchase and asked to keep the quote on file.',
        body:'Jordan asked us to hold the quote while the move date was uncertain. Amanda confirmed the plan and quote could be revisited.'},
      {at:date(-45),author:'Richmond sales',source:'Teams',summary:'Logged the handoff on the customer’s project.'}
    ]
  };
  const seed = samples([
    {id:handoff.draft,customer:handoff.contact,project:'Richmond living room',owner:'Amanda Angela',author:'Amanda Angela',store:'Richmond',stage:1,touch:date(-45),status:'Cold',source:'Spec · Sample',total:4680},
    {id:'LEAD-01',customer:1,project:'Showroom introduction',owner:'You',store:'Richmond',stage:4,source:'Showroom · Sample',touch:date(-1),due:today,next:'Send introduction'},
    {id:'LEAD-02',customer:3,project:'Ambassador handoff',owner:'You',store:'Richmond',stage:4,source:'Ambassador · Sample',created:date(-2),next:'Make contact'},
    {id:'D-1052',customer:6,project:'Sectional layout',owner:'You',store:'Richmond',stage:0,source:'Area · Sample',touch:date(-2),due:today,next:'Confirm dimensions before consultation',flagged:true,total:4100},
    {id:'D-1053',customer:2,project:'Upholstery selections',owner:'You',store:'Roanoke',stage:0,source:'Materials · Sample',touch:date(-8),next:'Check in on fabric samples',total:3200},
    {id:'D-1054',customer:4,project:'Living room package',owner:'You',store:'Roanoke',stage:1,source:'Spec · Sample',touch:date(-18),due:date(26),next:'Follow up after closing',postponed:{reason:'Waiting for house closing',until:date(26),since:date(-18),noContact:true},total:6800},
    {id:'D-1042',customer:7,project:'Living room',owner:'You',store:'Richmond',stage:1,touch:date(-8),due:date(-1),next:'Confirm fabric ETA',promise:true,total:4290},
    {id:'D-1043',customer:8,project:'Guest room',owner:'You',store:'Richmond',stage:0,touch:date(-6),due:date(0),next:'Send layout options',total:2110},
    {id:'D-1044',customer:9,project:'Dining room',owner:'You',store:'Roanoke',stage:2,touch:date(-10),due:date(5),next:'Check in as agreed',waiting:true,total:3600},
    {id:'D-1045',customer:3,project:'Reading room',owner:'',store:'Richmond',stage:0,total:990},
    {id:'D-1046',customer:3,project:'Studio seating',owner:'You',store:'Richmond',stage:1,touch:date(-32),attempts:[date(-29),date(-9)],total:2700},
    {id:'D-1047',customer:10,project:'Window bench',owner:'You',store:'Roanoke',stage:0,created:date(-31),total:1300},
    {id:'D-1048',customer:11,project:'Entry bench',owner:'Tess',store:'Roanoke',stage:2,touch:date(-3),total:990,status:'Lost',reason:'Project paused indefinitely'},
    {id:'D-1049',customer:12,project:'Dining chairs',owner:'You',store:'Roanoke',stage:3,touch:date(-2),total:2400,status:'Converted',order:'1058'},
    {id:'D-1050',customer:13,project:'Media room',owner:'',store:'Richmond',stage:0,total:1600,status:'Unreviewed'},
  ]);
  const orderRecord=row=>({...sourceRecord(row),status:row.displayFinancialStatus||'Status unavailable'});
  const draftRecord=row=>({...sourceRecord(row),status:'Unreviewed',owner:'',store:''});
  const orders = [...samples([{id:'1058',customer:12,project:'Dining chairs',total:2400,status:'Payment pending',fulfillment:'Unfulfilled',draft:'D-1049'}]),
    ...(snapshot?.orders || []).map(orderRecord)];
  const key = 'txtur-thread-worklist-v1';
  let restored={};
  let sampleRevisions={};
  try { restored=JSON.parse(localStorage.getItem(key))||{}; } catch {}
  try { sampleRevisions=JSON.parse(localStorage.getItem('txtur-thread-sample-revisions-v1'))||{}; } catch {}
  const records = [...seed,...(snapshot?.draftOrders || []).map(draftRecord)]
    .map(row=>({...row,...restored[row.key||row.id]}));
  records.push(...samples([
    {...{id:'AREA-01',customer:14,project:'Living room seating plan',owner:'You',store:'Richmond',stage:0,source:'Area · Sample'},...restored['AREA-01']},
    {...{id:'SPEC-01',customer:15,project:'Clive sofa introduction',owner:'You',store:'Richmond',stage:0,source:'Spec introduction · Sample'},...restored['SPEC-01']},
    {...{id:'TRADE-01',customer:16,project:'Harbor Grove lounge package',owner:'You',store:'Roanoke',stage:0,source:'Trade quote · Sample'},...restored['TRADE-01']}
  ]));
  const revisionSeeds={
    [handoff.draft]:{key:'richmond-handoff',notes:['Amanda Angela saved the showroom quote with a sofa and two lounge chairs.']},
    'AREA-01':{key:'area-plan',notes:['Centered the sofa on the fireplace.','Added a chair and left a 36-inch path.']},
    'SPEC-01':{key:'spec-intro',notes:['Introduced the 75-inch Clive.','Added a Crypton Home option.']},
    'TRADE-01':{key:'trade-quote',notes:['Initial schedule listed 12 chairs and four benches.','Revised to 16 chairs and four benches. Freight is open.']}
  };
  const tabs = ['Comms','Sales','Contacts','Orders','Campaigns','Admin'];
  const nav = $('workspace-nav');
  const panel = $('workspace');
  const main = document.querySelector('main');
  let tab = window.threadDraftingPreview?'Sales':'Comms', query = '', scope = 'Mine', queue = 'All active', history = false, disposition = 'All', recentDraftsOnly=false, detail, profile;
  let feedback = '';
  let deliverySandboxOpen=false;
  let salesSection='Pipeline';
  let homeownerData={requests:[],staff:[],market:''};
  let homeownerLoadError='';
  let previewRole='Sales staff', handoffFilter='Customer activity';
  const scoreViews=['Company-wide','Richmond','Roanoke'];
  let scoreView='Company-wide';
  try {
    const savedView=localStorage.getItem('txtur-sales-score-view');
    if(scoreViews.includes(savedView))scoreView=savedView;
  } catch {}
  const person = row => contactById.get(primaryId(row.customer))||{name:row.customerName||'Customer unavailable'};
  const cash = (amount,currency='USD') => amount == null ? '—' : new Intl.NumberFormat('en-US',{style:'currency',currency}).format(amount);
  const age = value => value ? Math.floor((Date.parse(today) - Date.parse(value)) / day) : null;
  const label = value => value ? new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',timeZone:'UTC'}).format(new Date(value)) : '';
  const active = row => !row.status;
  const postponed = row => row.drafting?Boolean(row.drafting.hold):row.postponed?.until > today;
  const pauseReview = row => !row.drafting&&postponed(row)&&age(row.postponed.reviewed||row.postponed.since)>=14;
  const waiting = row => postponed(row)||row.waiting&&row.due>today;
  const effectiveDue = row => {
    if(row.drafting)return row.drafting.headline?.effectiveDue||'';
    const appointment=stageName(row.stage)==='Drafting'?row.draftingAppointment?.split('T')[0]:'';
    return row.postponed?.until||(appointment&&(!row.due||appointment<row.due)?appointment:row.due);
  };
  const review = row => !row.drafting && !waiting(row) && !(row.reviewUntil > today) && (age(row.touch || row.created) ?? 0) >= 30;
  const cooling = row => !row.drafting && !waiting(row) && (age(row.touch) ?? 0) >= 7;
  const overdue = row => !waiting(row)&&effectiveDue(row)&&effectiveDue(row)<today;
  const need = row => row.drafting?row.drafting.urgency:overdue(row)?'Overdue':pauseReview(row)?'Review postponed':postponed(row)?'Postponed':
    waiting(row)?'Waiting':effectiveDue(row)===today?'Due today':row.flagged?'Flagged':
    review(row)?'30-day review':cooling(row)?'Cooling':!row.next?'No next step':'Scheduled';
  const norm = text => String(text || '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g,'');
  function persist(message,row) {
    feedback = message;
    const {status,owner,store,stage,touch,attempts,events,reviewUntil,next,due,waiting,reason,handoffs,postponed,flagged,draftingStatus,draftingDetail,draftingAppointment,draftingNotes}=row;
    restored[row.key||row.id]={status,owner,store,stage,touch,attempts,events,reviewUntil,next,due,waiting,reason,handoffs,postponed,flagged,draftingStatus,draftingDetail,draftingAppointment,draftingNotes};
    try { localStorage.setItem(key, JSON.stringify(restored)); }
    catch { feedback += ' Browser storage is unavailable.'; }
    render();
  }
  function selectOptions(values, current, change, title) {
    const select = element('select');
    select.setAttribute('aria-label', title);
    for (const value of values) { const item = element('option', value); item.selected = value === current; select.append(item); }
    select.onchange = () => change(select.value);
    return select;
  }
  function field(title, type, value='') {
    const wrap = element('label', title);
    const input = element('input'); input.type=type; input.value=value; wrap.append(input);
    return [wrap,input];
  }
  function rowButton(title, copy, run) {
    const row = button('',run);
    row.className='review-row';
    row.append(element('strong',title),element('span',copy));
    return row;
  }
  function viewSwitcher(label, views, selected, change) {
    const group=element('div',null,'workspace-switcher');
    group.setAttribute('role','group');
    group.setAttribute('aria-label',label);
    for(const view of views){
      const control=button(view,()=>{if(view!==selected)change(view);});
      control.setAttribute('aria-pressed',String(view===selected));
      group.append(control);
    }
    return group;
  }
  let salesReturnKey;
  function open(record) {
    if(tab==='Sales'&&!detail&&!profile)salesReturnKey=record.key||record.id;
    detail=record;feedback='';render();$('review-detail')?.focus();
  }
  function backToSales(){
    const key=salesReturnKey||detail?.key||detail?.id;
    detail=profile=undefined;salesReturnKey=undefined;render();
    const card=[...panel.querySelectorAll('[data-record-key]')].find(control=>control.dataset.recordKey===key);
    (card||nav.querySelector('[aria-current="page"]'))?.focus();
  }
  function openProfile(contact) { profile=contact; detail=undefined; render(); $('review-detail')?.focus(); }
  const salesDisplay = row => row.salesNumber ? 'Sales ID '+row.salesNumber : salesReference(row.id);
  function salesReference(id) {
    const uuid = /^SALE-([0-9a-f]{8})-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.exec(id);
    return uuid ? 'SALE-' + uuid[1].toUpperCase() : id;
  }
  const draftingStatuses = [
    {label:'Materials review', match:/\b(samples?|swatches?|materials?|fabrics?|upholstery|finishes?)\b/i,
      icon:'M4 4h10v10H4zM14 8h3v9H8v-3M17 11h3v9h-9v-3'},
    {label:'Awaiting measurements', match:/\b(measur\w*|dimension\w*)\b/i,
      icon:'M4 10h16v5H4zM8 10v2m4-2v3m4-3v2'},
    {label:'Appointment scheduled',
      icon:'M4 5h16v13H4zM8 3v4m8-4v4M4 9h16m-11 4h6'},
    {label:'Layout in progress', match:/\b(layout\w*|floor plans?|line drawings?|seating plans?)\b/i,
      icon:'M4 4h16v16H4zM4 12h8V4m0 12h8'},
    {label:'Quote prep', match:/\b(pric\w*|invoice\w*|quote\w*|estimat\w*)\b/i,
      icon:'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6'},
  ];
  const draftingDetails={
    'Materials review':['Ship samples','Samples taken home'],
    'Appointment scheduled':['In-home consultation','Showroom follow-up'],
  };
  function explicitDraftingStatus(row) {
    return ({Measurements:'Awaiting measurements',Layout:'Layout in progress'})[row.draftingStatus]||row.draftingStatus;
  }
  function draftingWork(row) {
    return draftingStatuses.find(status=>status.label===explicitDraftingStatus(row))||
      draftingStatuses.find(status=>status.match?.test(row.next||''));
  }
  function draftingAppointmentLabel(row) {
    if(draftingWork(row)?.label!=='Appointment scheduled'||!row.draftingAppointment)return '';
    const [date,time]=row.draftingAppointment.split('T');
    const [hour,minute]=time.split(':').map(Number);
    return [row.draftingDetail,label(date)+' at '+(hour%12||12)+':'+String(minute).padStart(2,'0')+(hour<12?' AM':' PM')+' ET'].join(' · ');
  }
  function draftingBadge(status) {
    const badge=element('small',null,'sales-work-type');
    const namespace='http://www.w3.org/2000/svg';
    const icon=document.createElementNS(namespace,'svg');
    icon.setAttribute('viewBox','0 0 24 24');
    icon.setAttribute('aria-hidden','true');
    const shape=document.createElementNS(namespace,'path');
    shape.setAttribute('d',status.icon);
    icon.append(shape);
    badge.append(icon,document.createTextNode(status.label));
    return badge;
  }
  function draftRow(row) {
    if(tab==='Sales'&&row.drafting&&stageName(row.stage)!=='Leads'){
      const card=window.ThreadDrafting.card(row,person(row),salesDisplay(row),()=>open(row));card.setAttribute('aria-current',String(detail===row));return card;
    }
    const appointment=stageName(row.stage)==='Drafting'?draftingAppointmentLabel(row):'';
    const action = postponed(row)
      ?(row.drafting?.hold||row.postponed).reason+' · Resume '+label((row.drafting?.hold||row.postponed).until)
      :appointment||(row.next?row.next+(effectiveDue(row)?' · '+label(effectiveDue(row)):''):row.sourceStatus||'No next step');
    const touch = age(row.touch);
    const control = rowButton(row.salesNumber?salesDisplay(row)+' · '+row.project:row.source==='Shopify'?row.id:salesReference(row.id)+' · '+row.project,person(row).name+' · '+action+(row.promise?' · Customer promise':''),()=>open(row));
    control.setAttribute('aria-current',String(detail===row));
    const status=row.status||need(row);
    control.dataset.status=status;
    const indicator=element('small',status,'sales-status');
    if(tab!=='Sales'){
      if(row.drafting?.actions.some(a=>a.kind==='Respond'&&a.status==='Open'))control.append(element('small','Unresolved customer response','review-alert'));
      control.append(indicator,element('small',row.total==null?'':cash(row.total,row.currency)),
        element('small',[row.source||'Sample',row.owner||'Unassigned',row.store||'Showroom unknown',
          touch==null?'No contact recorded':touch+' days since client contact'].join(' · ')));
      return control;
    }
    const ageText=touch==null?'No contact recorded':touch<=0?'Contact today':touch+' '+(touch===1?'day':'days')+' since contact';
    const temperature=element('small',touch==null?'—':touch<=0?'🔥':'❄ '+touch,'sales-temperature');
    temperature.title=ageText;temperature.setAttribute('aria-label',ageText);
    temperature.dataset.temperature=touch==null?'unknown':touch<=0?'today':'cooling';
    control.classList.add('sales-card');
    if(row.project)control.querySelector('strong').textContent=row.project;
    control.querySelector('span').textContent=action+(row.promise?' · Customer promise':'');
    control.dataset.recordKey=row.key||row.id;
    control.append(indicator,temperature);
    if(stageName(row.stage)==='Drafting'){
      const work=draftingWork(row);
      if(work)control.append(draftingBadge(work));
      if(work?.label==='Materials review'&&row.draftingDetail)
        control.append(element('small',row.draftingDetail,'sales-drafting-detail'));
    }
    if(row.total!=null)control.append(element('small',cash(row.total,row.currency),'sales-card-total'));
    control.append(element('small',[person(row).name,salesDisplay(row),row.source||'Sample',row.owner||'Unassigned',row.store||'Showroom unknown'].join(' · '),'sales-card-meta'));
    return control;
  }
  function searchList(result, draw) {
    const [wrap,input]=field(tab==='Contacts'?'Find a person, email, address, order or draft':'Search by record number or customer','search',query);
    const list=element('div',null,'review-list');
    function update() { query=input.value; draw(list); }
    input.oninput=update; result.append(wrap,list); update();
  }
  const byNumber = new Map();
  function indexNumber(row){
    const number=norm(row.id);
    const linked=byNumber.get(number)||new Map();
    linked.set(row.customer,row);
    byNumber.set(number,linked);
  }
  for(const row of [...records,...orders])indexNumber(row);
  function showRows(list, rows, makeRow, empty) {
    let offset=0;
    list.replaceChildren();
    if(!rows.length){list.append(element('p',empty));return;}
    const more=button('Show more',appendPage);
    function appendPage(){
      more.remove();
      list.append(...rows.slice(offset,offset+30).map(makeRow));
      offset+=30;
      if(offset<rows.length) list.append(more);
    }
    appendPage();
  }
  const contactActivity = new Map();
  function indexActivity(kind,row){
    if(!row.customer)return;
    const activity=contactActivity.get(row.customer)||{orders:[],drafts:[]};
    if(!activity[kind].includes(row))activity[kind].push(row);
    contactActivity.set(row.customer,activity);
  }
  for(const row of orders)indexActivity('orders',row);
  for(const row of records)indexActivity('drafts',row);
  function activityFor(id){
    if(typeof id!=='string')return contactActivity.get(id)||{orders:[],drafts:[]};
    const group=members(id);
    if(!group.length)return contactActivity.get(id)||{orders:[],drafts:[]};
    return {
      orders:group.flatMap(member=>contactActivity.get(member.id)?.orders||[]),
      drafts:group.flatMap(member=>contactActivity.get(member.id)?.drafts||[])
    };
  }
  const contactWeight=contact=>{
    const activity=activityFor(contact.id);
    return Number(Boolean(profileEmail(contact)))*4+Number(Boolean(activity.orders.length))*2+Number(Boolean(activity.drafts.length));
  };
  function shopifyLink(label,resource,id){
    const numeric=id?.match(/\/(\d+)$/)?.[1];
    if(!numeric)return element('span');
    const link=element('a',label);
    link.href='https://admin.shopify.com/store/txtur-living/'+resource+'/'+numeric;
    link.target='_blank';link.rel='noopener noreferrer';
    return link;
  }
  function contactResults(list) {
    const term=norm(query);
    const linked=byNumber.get(term);
    const matches=contacts.filter(contact=>primaryId(contact.id)===contact.id).map(contact=>{
      const group=isShopifyContact(contact)?members(contact.id):[contact];
      const exact=group.map(member=>linked?.get(member.id)).find(Boolean)||group.flatMap(member=>activityFor(member.id).drafts).find(row=>term&&(norm(row.salesNumber)===term||norm(row.project).includes(term)||(row.titleAliases||[]).some(title=>norm(title).includes(term))));
      const identity=group.flatMap(member=>[member.name,member.email,member.city,defaultAddress(member),...(member.addresses||[]),member.phone]);
      return {contact,exact,matched:exact||!term||identity.some(value=>norm(value).includes(term))};
    }).filter(row=>row.matched);
    if(term)matches.sort((a,b)=>Number(Boolean(b.exact))-Number(Boolean(a.exact))||
      Number(norm(profileEmail(b.contact))===term)-Number(norm(profileEmail(a.contact))===term)||
      Number(norm(b.contact.name)===term)-Number(norm(a.contact.name)===term)||
      contactWeight(b.contact)-contactWeight(a.contact)||a.contact.name.localeCompare(b.contact.name));
    if(!term){
      matches.sort((a,b)=>a.contact.name.localeCompare(b.contact.name)||contactWeight(b.contact)-contactWeight(a.contact));
      list.replaceChildren(button('Browse contacts · '+matches.length,()=>showRows(list,matches,makeRow,'No contacts available.')));
      return;
    }
    showRows(list,matches,makeRow,'No matching contacts.');
    function makeRow({contact,exact}){
      const activity=activityFor(contact.id);
      const row=rowButton(contact.name,[contact.city,profileEmail(contact)||'No email on file',exact?'Matched '+exact.id:null].filter(Boolean).join(' · '),()=>openProfile(contact));
      row.setAttribute('aria-current',String(profile===contact));
      if(isShopifyContact(contact)){
        row.append(element('small',[
          'Shopify customer '+contact.id.split('/').at(-1),
          members(contact.id).length>1?members(contact.id).length+' linked profiles':null,
          activity.orders.length+' recent '+(activity.orders.length===1?'order':'orders'),
          activity.drafts.length+' open '+(activity.drafts.length===1?'draft':'drafts')
        ].filter(Boolean).join(' · ')));
      }
      if(contact.source==='Outlook')row.append(element('small','Outlook contact · '+messageIndexesFor(contact).length+' messages'));
      return row;
    }
  }
  function monthlySales(){
    const aside=element('aside',null,'sales-month');
    const monthFormatter=new Intl.DateTimeFormat('en-CA',{year:'numeric',month:'2-digit',timeZone:'America/New_York'});
    const month=monthFormatter.format(new Date());
    const paid=orders.filter(row=>{
      const timestamp=row.transaction?.processedAt||row.transaction?.createdAt;
      return row.source==='Shopify'&&row.status==='PAID'&&!row.transaction.cancelledAt&&timestamp&&
        monthFormatter.format(new Date(timestamp))===month;
    });
    const company=scoreView==='Company-wide';
    const attributed=paid.filter(row=>scoreViews.slice(1).includes(row.transaction.retailLocation?.name));
    const included=company?paid:attributed.filter(row=>row.transaction.retailLocation.name===scoreView);
    const totals=new Map();
    for(const row of included){
      const currency=row.currency||'USD';
      totals.set(currency,(totals.get(currency)||0)+Number(row.total||0));
    }
    aside.append(element('h3','This month'),element('small',company?window.threadHosted?'Company-wide · Shopify':'Company-wide · Shopify snapshot':scoreView+' showroom'));
    for(const [currency,total] of totals)aside.append(element('strong',cash(total,currency)));
    const goal=monthlyGoal(scoreView);
    const hasSalesData=Array.isArray(snapshot?.orders)&&(company||attributed.length>0);
    const hasUSD=hasSalesData&&(!included.length||totals.has('USD'))&&included.every(row=>
      (row.currency||'USD')!=='USD'||row.total!=null&&row.total!==''&&Number.isFinite(Number(row.total)));
    const metrics=element('div',null,'sales-month-metrics');
    if(goal)metrics.append(element('small','Goal '+cash(goal).replace(/\.00$/,'')));
    if(hasUSD&&goal){
      const total=totals.get('USD')||0;
      const percent=Math.max(0,total/goal*100);
      aside.style.setProperty('--sales-progress',Math.min(percent,100)+'%');
      const label=new Intl.NumberFormat('en-US',{maximumFractionDigits:3}).format(percent)+'%';
      const progress=element('span',label,'sales-month-percent');
      progress.setAttribute('role','progressbar');
      progress.setAttribute('aria-label','Monthly sales goal');
      progress.setAttribute('aria-valuemin','0');
      progress.setAttribute('aria-valuemax',String(goal));
      progress.setAttribute('aria-valuenow',String(Math.min(Math.max(total,0),goal)));
      progress.setAttribute('aria-valuetext',cash(total)+' of '+cash(goal)+' · '+label);
      metrics.append(progress);
      if(!totals.has('USD'))aside.insertBefore(element('strong',cash(0)),aside.children[2]||null);
    }
    if(metrics.childElementCount)aside.append(metrics);
    if(hasSalesData){
      aside.append(element('p',included.length+' paid '+(included.length===1?'order':'orders')));
      if(!hasUSD)aside.append(element('small','USD sales total unavailable.'));
      if(!company&&attributed.length<paid.length)aside.append(element('small','Includes orders with a verified showroom.'));
    }else{
      aside.append(element('p',company?'Shopify sales totals are unavailable.':'Showroom totals need location data from Shopify.'));
    }
    if(!goal)aside.append(element('small','Monthly goal unavailable.'));
    if(company)aside.append(salesGoalSettings());
    aside.append(button('View orders',()=>{tab='Orders';history=false;detail=profile=undefined;query='';render();}));
    return aside;
  }
  function monthlyGoal(view){
    const goalKey='txtur-sales-monthly-goal'+(view==='Company-wide'?'':':'+view);
    try {
      const amount=Number(localStorage.getItem(goalKey));
      if(Number.isFinite(amount)&&amount>0)return amount;
    } catch {}
    return view==='Company-wide'?100000:0;
  }
  function salesGoalSettings(){
    const settings=element('details',null,'sales-goal');
    const [wrap,input]=field('Monthly goal (USD)','number',monthlyGoal('Company-wide'));
    input.min='1';input.step='any';input.required=true;
    const team=selectOptions(scoreViews,'Company-wide',value=>{input.value=monthlyGoal(value)||'';},'Goal team');
    const teamWrap=element('label','Team');teamWrap.append(team);
    settings.append(element('summary','Edit monthly goal'),teamWrap,wrap,
      button('Save goal',()=>{
        if(!input.reportValidity())return;
        const key='txtur-sales-monthly-goal'+(team.value==='Company-wide'?'':':'+team.value);
        try{localStorage.setItem(key,String(Number(input.value)));}catch{return;}
        render();
      }));
    return settings;
  }
  function pipeline(result) {
    const rep=currentSalesRep();
    const mine=row=>row.primaryOwner?row.primaryOwner.email===window.TXTUROutlookMail?.accountAddress?.toLowerCase():row.drafting?row.owner===rep&&Boolean(rep):row.associates?.some(person=>person.email===window.TXTUROutlookMail?.accountAddress?.toLowerCase())||row.owner===rep&&Boolean(rep)||row.owner==='You'&&
      (!rep||rep==='Nick'||!['Sales','Shopify'].includes(row.source));
    const eligible=records.filter(row=>active(row) && (!window.threadDraftingPreview||row.salesNumber) && (scope==='All'||scope==='Mine'&&mine(row)||scope==='Unassigned'&&!row.owner||row.store===scope));
    const filters=element('div',null,'workspace-actions sales-controls');
    const inQueue=(row,kind)=>kind==='All active'||kind==='Postponed'&&postponed(row)||need(row)===kind;
    const queues=['All active','Overdue','Due today','Flagged','Review','Upcoming','Cooling','Review postponed','Postponed','Waiting','No next step','30-day review'];
    const queuePicker=element('select');
    queuePicker.setAttribute('aria-label','Sales status filter');
    queuePicker.id='sales-status-filter';
    for(const name of queues){
      const count=eligible.filter(row=>inQueue(row,name)).length;
      const option=element('option',name===queue?name:name+' · '+count);
      option.value=name;option.selected=name===queue;queuePicker.append(option);
    }
    queuePicker.onchange=()=>{
      queue=queuePicker.value;
      render();$('sales-status-filter')?.focus();
    };
    const createLead=button('+ New sales record',()=>newLead());
    createLead.className='sales-new-lead-trigger';
    const scopePicker=selectOptions(['Mine','Roanoke','Richmond','All','Unassigned'],scope,value=>{
      scope=value;render();$('sales-scope')?.focus();
    },'Sales scope');
    scopePicker.id='sales-scope';
    for(const option of scopePicker.options){if(option.value==='Mine'){option.value='Mine';option.textContent='My work';}if(option.value==='All'){option.value='All';option.textContent='All teams';}}
    filters.append(createLead,scopePicker,queuePicker,
      button('Review recent imported drafts',()=>{tab='Orders';history=true;disposition='Unreviewed';recentDraftsOnly=true;detail=profile=undefined;query='';render();}));
    result.append(filters);
    homeownerQueue(result);
    searchList(result,list=>{
      const priority=['Overdue','Due today','Flagged','Review','Review postponed','30-day review','Cooling','Upcoming','No next step','Scheduled','Waiting','Postponed'];
      const term=norm(query);
      const matches=eligible.filter(row=>inQueue(row,queue)&&
        (!term||[row.id,row.salesNumber,salesDisplay(row),person(row).name,row.project,...(row.titleAliases||[]),row.next,
          row.drafting?.headline?.title|| (stageName(row.stage)==='Drafting'?draftingWork(row)?.label:'')].some(value=>norm(value).includes(term))))
        .sort((a,b)=>priority.indexOf(need(a))-priority.indexOf(need(b))||
          (effectiveDue(a)||'9999').localeCompare(effectiveDue(b)||'9999')||(a.touch||'9999').localeCompare(b.touch||'9999'));
      list.classList.add('review-board');
      list.replaceChildren(monthlySales(),...stages.map(([name])=>{
        const column=element('section',null,'sales-column');
        const cards=matches.filter(row=>stageName(row.stage)===name);
        column.dataset.stage=name.toLowerCase();
        const header=element('header',null,'sales-column-heading');
        header.append(element('h3',name),element('span',String(cards.length),'sales-count'));
        column.append(header,...cards.map(draftRow));
        if(!cards.length)column.append(element('p','No items in this view.'));
        return column;
      }));
    });
  }
  function ordersView(result) {
    const controls=element('div',null,'workspace-actions order-controls');
    controls.append(viewSwitcher('Orders view',['Placed orders','Draft history'],history?'Draft history':'Placed orders',
      value=>{history=value==='Draft history';recentDraftsOnly=false;deliverySandboxOpen=false;query='';render();}));
    if(history) controls.append(selectOptions(['All','Active','Archived','Cold','Lost','Converted','Closed','Unreviewed'],disposition,value=>{disposition=value;recentDraftsOnly=false;render();},'Draft disposition'));
    if(deliverySandbox?.canOpen())controls.append(button(deliverySandboxOpen?'Back to orders':'Airtable delivery sandbox',()=>{deliverySandboxOpen=!deliverySandboxOpen;detail=profile=undefined;render();}));
    result.append(controls);
    if(deliverySandboxOpen&&deliverySandbox?.canOpen()){deliverySandbox.mount(result);return;}
    searchList(result,list=>{
      const rows=(history?records.filter(row=>(disposition==='All'||(row.status||'Active')===disposition||disposition==='Archived'&&['Cold','Lost','Converted','Closed'].includes(row.status))&&(!recentDraftsOnly||row.source==='Shopify'&&(age(row.updated?.slice(0,10)||row.created)??999)<=60)):window.threadHosted?[...orders].sort((a,b)=>(b.created||'').localeCompare(a.created||'')||b.id.localeCompare(a.id,undefined,{numeric:true})):orders)
        .filter(row=>[row.id,row.salesNumber,salesDisplay(row),row.project,...(row.titleAliases||[]),person(row).name,person(row).email,row.status].some(value=>norm(value).includes(norm(query))));
      showRows(list,rows,row=>history?draftRow(row):orderRow(row),'No matching records.');
    });
  }
  function orderRow(row){
    const title=row.source==='Shopify'?row.id:'#'+salesReference(row.id)+' · '+row.project;
    const control=rowButton(title,[row.status,row.fulfillment,cash(row.total,row.currency),
      row.updated?'Updated '+label(row.updated):null].filter(Boolean).join(' · '),()=>open(row));
    control.setAttribute('aria-current',String(detail===row));
    return control;
  }
  function reconcile(contact){
    const section=element('dialog',null,'contact-merge-dialog');
    const title=element('h3','Merge duplicate contact');
    title.id='merge-contact-title';
    section.setAttribute('aria-labelledby',title.id);
    section.append(title,button('Cancel',()=>section.close()));
    const [wrap,search]=field('Find another Shopify profile','search',query.trim()||contact.name);
    const results=element('div',null,'review-list');
    const message=element('p');message.setAttribute('role','status');
    function describe(candidate){
      const activity=activityFor(candidate.id);
      return [profileEmail(candidate)||'No email on file',activity.orders.length+' orders',
        activity.drafts.length+' drafts','Shopify customer '+candidate.id.split('/').at(-1)].join(' · ');
    }
    function compare(candidate){
      results.replaceChildren(element('p','Keep '+contact.name+' · '+describe(contact)),
        element('p','Combine with '+candidate.name+' · '+describe(candidate)),
        button('Confirm merge in Thread',()=>{
          if(!saveLinks({...links,[candidate.id]:contact.id})){message.textContent='This browser could not save the merge.';return;}
          section.close();openProfile(contact);
        }),button('Back to matches',findCandidates));
    }
    function findCandidates(){
      const term=norm(search.value);
      const candidates=term?shopifyContacts.filter(candidate=>candidate.id!==contact.id&&primaryId(candidate.id)===candidate.id&&
        [candidate.name,candidate.email,candidate.id].some(value=>norm(value).includes(term)))
        .sort((a,b)=>Number(norm(b.name)===norm(contact.name))-Number(norm(a.name)===norm(contact.name))||contactWeight(b)-contactWeight(a)):[];
      showRows(results,candidates,candidate=>rowButton(candidate.name,describe(candidate),()=>compare(candidate)),
        term?'No matching profiles.':'Enter a name, email, or customer number.');
    }
    search.oninput=findCandidates;
    section.append(element('p','Review both records before combining their history in Thread.'),wrap,results,message);
    findCandidates();
    return section;
  }
  function transactionDetails(row){
    const transaction=row.transaction;
    const section=element('section',null,'transaction-details');
    section.append(element('h4','Shopify transaction'));
    const date=transaction.processedAt||transaction.createdAt;
    if(date)section.append(element('p','Placed '+timeLabel(date)));
    if(transaction.cancelledAt)section.append(element('p','Canceled '+timeLabel(transaction.cancelledAt)));
    if(row.fulfillment)section.append(element('p','Fulfillment · '+row.fulfillment.replaceAll('_',' ')));
    const shipping=formatAddress(transaction.shippingAddress);
    const billing=formatAddress(transaction.billingAddress);
    if(shipping||billing){
      const addresses=element('details',null,'transaction-addresses');
      addresses.append(element('summary','Shipping and billing'));
      if(shipping)addresses.append(element('strong','Shipping'),element('p',shipping));
      if(billing)addresses.append(element('strong','Billing'),element('p',billing));
      section.append(addresses);
    }
    if(row.sourceStatus)section.append(element('p','Shopify draft status · '+row.sourceStatus.replaceAll('_',' ')));
    if(!transaction.lineItems){
      section.append(element('p','Run a fresh Shopify import to load line items and the price breakdown.'));
      return section;
    }
    section.append(element('h4','Line items'));
    for(const line of transaction.lineItems.nodes){
      const item=element('article');
      const unit=line.originalUnitPriceSet?.shopMoney;
      const total=line.discountedTotalSet?.shopMoney;
      item.append(element('strong',line.name),element('p',[
        'Qty '+line.quantity,line.sku?'SKU '+line.sku:null,
        unit?cash(unit.amount,unit.currencyCode)+' each':null,total?cash(total.amount,total.currencyCode)+' line total':null
      ].filter(Boolean).join(' · ')));
      const attributes=(line.customAttributes||[]).filter(attribute=>attribute.value&&!attribute.key.startsWith('_'));
      if(attributes.length){
        const specs=element('dl');
        for(const attribute of attributes)specs.append(element('dt',attribute.key),element('dd',attribute.value));
        item.append(specs);
      }
      section.append(item);
    }
    if(transaction.lineItems.pageInfo?.hasNextPage)section.append(element('p','Some line items were unavailable in this import.'));
    const totals=element('dl');
    for(const [title,fieldName] of [['Subtotal','subtotalPriceSet'],['Discounts','totalDiscountsSet'],['Shipping','totalShippingPriceSet'],['Tax','totalTaxSet'],['Total','totalPriceSet']]){
      const money=transaction[fieldName]?.shopMoney;
      if(money)totals.append(element('dt',title),element('dd',cash(money.amount,money.currencyCode)));
    }
    section.append(totals);
    return section;
  }
  const emailAddresses = value => (String(value||'').toLowerCase().match(/[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}/g)||[]);
  const outlookEvidence = (window.commsOutlookSnapshot?.items||[]).map(item=>{
    const messages=window.commsOutlookThreads?.[item.id]?.messages||[];
    const bodies=[item.body,...messages.map(message=>message.body)].filter(Boolean);
    const headers=bodies.flatMap(body=>body.split('\n').filter(line=>/^\s*(?:>\s*)*(?:from|to|cc):/i.test(line)));
    return {item,messages,participants:new Set([item.sender,...messages.map(message=>message.sender),...headers].flatMap(emailAddresses)),
      mentions:new Set(bodies.flatMap(emailAddresses))};
  });
  function matchingCorrespondence(contact,record){
    const group=isShopifyContact(contact)?members(contact.id):[contact];
    const emails=new Set(group.flatMap(member=>emailAddresses(member.email)));
    const shopifyNumber=record?.source==='Shopify'&&record.id.match(/^#?([A-Z]*-?\d+)$/i)?.[1];
    const reference=shopifyNumber?new RegExp('(?:#|\\b(?:order|draft|quote)\\s+#?)'+shopifyNumber+'\\b','i'):null;
    return outlookEvidence.flatMap(entry=>{
      const participant=[...emails].some(email=>entry.participants.has(email));
      const mentions=participant||[...emails].some(email=>entry.mentions.has(email));
      if(!mentions)return [];
      const orderMention=reference&&[entry.item.title,entry.item.body,...entry.messages.map(message=>message.body)].some(text=>reference.test(text||''));
      if(record&&!orderMention&&!projectReference(record,entry.item.title,entry.item.body,...entry.messages.map(message=>message.body)))return [];
      return [{...entry,participant}];
    }).sort((a,b)=>Number(b.participant)-Number(a.participant));
  }
  function cleanSubject(subject){
    return String(subject||'').replace(/^(?:(?:re|fw|fwd):\s*)+/i,'').trim()||'Untitled email';
  }
  function emailLandmark(message,subject){
    if(message.ledgerSummary)return message.ledgerSummary;
    const [body]=splitMessage(message.body||message.preview);
    const text=body.replace(/\s+/g,' ').toLowerCase();
    if(/\b(?:fabric|textile) order\b/.test(text)&&/\b(?:placed|ordered|arriv)/.test(text))return 'Shared a fabric order and arrival update.';
    if(/\b(?:attached|enclosed)\b.{0,42}\binvoice\b/.test(text))return 'Sent the invoice for review.';
    if(/\b(?:ltl|white.glove|drop.off)\b/.test(text)&&/\b(?:cost|quote|installation)\b/.test(text))return 'Discussed delivery options and installation pricing.';
    if(/\baddress\s*:/.test(text))return 'Provided an address for the order.';
    if(/\b(?:plugged into|sent to|release to|enter into)\b.{0,45}\b(?:factory|production)\b/.test(text))return 'Shared the next step for releasing the order to production.';
    if(/\b(?:thanks for the update|sounds great|thank you for (?:this|the) (?:prompt )?(?:update|follow.up))\b/.test(text))return 'Acknowledged the update.';
    if(/\b(?:will be in touch|will get back|will follow up)\b/.test(text))return 'Said a follow-up would come after review.';
    if(/\b(?:could you|can you|please)\b/.test(text)&&/\b(?:quote|price|pricing)\b/.test(text))return 'Asked for a quote or pricing details.';
    if(/\b(?:could you|can you|please)\b/.test(text)&&/\b(?:confirm|update|status|delivery)\b/.test(text))return 'Asked for confirmation or a status update.';
    return 'Email about '+cleanSubject(subject)+'.';
  }
  function conversationAction(item){
    tab='Comms';render();openConversation(item);
    const history=$('detail')?.querySelector('.thread-history');
    if(history)history.open=true;
  }
  function messageExpansion(item,message){
    const detail=element('details',null,'timeline-message-expansion');
    const [body]=splitMessage(message.body||message.preview);
    const sender=message.sent?'You':message.sender;
    detail.append(element('summary','Read message'),
      element('small',[sender,cleanSubject(item.title)].filter(Boolean).join(' · ')),
      element('p',body||message.preview||'Message text is unavailable.','timeline-message-body'));
    if(message.truncated)detail.append(element('small','This snapshot has a partial copy. Outlook has the original.'));
    for(const file of message.attachments||[]){
      if(file.name)detail.append(element('small','Attachment · '+file.name));
    }
    const actions=element('div',null,'workspace-actions');
    actions.append(button('Read full conversation',()=>conversationAction(item)));
    const source=message.url||item.outlookUrl;
    try {
      const url=new URL(source);
      if(url.protocol==='https:'&&['outlook.office.com','outlook.office365.com','outlook.live.com'].includes(url.hostname)){
        const link=element('a','Open original in Outlook');
        link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
        actions.append(link);
      }
    }catch{}
    detail.append(actions);
    return detail;
  }
  function archivedMatches(contact,record){
    const number=record?.source==='Shopify'&&record.id.match(/^#?([A-Z]*-?\d+)$/i)?.[1];
    const pattern=number?new RegExp('(?:#|\\b(?:order|draft|quote)\\s+#?)'+number+'\\b','i'):null;
    const messages=messageIndexesFor(contact).map(index=>mailMessages[index]);
    if(!record)return messages;
    const linked=messages.filter(message=>
      pattern&&pattern.test([message.title,message.preview].join(' '))||
      projectReference(record,message.title,message.preview,message.body));
    const conversations=new Set(linked.map(message=>message.thread).filter(Boolean));
    return messages.filter(message=>conversations.has(message.thread)||linked.includes(message));
  }
  function outlookOriginal(source){
    try{
      const url=new URL(source);
      if(url.protocol!=='https:'||!['outlook.office.com','outlook.office365.com','outlook.live.com'].includes(url.hostname))return null;
      const link=element('a','Open original in Outlook');
      link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
      return link;
    }catch{return null;}
  }
  const labelHistoryDate=value=>new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(value));
  const historyDate = new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/New_York'});
  function historyMessage(message){
    const detail=element('details',null,'timeline-message-expansion');
    const from=message.from?.[1]||message.from?.[0];
    detail.append(element('summary','Read message preview'),element('small',[historyDate.format(new Date(message.at)),from].filter(Boolean).join(' · ')),
      element('p',message.preview||'No preview was returned by Outlook.','timeline-message-body'));
    if(message.attachment)detail.append(element('small','Outlook reports an attachment.'));
    const original=outlookOriginal(message.url);
    if(original)detail.append(original);
    return detail;
  }
  const localMessageDetails = new Map(outlookEvidence.flatMap(entry=>entry.messages.map(message=>[
    messageIdentity(message.at,entry.item.title),{item:entry.item,message}
  ])));
  function archivedMessageExpansion(message){
    const cached=localMessageDetails.get(messageIdentity(message.at,message.title));
    return cached?messageExpansion(cached.item,cached.message):historyMessage(message);
  }
  function messageIdentity(at,title){
    return [String(at||'').slice(0,16),cleanSubject(title).toLowerCase()].join('|');
  }
  function communications(contact,record){
    const section=element('details',null,'contact-communications');
    const archived=archivedMatches(contact,record);
    const verified=new Set(archived.map(message=>messageIdentity(message.at,message.title)));
    const matches=matchingCorrespondence(contact,record).filter(entry=>!entry.messages.some(message=>verified.has(messageIdentity(message.at,entry.item.title))));
    const grouped=new Map();
    for(const message of archived){
      const group=grouped.get(message.thread)||[];
      group.push(message);grouped.set(message.thread,group);
    }
    section.append(element('summary',record?(tab==='Sales'?'Project correspondence':'See order correspondence'):'See full Outlook correspondence ('+(matches.length+grouped.size)+')'));
    const empty=element('p',record?'No messages linked to this record.':'No email matches in the current Outlook snapshot.');
    if(record&&tab==='Sales'&&window.TXTUROutlookMail){
      const sent=element('div',null,'transaction-details');
      section.append(sent);
      const load=async()=>{
        const mail=window.TXTUROutlookMail;
        try{
          if(!(await mail.request('status')).address)return;
          const {messages}=await mail.request('history',{projects:[saleId(record)]});
          if(messages.length)empty.remove();
          sent.replaceChildren(...messages.map(message=>{
            const item=element('details');
            item.append(element('summary',message.subject),element('p','Outlook accepted · '+timeLabel(message.sent_at)),
              element('p','To '+message.recipient),element('blockquote',message.body));
            return item;
          }));
        }catch{}
      };
      void load();
    }
    if(!matches.length&&!archived.length){
      section.append(empty);
      return section;
    }
    const entries=[
      ...[...grouped.values()].map(group=>({group})),
      ...matches.map(match=>({match}))
    ];
    const list=element('div',null,'correspondence-list');
    section.append(list);
    section.addEventListener('toggle',()=>{
      if(!section.open||list.children.length)return;
      showRows(list,entries,({group,match})=>{
        const thread=element('details');
        if(group){
          thread.append(element('summary',cleanSubject(group[0].title)+' · '+group.length+' messages'));
          thread.addEventListener('toggle',()=>{
            if(!thread.open||thread.children.length>1)return;
            const messages=element('div');
            thread.append(messages);
            showRows(messages,group.slice().reverse(),archivedMessageExpansion,'No imported messages.');
          });
        }else{
          const {item,messages,participant}=match;
          const last=messages.at(-1);
          thread.append(element('summary',item.title),
            element('small',participant?'Matching email in sender or message headers':'Possible match · email mentioned in message text'),
            element('p',last?emailLandmark(last,item.title):cleanSubject(item.title)),
            button('Read full conversation',()=>conversationAction(item)));
        }
        return thread;
      },'No imported correspondence.');
    });
    return section;
  }
  function openConversation(item){
    window.openThreadConversation(item);
  }
  function sampleHandoffTimeline(row){
    const section=element('section',null,'contact-timeline');
    section.append(element('h4','Shared customer timeline'),element('small','Sample handoff · '+previewRole),
      selectOptions(['Customer activity','My correspondence'],handoffFilter,value=>{handoffFilter=value;render();},'Timeline view'));
    const events=[...handoff.events,...(row.handoffs||[])].filter(event=>handoffFilter!=='My correspondence'||event.mine);
    const list=element('ol',null,'contact-timeline-list');
    for(const event of events.slice().reverse()){
      const entry=element('li');
      entry.append(element('small',[label(event.at),event.author,event.source].join(' · ')),element('strong',event.summary));
      if(event.body&&previewRole==='CRM admin'){
        const original=element('details');
        original.append(element('summary','Read shared email'),element('p',event.body));
        entry.append(original);
      }
      list.append(entry);
    }
    if(!events.length)section.append(element('p','Your correspondence will appear here when linked to this customer.'));
    else section.append(list);
    return section;
  }

  function activityTimeline(contact,activity){
    if(contact.id===handoff.contact)return sampleHandoffTimeline(activity.drafts.find(row=>row.id===handoff.draft));
    const section=element('section',null,'contact-timeline');
    section.append(element('h4','Activity timeline'));
    const events=[];
    const seen=new Set();
    const matches=matchingCorrespondence(contact);
    const archived=archivedMatches(contact);
    const verified=new Set(archived.map(message=>messageIdentity(message.at,message.title)));
    const append=(at,type,title,description,action,email)=>{
      if(Number.isFinite(Date.parse(at)))events.push({at,type,title,description,action,email});
    };
    for(const member of isShopifyContact(contact)?members(contact.id):[contact]){
      append(member.createdAt,'Contact','Shopify profile created');
    }
    for(const row of activity.orders){
      const data=row.transaction;
      append(data?.processedAt||data?.createdAt,'Order',row.id,[cash(row.total,row.currency),row.status].filter(Boolean).join(' · '),()=>open(row));
    }
    for(const row of activity.drafts){
      append(row.transaction?.createdAt,'Draft',row.id,[cash(row.total,row.currency),row.sourceStatus].filter(Boolean).join(' · '),()=>open(row));
    }
    for(const message of archived){
      append(message.at,message.sent?'Email sent':'Email received',
        emailLandmark(message,message.title),message.attachment?'Has attachment':null,null,{archived:message});
    }
    for(const entry of matches){
      for(const message of entry.messages){
        if(verified.has(messageIdentity(message.at,entry.item.title)))continue;
        const id=message.url||[message.at,message.sender,message.preview].join('|');
        if(seen.has(id))continue;
        seen.add(id);
        const attachments=(message.attachments||[]).map(file=>file.name).filter(Boolean);
        append(message.at,message.sent?'Email sent':'Email received',emailLandmark(message,entry.item.title),
          [attachments.length?'Attachments: '+attachments.join(', '):null,
            entry.participant?null:'Possible match'].filter(Boolean).join(' · '),
          null,{item:entry.item,message});
      }
    }
    if(!events.length)section.append(element('p','No dated activity in the current snapshots.'));
    else{
      const list=element('ol',null,'contact-timeline-list');
      const expanded=[];
      if(events.some(event=>event.email)){
        const toggle=button('Expand messages',()=>{
          const next=!expanded.every(entry=>entry.open);
          for(const entry of expanded)entry.open=next;
          toggle.textContent=next?'Collapse messages':'Expand messages';
        });
        toggle.className='timeline-expand-control';
        section.append(toggle);
      }
      events.sort((a,b)=>Date.parse(b.at)-Date.parse(a.at));
      let shown=0;
      const more=button('Show older activity',addPage);
      function addPage(){
        more.remove();
        for(const event of events.slice(shown,shown+35)){
        const entry=element('li');
        entry.append(element('small',historyDate.format(new Date(event.at))+' · '+event.type));
        if(event.action){
          const link=button(event.title,event.action);link.className='timeline-event-link';entry.append(link);
        }else entry.append(element('strong',event.title));
        if(event.description)entry.append(element('p',event.description));
        if(event.email){
          const disclosure=event.email.archived?archivedMessageExpansion(event.email.archived):messageExpansion(event.email.item,event.email.message);
          expanded.push(disclosure);entry.append(disclosure);
        }
        list.append(entry);
        }
        shown+=35;
        if(shown<events.length)section.append(more);
      }
      section.append(list);
      addPage();
    }
    section.append(communications(contact));
    return section;
  }

  function addressEditor(contact){
    const section=element('details');
    section.append(element('summary','Default address'));
    const current=defaultAddress(contact);
    section.append(element('p',current||'No default address imported from Shopify.'));
    const group=isShopifyContact(contact)?members(contact.id):[contact];
    const saved=[...new Set(group.flatMap(member=>member.addresses||[]))].filter(address=>address!==current);
    if(saved.length)section.append(element('strong','Other Shopify addresses'),...saved.map(address=>element('p',address)));
    const [wrap,input]=field('Address','text',current||'');
    const message=element('p');message.setAttribute('role','status');
    section.append(wrap,button('Save address in Thread',()=>{
      const next={...addresses};
      if(input.value.trim())next[contact.id]=input.value.trim();
      else delete next[contact.id];
      try {localStorage.setItem(addressKey,JSON.stringify(next));}
      catch {message.textContent='This browser could not save the address.';return;}
      addresses=next;
      openProfile(contact);
    }),message);
    return section;
  }

  const saleId = row=>row.salesId||'SALE-'+String(row.key||row.id).replace(/[^a-zA-Z0-9_-]/g,'-');
  const projectMarker = row => '[Project reference: '+saleId(row)+']';
  function projectReference(row,...parts){
    return row && parts.some(part=>String(part||'').includes(projectMarker(row)));
  }
  const isActiveClientProject = row => active(row) && (row.owner==='You'||row.associates?.some(person=>person.email===window.TXTUROutlookMail?.accountAddress?.toLowerCase()));
  function emailClient(row, preselect=true){
    const customer=person(row), email=profileEmail(customer);
    const projects=[row,...records.filter(candidate=>candidate!==row&&isActiveClientProject(candidate)&&person(candidate).id===customer.id)];
    if(!email)return;
    const dialog=element('dialog',null,'project-email-dialog');
    const heading=element('h2','Email client');
    heading.id='project-email-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    const form=element('form');
    const draftKey='txtur-project-email:'+(preselect?saleId(row):'client:'+customer.id);
    let saved;
    try{saved=JSON.parse(localStorage.getItem(draftKey));}catch{}
    const [subjectLabel,subject]=field('Subject','text',saved?.subject??(preselect?row.project:''));
    const projectPicker=element('fieldset',null,'project-email-projects');
    projectPicker.append(element('legend','Projects'));
    const choices=projects.map(project=>{
      const [label,input]=field(project.project,'checkbox');
      input.checked=projects.length===1|| (preselect&&project===row)||
        Boolean(saved?.projects?.includes(saleId(project)));
      projectPicker.append(label);
      return {project,input};
    });
    if(choices.length>1)projectPicker.append(button('Select all',()=>{
      for(const {input} of choices)input.checked=true;
      save();
    }));
    const selectedProjects=()=>choices.filter(({input})=>input.checked).map(({project})=>project);
    subject.required=true;subject.maxLength=200;
    const messageLabel=element('label','Message');
    const message=element('textarea');
    message.required=true;message.rows=8;message.maxLength=4000;message.value=saved?.message??'';
    messageLabel.append(message);
    const mock=typeof customer.id==='number';
    const mail=mock?null:window.TXTUROutlookMail;
    const notice=element('p',mock?'Sample client · draft preview only.':'Connect Outlook to send from Thread.');
    const status=element('p');status.setAttribute('role','status');
    const actions=element('div',null,'workspace-actions');
    const submit=element('button','Send email');
    submit.type='submit';submit.disabled=true;
    submit.className='primary-action';
    const operation=saved?.operation||crypto.randomUUID();
    let sending=false, address;
    const showAccount=account=>{
      address=account.address;
      notice.textContent=address?'From '+address:'Connect Outlook to send from Thread.';
      submit.disabled=!address;
      connect.textContent=address?'Switch Outlook account':'Connect Outlook';
    };
    const connect=button('Connect Outlook',async()=>{
      connect.disabled=true;submit.disabled=true;address=undefined;
      status.textContent='Preparing Microsoft sign-in…';
      try{showAccount(await mail.connect(status));status.textContent='';}
      catch(error){showAccount({});status.textContent=error.message;}
      finally{connect.disabled=false;}
    });
    connect.disabled=!mail;
    if(!mock)actions.append(submit,connect);
    actions.append(button('Close',()=>dialog.close()));
    if(mail)mail.request('status').then(account=>{if(!connect.disabled)showAccount(account);})
      .catch(error=>{status.textContent=error.message;});
    const save=()=>{
      try{localStorage.setItem(draftKey,JSON.stringify({subject:subject.value,message:message.value,projects:selectedProjects().map(saleId),operation}));}
      catch{status.textContent='This browser could not save the draft.';}
    };
    form.addEventListener('input',save);
    form.onsubmit=async event=>{
      event.preventDefault();
      if(!address||sending)return;
      if(!subject.value.trim()||!message.value.trim()){
        status.textContent='Enter a subject and message.';return;
      }
      const selected=selectedProjects();
      if(!selected.length){status.textContent='Choose at least one project.';choices[0].input.focus();return;}
      save();
      sending=true;submit.disabled=true;connect.disabled=true;
      try{
        await mail.request('send',{operation,recipient:email,subject:subject.value.trim(),
          body:message.value.trim(),projects:selected.map(saleId)});
        try{localStorage.removeItem(draftKey);}catch{}
        dialog.close();
        if(tab==='Sales')render();
        $('mail-send-notice').textContent='Outlook accepted the message to '+customer.name+'.';
      }catch(error){
        status.textContent=error.message;
        sending=false;submit.disabled=false;connect.disabled=false;
      }
    };
    form.append(choices.length===1?element('p',row.project):projectPicker,subjectLabel,messageLabel,notice,status,actions);
    dialog.append(heading,element('p',customer.name+' · '+email),form);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);dialog.showModal();subject.focus();
  }
  function activeClients(){
    const list=$('active-client-list'), groups=new Map();
    for(const row of records){
      const customer=person(row), email=profileEmail(customer)?.trim().toLowerCase();
      if(!email||!isActiveClientProject(row))continue;
      const group=groups.get(customer.id)||{customer,rows:[]};
      group.rows.push(row);groups.set(customer.id,group);
    }
    list.replaceChildren();
    for(const {customer,rows} of [...groups.values()].sort((a,b)=>a.customer.name.localeCompare(b.customer.name))){
      const control=button(customer.name,()=>emailClient(rows[0],rows.length===1));
      if(rows.length>1)control.append(element('small',rows.length+' projects'));
      list.append(control);
    }
    if(!groups.size)list.append(element('p','No active clients with email.'));
  }
  const specBeta=window.threadHosted?.spec || window.txturSpecBetaUrl || 'http://127.0.0.1:60445/configurator/staff-study.html';
  const areaBeta=window.threadHosted?.area || 'http://127.0.0.1:60454/';
  function appLink(label,base,parameter,value){
    const link=element('a',label);
    const url=new URL(base);url.searchParams.set(parameter,value);
    link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';
    return link;
  }
  const projectStage=stage=>stage==='Lead'?4:['Quoted','Invoiced'].includes(stage)?1:0;
  function projectFields(row){
    const customer=person(row);
    return {id:saleId(row),title:row.project?.trim()||customer.name,
      customer:customer.name,email:profileEmail(customer)||'',phone:customer.phone||'',store:row.store||'',
      ...(customer.sharedCustomerId&&{customerId:customer.sharedCustomerId}),
      ...(isShopifyContact(customer)&&{shopifyId:customer.id})};
  }
  async function registerOpportunity(row){
    const bridge=window.TXTURSalesLink;
    if(!bridge)throw Error('The shared project service is unavailable.');
    const data=await bridge.request('ensure',{...projectFields(row),kind:'lead'});
    applySharedOpportunity(row,data.opportunity);
    return data;
  }
  function applySharedOpportunity(row,opportunity){
    row.salesId=opportunity.id;row.salesNumber=opportunity.salesId;row.project=opportunity.title;
    row.titleAliases=opportunity.titleAliases||[];
    row.projectId=opportunity.projectId;row.sharedVersion=opportunity.version;
    row.sharedCustomerId=opportunity.customerId;
    if(opportunity.version!==0||opportunity.projectId&&stageName(row.stage)==='Leads')row.stage=projectStage(opportunity.stage);
    const customer=person(row);
    customer.sharedCustomerId=opportunity.customerId;
    customer.name=opportunity.customer||customer.name;
    customer.email=opportunity.email;
    customer.phone=opportunity.phone;
    row.associates=opportunity.associates||[];
    row.primaryOwner=opportunity.primaryOwner||null;row.drafting=opportunity.drafting||null;
    row.owner=row.primaryOwner?.name||(row.drafting?'':row.associates[0]?.name)||'';
    if(opportunity.archivedStatus){row.status=opportunity.archivedStatus;row.reason=opportunity.archiveReason||row.reason;}
    else if(row.sharedArchivedStatus){row.status=null;row.reason='';}
    row.sharedArchivedStatus=opportunity.archivedStatus;
  }
  function linkedSalesPanel(row,toolbar){
    const bridge=window.TXTURSalesLink;
    const section=element('section',null,'transaction-details');
    const message=element('p');message.setAttribute('role','status');
    const id=saleId(row),customer=person(row);
    const heading=element('h4',row.salesNumber?'Sales ID '+row.salesNumber:'Shared sales record');
    section.append(heading);
    const [wrap,title]=field('Sales title','text',row.project||customer.name);
    title.maxLength=200;
    const linked=element('div',null,'workspace-actions');
    const history=element('div');
    const editPanel=element('div');
    let registration;
    async function read(){
      message.textContent='Loading shared record…';
      try{
        let data;
        try{data=await bridge.request('get',{id});}
        catch(error){
          if(stageName(row.stage)==='Leads')data=await registerOpportunity(row);
          else throw error;
        }
        display(data);message.textContent='';
      }catch(error){
        message.textContent=error.message;
        if(stageName(row.stage)!=='Leads'&&active(row)){
          linked.replaceChildren(button('Register existing active project',async()=>{
            try{
              await registerOpportunity(row);
              display(await bridge.request('promote',{id,title:title.value.trim()}));message.textContent='';
              persist('Project registered.',row);
            }catch(error){message.textContent=error.message;}
          }));
        }
      }
    }
    function display(data){
      registration=data;applySharedOpportunity(row,data.opportunity);
      const o=data.opportunity;
      heading.textContent='Sales ID '+o.salesId+' · '+(o.archivedStatus||o.stage);
      title.value=o.title;
      linked.replaceChildren();
      if(o.projectId){
        if(window.threadDraftingPreview){
          for(const artifact of data.artifacts)linked.append(element('span',artifact.app+' · '+artifact.title+' (fictional evidence)'));
        }else{
        if(!o.archivedStatus)linked.append(appLink('Open in Spec',specBeta,'sales',id),appLink('Open in Area',areaBeta,'sales',id));
        for(const item of data.artifacts){
          if(item.app==='Shopify'||item.app==='Shopify draft'){
            linked.append(shopifyLink(item.app+' · '+item.title,item.app==='Shopify'?'orders':'draft_orders',item.record));
          }else if(item.app==='Spec Compare'){
            linked.append(appLink(item.title,specBeta,'comparison',item.record));
          }else linked.append(appLink(item.app+' · '+(item.app==='Spec'&&/^QT-/.test(item.title)?'Saved quote':item.title),item.app==='Spec'?specBeta:areaBeta,
            item.app==='Spec'?'salesQuote':'project',item.record));
        }
        }
      }else linked.append(element('small','Move this lead to Drafting to create its project.'));
      editPanel.replaceChildren();
      const [nameWrap,name]=field('Customer name','text',o.customer);
      const [emailWrap,email]=field('Customer email','email',o.email);
      const [phoneWrap,phone]=field('Customer phone','tel',o.phone);
      const customerEdit=element('details');
      customerEdit.append(element('summary','Edit shared customer'),nameWrap,emailWrap,phoneWrap,
        button('Save shared details',async()=>{
          try{display(await bridge.request('updateCustomer',{id,version:o.customerVersion,
            customer:name.value,email:email.value,phone:phone.value}));message.textContent='Saved shared customer details.';}
          catch(error){message.textContent=error.message;}
        }));
      const associates=element('details');
      associates.append(element('summary','Assigned associates · '+o.associates.length));
      const roster=window.threadGrowthStaff||{};
      const available=new Map(Object.entries(roster));
      for(const person of o.associates)available.set(person.email,person.name);
      const toggles=[];
      for(const [email,name] of available){
        const input=element('input');input.type='checkbox';input.checked=o.associates.some(item=>item.email===email);
        const label=element('label',name);label.prepend(input);associates.append(label);toggles.push({input,email,name});
      }
      associates.append(button('Save assignments',async()=>{
        try{display(await bridge.request('assign',{id,version:o.version,
          associates:toggles.filter(item=>item.input.checked).map(({email,name})=>({email,name}))}));
          message.textContent='Saved associate assignments.';}
        catch(error){message.textContent=error.message;}
      }));
      editPanel.append(customerEdit,associates,bridge.customerHistoryPanel(o.customerId));
      history.replaceChildren(element('h4','Project activity'));
      if(!data.activity.length)history.append(element('p','No shared activity recorded yet.'));
      for(const entry of data.activity){
        const line=element('article',null,'shared-project-event');
        line.append(element('strong',entry.action),element('small',[entry.associate,entry.app,timeLabel(entry.occurred)].join(' · ')));
        if(entry.detail)line.append(element('p',entry.detail));
        if(entry.record){const reference=element('details');reference.append(element('summary','Record reference'),element('small',entry.record));line.append(reference);}
        history.append(line);
      }
    }
    const saveTitle=button('Save title',async()=>{
      try{
        if(!registration)registration=await bridge.request('get',{id});
        display(await bridge.request('rename',{id,title:title.value.trim(),version:registration.opportunity.version}));
        persist('Sales title saved.',row);
      }catch(error){message.textContent=error.message;}
    });
    section.append(wrap,saveTitle,message,linked,editPanel,history);
    if(bridge)read();
    return section;
  }
  const manualLeadKey='txtur-thread-manual-leads-v1';
  let manualLeads={};
  try { manualLeads=JSON.parse(localStorage.getItem(manualLeadKey))||{}; } catch {}
  function addOpportunity(opportunity){
    const existing=records.find(row=>saleId(row)===opportunity.id);
    if(existing){
      if(opportunity.customerId&&opportunity.stage)applySharedOpportunity(existing,opportunity);
      else if(!existing.salesNumber)existing.project=opportunity.title;
      return existing;
    }
    const matches=opportunity.email?contacts.filter(entry=>entry.email?.toLowerCase()===opportunity.email):[];
    let customer=contacts.find(entry=>opportunity.customerId&&entry.sharedCustomerId===opportunity.customerId)||
      contactById.get(opportunity.shopifyId)||contactById.get(opportunity.customerId)||(matches.length===1?matches[0]:undefined);
    if(!customer){
      customer={id:'sales:'+(opportunity.customerId||opportunity.id),name:opportunity.customer||opportunity.email||opportunity.phone,
        email:opportunity.email,phone:opportunity.phone,sharedCustomerId:opportunity.customerId};
      contacts.push(customer);contactById.set(customer.id,customer);
    }
    const row={id:opportunity.id,project:opportunity.title,customer:customer.id,owner:opportunity.owner||'You',stage:4,
      source:'Sales',salesId:opportunity.id,created:opportunity.created,store:opportunity.store||'',next:opportunity.next||'Make contact',
      ...restored[opportunity.id]};
    records.push(row);
    if(opportunity.customerId&&opportunity.stage)applySharedOpportunity(row,opportunity);
    const activity=contactActivity.get(customer.id)||{orders:[],drafts:[]};
    activity.drafts.push(row);contactActivity.set(customer.id,activity);
    return row;
  }
  for(const lead of Object.values(manualLeads))addOpportunity(lead);
  function newLead(contact=null){
    const dialog=element('dialog',null,'contact-merge-dialog sales-new-lead');
    const leadId='SALE-'+crypto.randomUUID();
    const heading=element('h3','New sales record');
    heading.id='sales-new-lead-title';
    dialog.setAttribute('aria-labelledby',heading.id);
    const form=element('form',null,'sales-lead-form');
    const [titleWrap,title]=field('Sales title','text');
    const [nameWrap,name]=field('Customer name','text',contact?.name||'');
    const [emailWrap,email]=field('Email','email',contact?profileEmail(contact)||'':'');
    const [phoneWrap,phone]=field('Phone','tel',contact?.phone||'');
    const entryStage=selectOptions(['Lead','Drafting'],'Lead',()=>{},'Starting stage');
    const stageWrap=element('label','Starting stage');stageWrap.append(entryStage);
    const [nextWrap,next]=field('Next step','text','Make contact');
    for(const input of [title,name,email,phone,next])input.maxLength=200;
    title.required=true;
    const showroom=selectOptions(['Choose showroom','Roanoke','Richmond'],['Roanoke','Richmond'].includes(scope)?scope:'Choose showroom',()=>{},'Showroom');
    const location=element('label','Showroom');location.append(showroom);
    const status=element('p');status.setAttribute('role','status');
    const create=element('button','Create sales record');create.type='submit';
    form.append(titleWrap,nameWrap,emailWrap,phoneWrap,stageWrap,location,nextWrap,element('small','Enter an email or phone number.'),status,
      create,button('Cancel',()=>dialog.close()));
    form.onsubmit=async event=>{
      event.preventDefault();
      const mail=email.value.trim().toLowerCase(),number=phone.value.trim();
      if(!title.value.trim()||!mail&&number.replace(/[^0-9]/g,'').length<7){
        status.textContent='Enter a project title and a valid email or phone number.';return;
      }
      const lead={id:leadId,title:title.value.trim(),customer:name.value.trim(),email:mail,
        phone:number,owner:currentSalesRep()||'You',created:today,
        store:showroom.value==='Choose showroom'?'':showroom.value,next:next.value.trim()||'Make contact'};
      create.disabled=true;
      let row;
      try{
        const {opportunity}=await window.TXTURSalesLink.request('create',{...lead,kind:entryStage.value==='Drafting'?'project':'lead',
          ...(contact?.sharedCustomerId&&{customerId:contact.sharedCustomerId}),...(contact&&isShopifyContact(contact)&&{shopifyId:contact.id})});
        row=addOpportunity(opportunity);
      }catch(error){status.textContent=error.message;create.disabled=false;return;}
      scope='Mine';queue='All active';query='';dialog.close();open(row);
    };
    dialog.append(heading,form);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    panel.append(dialog);dialog.showModal();title.focus();
  }

  async function loadSalesDirectory(){
    const bridge=window.TXTURSalesLink;
    if(!bridge)return;
    try{
      const {opportunities}=await bridge.request('directory');
      for(const opportunity of opportunities)if(!opportunity.id.startsWith('SALE-HOME-')||opportunity.projectId||opportunity.archivedStatus||records.some(row=>row.id===opportunity.id))addOpportunity(opportunity);
      if(tab==='Sales'&&!detail)render();
      if(tab==='Comms')activeClients();
    }catch{}
  }
  function syncHomeowners(data){
    homeownerData=data;
    const visible=new Set(data.requests.filter(request=>request.state==='Showroom lead').map(request=>request.id));
    for(let index=records.length-1;index>=0;index--){
      const row=records[index];
      if(!row.homeowner||visible.has(row.id)||row.projectId||row.sharedArchivedStatus)continue;
      records.splice(index,1);
      const activity=contactActivity.get(row.customer);
      if(activity)activity.drafts=activity.drafts.filter(item=>item!==row);
      if(detail===row)detail=undefined;
      if(String(row.customer).startsWith('sales:SALE-HOME-')&&!records.some(item=>item.customer===row.customer)){
        const contact=contactById.get(row.customer);
        if(profile===contact)profile=undefined;
        contactById.delete(row.customer);contactActivity.delete(row.customer);
        const position=contacts.indexOf(contact);if(position>=0)contacts.splice(position,1);
      }
    }
    for(const request of data.requests.filter(item=>item.state==='Showroom lead')){
      const existing=records.find(row=>row.id===request.id);
      const record=addOpportunity(request);
      record.source='Homeowner Postcard';
      record.owner=existing?.owner||restored[request.id]?.owner||'';
      record.store=request.store;
      record.next=request.next;
      record.homeowner=request;
    }
  }
  async function loadHomeowners(){
    const mail=window.TXTUROutlookMail,account=mail?.accountAddress;
    if(!account)return;
    try{
      const data=await mail.campaignRequest('homeownerList');
      if(account!==mail.accountAddress)return;
      homeownerLoadError='';syncHomeowners(data);
      for(const row of records.filter(item=>item.homeowner&&!item.salesNumber&&active(item))){
        try{
          const result=await window.TXTURSalesLink.request('ensure',{...projectFields(row),kind:'lead',source:'homeowner'});
          applySharedOpportunity(row,result.opportunity);
        }catch(error){homeownerLoadError=error.message;}
      }
    }catch(error){
      if(account!==mail.accountAddress)return;
      homeownerLoadError=error.message;
    }
    if(tab==='Sales'&&!detail)render();
  }
  function homeownerQueue(result){
    const pending=homeownerData.requests.filter(row=>row.state==='Showroom lead'&&(!homeownerData.market||row.store===homeownerData.market));
    const review=homeownerData.requests.filter(row=>row.state!=='Showroom lead');
    if(!pending.length&&!review.length&&!homeownerLoadError)return;
    const section=element('section',null,'growth-card homeowner-queue');
    const controls=element('div',null,'workspace-actions');
    if(pending.length)controls.append(button('Showroom consultation requests · '+pending.length,()=>{
      scope=homeownerData.market||'Unassigned';queue='All active';query='';render();
    }));
    controls.append(button('Refresh requests',loadHomeowners));
    section.append(controls);
    if(homeownerLoadError)section.append(element('small',homeownerLoadError,'growth-muted'));
    if(review.length){
      const ledger=element('details');ledger.append(element('summary','Consultation review · '+review.length));
      for(const item of review){
        const line=element('div',null,'postcard-detail-row');
        line.append(element('strong',item.customer+' · '+item.preference),
          element('p',item.state+' · ZIP '+item.zip+' · '+item.shopping));
        if(homeownerData.admin&&item.state==='Review ZIP routing'){
          const pick=selectOptions(['Choose showroom','Richmond','Roanoke'],'Choose showroom',()=>{},'Assign request showroom');
          const message=element('p');message.setAttribute('role','status');
          line.append(pick,button('Assign showroom',async()=>{
            if(pick.value==='Choose showroom')return;
            try{syncHomeowners(await window.TXTUROutlookMail.campaignRequest('homeownerReview',{
              requestId:item.requestId,showroom:pick.value}));render();}
            catch(error){message.textContent=error.message;}
          }),message);
        }
        ledger.append(line);
      }
      section.append(ledger);
    }
    result.append(section);
  }
  function homeownerAppointmentPanel(row){
    const request=row.homeowner,appointment=request.appointment||{};
    const section=element('section',null,'growth-card homeowner-appointment');
    section.append(element('h3','Consultation request'),element('p',request.preference+' · '+request.store+' · '+request.zip),
      element('p',request.shopping),element('small','Homeowner Postcard · '+(appointment.status||'Requested')+' · Fictional beta'));
    const [timeWrap,time]=field('Proposed date and time (Eastern)','datetime-local',appointment.start||'');
    const showroom=selectOptions(['Richmond','Roanoke'],appointment.showroom||request.store,()=>populate(),'Appointment showroom');
    const showroomWrap=element('label','Showroom');showroomWrap.append(showroom);
    const designer=element('select');designer.setAttribute('aria-label','Design professional');
    const designerWrap=element('label','Design professional');designerWrap.append(designer);
    function populate(){
      const options=homeownerData.staff.filter(rep=>rep.market===showroom.value).map(rep=>rep.name);
      designer.replaceChildren(...options.map(name=>element('option',name)));
      if(options.includes(appointment.designer))designer.value=appointment.designer;
      else if(options.includes(currentSalesRep()))designer.value=currentSalesRep();
    }
    populate();
    const duration=selectOptions(['30','45','60','90','120'],String(appointment.duration||60),()=>{},'Appointment minutes');
    const durationWrap=element('label','Duration (minutes)');durationWrap.append(duration);
    const [scopeWrap,scopeNote]=field('In-home scope and travel notes','text',appointment.scopeNote||'');
    const [approvedWrap,approved]=field('Scope and travel approved','checkbox');approved.checked=Boolean(appointment.scopeApproved);
    const [remoteWrap,remote]=field('Staff-provided remote meeting link','url',appointment.remoteLink||'');
    const [stockWrap,stock]=field('Coordinate Stock timing for eligible out-of-town guests','checkbox');stock.checked=Boolean(appointment.stock);
    scopeWrap.hidden=approvedWrap.hidden=request.preference!=='In-home';remoteWrap.hidden=request.preference!=='Remote';stockWrap.hidden=request.preference!=='Showroom';
    const message=element('p');message.setAttribute('role','status');
    const actions=element('div',null,'workspace-actions');
    const auth=element('div');
    const run=async(command,event)=>{
      const control=event.currentTarget;control.disabled=true;message.textContent='Working…';
      try{
        const result=await window.TXTUROutlookMail.campaignRequest('homeownerAppointment',{
          requestId:request.requestId,appointment:{command,showroom:showroom.value,designer:designer.value,start:time.value,
            duration:Number(duration.value),scopeNote:scopeNote.value,scopeApproved:approved.checked,
            remoteLink:remote.value,stock:stock.checked}});
        if(command==='availability'){message.textContent=result.available?'Outlook reports this time free.':'Outlook reports this time busy.';return;}
        syncHomeowners(result);render();
      }catch(error){message.textContent=error.message;}
      finally{control.disabled=false;}
    };
    actions.append(button('Connect Outlook Calendar',async()=>{
      try{await window.TXTUROutlookMail.connect(auth,{calendar:true,address:window.TXTUROutlookMail.accountAddress?.toLowerCase()});message.textContent='Calendar access connected.';}
      catch(error){message.textContent=error.message;}
    }),button('Check availability',event=>run('availability',event)));
    if(!appointment.eventId)actions.append(button('Save proposed time',event=>run('propose',event)));
    if(homeownerData.calendarTestEnabled)actions.append(button(appointment.eventId?'Reschedule Outlook test hold':'Confirm Outlook test hold',event=>run(appointment.eventId?'reschedule':'confirm',event)));
    if(appointment.status==='Proposed'||appointment.eventId)actions.append(button('Cancel appointment',event=>run('cancel',event)));
    section.append(showroomWrap,designerWrap,timeWrap,durationWrap,scopeWrap,approvedWrap,remoteWrap,stockWrap,
      element('p','A request is not a booking. Test holds are internal to the signed-in designer’s Outlook calendar; no invitation is sent.','growth-muted'),actions,auth,message);
    return section;
  }
  function sampleRequestPreview(row) {
    const dialog=element('dialog',null,'project-email-dialog');
    const heading=element('h2','Prepare sample requests');
    heading.id='sample-request-heading';
    dialog.setAttribute('aria-labelledby',heading.id);
    const form=element('form');
    const [shippingWrap,address]=field('Shipping address','text',defaultAddress(person(row))||'');
    address.required=true;
    const entries=element('div',null,'sample-request-items');
    const preview=element('div',null,'sample-request-preview');
    const fields=[];
    const addMaterial=()=>{
      const item=element('fieldset');
      const [vendorWrap,vendor]=field('Vendor','text');
      const [materialWrap,material]=field('Material or sample code','text');
      vendor.required=material.required=true;
      const line={vendor,material};
      fields.push(line);
      const remove=button('Remove',()=>{
        if(fields.length===1)return;
        fields.splice(fields.indexOf(line),1);
        item.remove();preview.replaceChildren();
      });
      item.append(element('legend','Sample'),vendorWrap,materialWrap,remove);
      entries.append(item);
    };
    addMaterial();
    const close=button('Close',()=>dialog.close());
    const prepare=element('button','Preview vendor emails');
    prepare.type='submit';prepare.className='primary-action';
    form.oninput=()=>preview.replaceChildren();
    form.onsubmit=event=>{
      event.preventDefault();
      if(!address.value.trim()||fields.some(line=>!line.vendor.value.trim()||!line.material.value.trim()))return;
      const vendors=new Map();
      for(const line of fields){
        const name=line.vendor.value.trim();
        const bucket=vendors.get(name.toLowerCase())||{name,materials:new Set()};
        bucket.materials.add(line.material.value.trim());
        vendors.set(name.toLowerCase(),bucket);
      }
      preview.replaceChildren(...Array.from(vendors.values(),({name,materials})=>{
        const draft=element('section');
        draft.append(element('h3',name+' · Sample request'),
          element('p',salesDisplay(row)),
          element('p','Please send samples of '+Array.from(materials).join(', ')+' to '+address.value.trim()+'.'));
        return draft;
      }));
    };
    const actions=element('div',null,'workspace-actions');
    actions.append(prepare,close);
    form.append(shippingWrap,entries,button('Add a material',addMaterial),actions,preview);
    dialog.append(heading,element('p','Preview one request per vendor. These previews stay in Thread.'),form);
    dialog.addEventListener('close',()=>dialog.remove(),{once:true});
    document.body.append(dialog);dialog.showModal();
  }
  function draftingEditor(row){
    const section=element('section',null,'drafting-editor');
    section.append(element('h4','Drafting'));
    const inferred=draftingWork({...row,draftingStatus:undefined});
    const saved=explicitDraftingStatus(row);
    const automatic='Automatic';
    const statusWrap=element('label','Drafting status');
    const detailFields=element('div',null,'drafting-detail-fields');
    const [appointmentWrap,appointment]=field('Estimated date and time (ET)','datetime-local',row.draftingAppointment||'');
    const noteWrap=element('label','Notes');
    const notes=element('textarea');notes.rows=2;notes.value=row.draftingNotes||'';noteWrap.append(notes);
    const feedback=element('p');feedback.setAttribute('role','status');
    let detailSelect;
    function update(){
      const options=draftingDetails[status.value];
      const isAppointment=status.value==='Appointment scheduled';
      detailFields.replaceChildren();
      detailSelect=undefined;
      if(!options)return;
      const empty=isAppointment?'Choose appointment type':'Choose a sample option';
      const wrap=element('label',isAppointment?'Appointment type':'Sample handling');
      detailSelect=selectOptions([empty,...options],options.includes(row.draftingDetail)?row.draftingDetail:empty,showSampleAction,wrap.textContent);
      wrap.append(detailSelect);
      detailFields.append(wrap);
      if(isAppointment)detailFields.append(appointmentWrap);
      showSampleAction();
    }
    const sample=button('Prepare sample requests',()=>sampleRequestPreview(row));
    function showSampleAction(){
      sample.remove();
      if(status.value==='Materials review'&&detailSelect?.value==='Ship samples')detailFields.append(sample);
    }
    const labels=draftingStatuses.map(work=>work.label);
    const status=selectOptions([automatic,...labels],labels.includes(saved)?saved:automatic,update,'Drafting status');
    statusWrap.append(status);
    const apply=button('Save drafting details',async()=>{
      const chosen=status.value;
      const detail=detailSelect?.value;
      const isAppointment=chosen==='Appointment scheduled';
      const validDetail=draftingDetails[chosen]?.includes(detail);
      if(isAppointment&&(!validDetail||!appointment.value)){
        feedback.textContent='Choose the appointment type and enter an estimated date and time.';
        return;
      }
      try{await window.TXTURSalesLink.request('activity',{id:saleId(row),label:'Drafting details updated',
        eventKey:crypto.randomUUID(),description:[chosen,detail].filter(Boolean).join(' · ')});}
      catch(error){feedback.textContent=error.message;return;}
      row.draftingStatus=chosen===automatic?undefined:chosen;
      row.draftingDetail=validDetail?detail:undefined;
      row.draftingAppointment=isAppointment?appointment.value:undefined;
      row.draftingNotes=notes.value.trim();
      persist('Drafting details saved.',row);
      $('review-detail')?.querySelector('[aria-label="Drafting status"]')?.focus();
    });
    update();
    section.append(statusWrap,element('small',inferred?'Automatic suggests '+inferred.label+'.':'Automatic uses the next step when it can identify a status.'),detailFields,noteWrap,apply,feedback);
    return section;
  }
  function inspector() {
    const view=element('aside',null,'review-inspector');
    view.id='review-detail';view.tabIndex=-1;
    const draftView=tab==='Sales'&&detail&&active(detail)&&stageName(detail.stage)==='Drafting';
    const managed=Boolean(detail?.drafting);
    const managedPanel=()=>window.ThreadDrafting.panel({row,id:saleId(row),legacy:restored[row.key||row.id],readonly:!active(row),onUpdated:opportunity=>{applySharedOpportunity(row,opportunity);if(active(row))render();}});
    const breadcrumb=element('nav',null,'reader-breadcrumb');
    breadcrumb.setAttribute('aria-label','Record navigation');
    breadcrumb.append(tab==='Sales'?button('Back to Sales',backToSales):button(tab,()=>{detail=profile=undefined;render();}));
    if(detail&&!draftView){
      const customer=person(detail);
      if(customer.id!=null)breadcrumb.append(button(customer.name,()=>openProfile(customer)));
      breadcrumb.append(element('span',salesDisplay(detail)));
    }else if(profile)breadcrumb.append(element('span',profile.name));
    if(tab==='Sales'){
      const toolbar=element('div',null,'sales-reader-toolbar');
      toolbar.append(breadcrumb);
      if(!draftView){
        const close=button('×',backToSales);
        close.className='sales-reader-close';
        close.title='Close details';
        close.setAttribute('aria-label','Close details');
        toolbar.append(close);
      }
      view.append(toolbar);
      view.addEventListener('keydown',event=>{
        if(event.key==='Escape'&&!event.defaultPrevented){
          event.preventDefault();
          backToSales();
        }
      });
    }else view.append(breadcrumb);
    if(profile&&!detail){
      const activity=activityFor(profile.id);
      const fromShopify=isShopifyContact(profile);
      const header=element('header',null,'contact-reader-header');
      const identity=element('div');
      identity.append(element('h3',profile.name),element('p',[profileEmail(profile)||'No email on file',profile.phone,defaultAddress(profile)].filter(Boolean).join(' · ')));
      header.append(identity,button('New sales record',()=>newLead(profile)));
      const overview=element('section',null,'contact-overview');
      const grid=element('div',null,'contact-profile-grid');
      if(customerReminders)overview.append(customerReminders.profilePanel(profile));
      overview.append(addressEditor(profile));
      if(profile.sharedCustomerId&&window.TXTURSalesLink?.customerHistoryPanel)
        overview.append(window.TXTURSalesLink.customerHistoryPanel(profile.sharedCustomerId));
      if(customerGrowth&&growthAttribution[growthByCustomer.get(profile.id)?.key])overview.append(button('Review for customer growth',()=>{
        customerGrowth.editCustomer(profile.id);tab='Sales';salesSection='Customer growth';profile=detail=undefined;render();
      }));
      view.append(header,grid);
      grid.append(activityTimeline(profile,activity),overview);
      if(fromShopify){
        const mergeDialog=reconcile(profile);
        header.append(button('Merge contact',()=>{mergeDialog.showModal();mergeDialog.querySelector('input')?.focus();}));
        view.append(mergeDialog);
        overview.append(shopifyLink('Open customer in Shopify','customers',profile.id));
        const linkedProfiles=members(profile.id).filter(member=>member.id!==profile.id);
        if(linkedProfiles.length){
          const group=element('details');
          group.append(element('summary','Linked Shopify profiles · '+linkedProfiles.length));
          for(const member of linkedProfiles){
            const line=element('p',null,'workspace-actions');
            line.append(shopifyLink('Shopify customer '+member.id.split('/').at(-1),'customers',member.id));
            if(links[member.id]===profile.id)line.append(button('Undo merge',()=>{
              const next={...links};delete next[member.id];
              if(saveLinks(next))openProfile(profile);
            }));
            group.append(line);
          }
          overview.append(group);
        }
      }
      overview.append(element('h4','Projects and drafts · '+activity.drafts.length),
        ...activity.drafts.map(draftRow),element('h4','Placed orders · '+activity.orders.length));
      if(fromShopify)overview.append(element('small',orderCoverage));
      overview.append(...[...activity.orders].sort((a,b)=>(b.updated||'').localeCompare(a.updated||'')).map(orderRow));
      if(!activity.orders.length)overview.append(element('p','No orders linked in this snapshot.'));
      return view;
    }
    const row=detail;
    view.classList.add('transaction-reader');
    const recordHeader=element('header',null,'transaction-header');
    const recordHeadline=element('div');
    if(draftView){
      recordHeader.classList.add('drafting-record-heading');
      const customer=person(row);
      const identity=element('div',null,'drafting-record-identity');
      identity.append(customer.id!=null?button(customer.name,()=>openProfile(customer)):element('span',customer.name),
        element('small',salesDisplay(row)));
      const labels=element('div',null,'drafting-record-labels');
      labels.append(element('small','Drafting','drafting-stage-label'),element('small',need(row),'drafting-urgency-label'));
      recordHeadline.append(element('h3',row.project?.trim()||row.id),identity,labels);
      if(row.total!=null)recordHeadline.append(element('small',cash(row.total,row.currency)));
    }else{
      recordHeadline.append(element('small',orders.includes(row)?'Order':'Draft'),element('h3',row.salesNumber?salesDisplay(row)+' · '+row.project:row.source==='Shopify'?row.id:salesReference(row.id)+' · '+row.project),
        element('p',[person(row).name,cash(row.total,row.currency),row.status||stageName(row.stage)].join(' · ')));
    }
    const recordActions=element('div',null,'workspace-actions');
    recordActions.append(button('Print / save PDF',()=>window.print()));
    recordHeader.append(recordHeadline);
    if(!draftView)recordHeader.append(recordActions);
    view.append(recordHeader);
    const nextPanel=draftView?element('section',null,'drafting-next-action'):null;
    const moveStage=async value=>{
      const next=stages.find(([name])=>name===value);
      if(!next||stageName(row.stage)===value)return;
      try{
        const bridge=window.TXTURSalesLink;
        let data;
        try{data=await bridge.request('get',{id:saleId(row)});}
        catch{data=await registerOpportunity(row);}
        if(!data.opportunity.projectId){
          if(value!=='Drafting')throw Error('Move a lead to Drafting to create its project first.');
          const title=window.prompt('Name the new project',row.project||person(row).name);
          if(title===null){render();return;}
          if(!title.trim())throw Error('Enter a project name.');
          data=await bridge.request('promote',{id:saleId(row),...(title.trim()!==data.opportunity.title&&{title:title.trim(),version:data.opportunity.version})});
        }else{
          if(value==='Leads')throw Error('This project already has an ID. Keep it in Drafting or Invoiced.');
          if(value==='Invoiced')throw Error('Confirm the payable invoice was sent in the project activity controls.');
          data=await bridge.request('stage',{id:saleId(row),stage:value,version:data.opportunity.version});
        }
        applySharedOpportunity(row,data.opportunity);persist('Stage updated.',row);
      }catch(error){feedback=error.message;render();}
    };
    if((tab==='Sales'||row.salesNumber)&&!orders.includes(row)){
      const email=button('Email client',()=>emailClient(row));
      email.disabled=!profileEmail(person(row));
      email.className='primary-action';
      if(draftView){
        const toolbar=element('div',null,'drafting-action-row');
        toolbar.setAttribute('role','group');toolbar.setAttribute('aria-label','Project actions');
        const stage=selectOptions(['Move stage',...stages.map(([name])=>name)],'Move stage',moveStage,'Move stage');
        stage.options[0].disabled=true;
        stage.options[1+stages.findIndex(([name])=>name===stageName(row.stage))].disabled=true;
        toolbar.append(stage,email);
        const linked=linkedSalesPanel(row,toolbar);
        const appointment=draftingAppointmentLabel(row);
        const due=postponed(row)?'Resume '+label((row.drafting?.hold||row.postponed).until):row.due?'Due '+label(row.due):'';
        nextPanel.append(element('h4','Next action'),element('p',row.next||appointment||'No next action set.'),
          element('small',[due,row.next&&appointment].filter(Boolean).join(' · ')||(!appointment?'No due date set':'')));
        if(managed)view.append(toolbar,managedPanel(),linked,recordActions);
        else view.append(toolbar,nextPanel,draftingEditor(row),linked,recordActions);
      }else{
        recordActions.prepend(email);
        if(managed)view.append(managedPanel());
        view.append(linkedSalesPanel(row));
      }
    }
    const customer=person(row);
    if(tab==='Sales'&&row.homeowner)view.append(homeownerAppointmentPanel(row));
    if(tab==='Sales'&&customerReminders&&contactById.has(customer.id))
      view.append(customerReminders.profilePanel(customer));
    if(row.transaction)view.append(transactionDetails(row));
    if(row.customer)view.append(communications(person(row),row));
    if(orders.includes(row)){
      if(row.source==='Shopify')view.append(shopifyLink('Open order in Shopify','orders',row.key));
      if(row.fulfillment)view.append(element('p',row.fulfillment));
      if(row.draft)view.append(button('Linked draft '+row.draft,()=>open(records.find(draft=>draft.id===row.draft))));
      return view;
    }
    if(row.order) view.append(button('Placed order #'+row.order,()=>open(orders.find(order=>order.id===row.order))));
    if(row.reason) view.append(element('p',row.reason));
    const status=element('p',feedback);status.setAttribute('role','status');(nextPanel||view).append(status);
    if(row.status==='Unreviewed'){
      const showroom=selectOptions(['Owning showroom','Roanoke','Richmond'],'Owning showroom',()=>{},'Owning showroom');
      view.append(element('p','Review this draft and choose its owning showroom before taking it into your worklist.'),showroom,
        button('Mark in play',async()=>{
          if(showroom.value==='Owning showroom'){status.textContent='Choose an owning showroom.';return;}
          const title=window.prompt('Name the active project',row.project||person(row).name);
          if(!title?.trim())return;
          try{
            row.store=showroom.value;
            await registerOpportunity(row);
            const bridge=window.TXTURSalesLink;
            let result=await bridge.request('promote',{id:saleId(row),title:title.trim()});
            if(row.key?.startsWith('gid://shopify/DraftOrder/'))
              result=await bridge.request('attachDraft',{id:saleId(row),record:row.key,title:row.id});
            applySharedOpportunity(row,result.opportunity);
            row.status=null;persist('Active project created from the imported draft.',row);
          }catch(error){status.textContent=error.message;}
        }));
      return view;
    }
    if(row.id===handoff.draft){
      view.append(element('p','Original author · '+row.author));
      if(row.status==='Cold')view.append(button('Reopen draft in Mine',()=>{
        row.status=null;row.owner='You';row.touch=today;row.due=today;row.next='Review requested changes';
        row.handoffs=[...(row.handoffs||[]),{at:today,author:'You',source:'Thread',summary:'Reopened the showroom draft for revisions.',mine:true}];
        persist('Draft reopened in Mine. The original author and quote are preserved.',row);
      }));
    }
    if(!active(row)){
      if(row.sharedArchivedStatus){
        view.append(button('Reopen sales record',async()=>{
          try{
            const bridge=window.TXTURSalesLink;
            const data=await bridge.request('get',{id:saleId(row)});
            const reopened=await bridge.request('reopen',{id:saleId(row),version:data.opportunity.version});
            applySharedOpportunity(row,reopened.opportunity);row.status=null;
            persist('Sales record reopened.',row);
          }catch(error){feedback=error.message;render();}
        }));
      }
      return view;
    }
    const revision=revisionSeeds[row.id];
    if(revision){
      const versions=[...revision.notes.map(text=>({text})),...(sampleRevisions[revision.key]||[])];
      const ledger=element('details');ledger.append(element('summary','Revision history · '+versions.length+' versions'),
        ...versions.map((entry,index)=>element('p','Version '+(index+1)+' · '+entry.text)));
      const [wrap,input]=field('Revision notes','text',versions.at(-1).text);
      ledger.append(wrap,button('Save revision',()=>{
        const text=input.value.trim();
        if(!text||text===versions.at(-1).text)return;
        const next={...sampleRevisions,[revision.key]:[...(sampleRevisions[revision.key]||[]),{date:today,text}]};
        try {localStorage.setItem('txtur-thread-sample-revisions-v1',JSON.stringify(next));}
        catch {status.textContent='Browser storage is unavailable.';return;}
        sampleRevisions=next;feedback='Revision saved.';render();
      }));
      view.append(element('p',versions.at(-1).text),ledger);
    }
    const timeline=element('details');timeline.open=true;
    timeline.append(element('summary','Activity'),
      ...(row.attempts||[]).map(at=>element('p','Outreach attempt · '+label(at))),
      ...(row.events||[]).map(event=>element('p',event)),
      element('p',row.touch?'Last customer contact · '+label(row.touch):'No contact recorded'));
    if(!draftView&&!managed)view.append(selectOptions(stages.map(([name])=>name),stageName(row.stage),moveStage,'Move stage'));
    if(!managed)view.append(button(row.flagged?'Remove flag':'Flag for follow-up',()=>{
      row.flagged=!row.flagged;persist(row.flagged?'Flag added.':'Flag removed.',row);
    }),timeline);
    const pause=element('details');
    pause.append(element('summary',postponed(row)?'Postponed until '+label((row.drafting?.hold||row.postponed).until):'Postpone'));
    const [pauseReasonWrap,pauseReason]=field('Reason','text',row.postponed?.reason||'');
    const [resumeWrap,resumeDate]=field('Resume date','date',row.postponed?.until||'');
    const [noContactWrap,noContact]=field('Customer requested no contact before this date','checkbox');
    noContact.checked=Boolean(row.postponed?.noContact);
    pause.append(pauseReasonWrap,resumeWrap,noContactWrap,button('Save postponement',()=>{
      if(!pauseReason.value.trim()||resumeDate.value<=today){status.textContent='Enter a reason and a future resume date.';return;}
      row.postponed={reason:pauseReason.value.trim(),until:resumeDate.value,since:postponed(row)?row.postponed.since:today,
        reviewed:postponed(row)?row.postponed.reviewed:undefined,noContact:noContact.checked};
      persist('Postponement saved.',row);
    }));
    if(!managed&&postponed(row)){
      if(row.postponed.noContact)pause.append(element('p','Internal review only until '+label(row.postponed.until)+'.'));
      if(pauseReview(row))pause.append(button('Mark internal review complete',()=>{
        row.postponed.reviewed=today;persist('Internal review recorded.',row);
      }));
      pause.append(button('End postponement',()=>{row.postponed=null;persist('Postponement ended.',row);}));
      if(pauseReview(row))pause.open=true;
    }
    if(!managed)view.append(pause);else view.append(timeline);
    if(!managed&&review(row))view.append(element('p',row.attempts?.length?'30-day review · No customer reply after outreach.':'30-day review · No activity logged.','review-alert'));
    const contact=element('details');contact.append(element('summary','Log contact'));
    const outcome=selectOptions(['Reached customer','Left voicemail'],'Reached customer',()=>{},'Call outcome');
    contact.append(outcome,button('Log call',async()=>{
      row.attempts=[...(row.attempts||[]),today];
      if(outcome.value==='Reached customer')row.touch=today;
      try{await registerOpportunity(row);await window.TXTURSalesLink.request('activity',{id:saleId(row),label:'Call recorded',eventKey:crypto.randomUUID(),description:outcome.value});}
      catch(error){feedback=error.message;render();return;}
      row.events=[...(row.events||[]),outcome.value+' · '+label(today)];
      persist('Call logged.',row);
    }));
    const step=element('details');step.append(element('summary',review(row)?'Keep open with dated reason':'Set next step'));
    const [actionWrap,action]=field('Next action','text',row.next||'');
    const [dueWrap,due]=field('Due date','date',row.due||today);
    const [reasonWrap,reason]=field('Reason to keep open','text');
    const [waitWrap,wait]=field('Customer asked to wait','checkbox');wait.checked=Boolean(row.waiting);
    step.append(actionWrap,dueWrap,waitWrap);
    if(review(row))step.append(reasonWrap);
    step.append(button('Save next step',()=>{
      if(!action.value.trim()||!due.value||review(row)&&(!reason.value.trim()||due.value<today)){status.textContent='Enter the next action, date, and a reason if the draft is under review.';return;}
      if(review(row)){row.reviewUntil=due.value;row.events=[...(row.events||[]),'Kept open · '+reason.value.trim()];}
      row.next=action.value.trim();row.due=due.value;row.waiting=wait.checked;persist('Next step saved.',row);
    }));
    const lost=element('details');lost.append(element('summary','Close as lost'));
    const [whyWrap,why]=field('Reason','text');
    async function archiveRecord(disposition,reason){
      try{
        const bridge=window.TXTURSalesLink;
        let data;
        try{data=await bridge.request('get',{id:saleId(row)});}
        catch{data=await registerOpportunity(row);}
        const archived=await bridge.request('archive',{id:saleId(row),version:data.opportunity.version,disposition,reason});
        applySharedOpportunity(row,archived.opportunity);
        detail=undefined;persist('Sales record archived.',row);
      }catch(error){status.textContent=error.message;}
    }
    lost.append(whyWrap,button('Mark lost',async()=>{
      if(!why.value.trim()){status.textContent='Enter a reason to close this sales record.';return;}
      await archiveRecord('Lost',why.value.trim());
    }));
    if(row.projectId){
      lost.append(button('Archive completed project',async()=>{
        const reason=window.prompt('Reason for archiving this completed project','Project complete');
        if(reason?.trim())await archiveRecord('Converted',reason.trim());
      }));
    }
    if(nextPanel&&!managed)nextPanel.insertBefore(step,status);
    view.append(contact,...(nextPanel||managed?[]:[step]),lost);
    return view;
  }
  const paidGrowthOrders=orders.filter(row=>row.source==='Shopify'&&row.status==='PAID'&&!row.transaction.cancelledAt);
  const growthAttribution=window.threadGrowthOrders||{};
  const growthByCustomer=new Map();
  for(const row of paidGrowthOrders){
    if(!row.customer)continue;
    const id=primaryId(row.customer);
    const at=row.transaction.processedAt||row.transaction.createdAt;
    const previous=growthByCustomer.get(id);
    if(!previous||Date.parse(at)>Date.parse(previous.transaction.processedAt||previous.transaction.createdAt))
      growthByCustomer.set(id,row);
  }
  function loadGrowthBuyers(){
    const openQuotes=new Set(records.filter(row=>active(row)||row.status==='Unreviewed'&&
      ['OPEN','INVOICE_SENT'].includes(row.sourceStatus)).map(row=>primaryId(row.customer)));
    return [...growthByCustomer].flatMap(([id,row])=>{
      const contact=contactById.get(id);
      const attribution=growthAttribution[row.key];
      if(!contact||!attribution)return [];
      const aliases=new Set(members(id).map(customer=>customer.email?.toLowerCase()).filter(Boolean));
      const last=archivedMatches(contact).reduce((newest,message)=>{
        const address=message?.from?.[0]?.toLowerCase();
        return !message?.sent&&aliases.has(address)&&Date.parse(message.at)>(Date.parse(newest?.at)||0)?message:newest;
      },null);
      const email=profileEmail(contact);
      return [{id,name:contact.name,email,shopifyId:id,orderId:row.key,orderRef:row.id,
        ...attribution,deliveryOrder:row.key,
        order:(row.transaction.lineItems?.nodes||[]).map(item=>item.name).filter(Boolean).slice(0,4).join(' · '),
        activeQuote:openQuotes.has(id),
        hardOrderHold:['ON_HOLD','REQUEST_DECLINED'].includes(row.fulfillment),
        orderHold:['UNFULFILLED','PARTIALLY_FULFILLED','PENDING_FULFILLMENT'].includes(row.fulfillment),
        lastExchange:last&&{at:last.at,title:last.title,url:last.url},
        recentExchange:Boolean(last&&Date.parse(last.at)>=Date.parse(today)-30*day),
      }];
    });
  }
  async function qualifyGrowthLead(row,title,id){
    if(title.length>160)throw Error('Use 160 characters or fewer for the project title.');
    if(records.some(record=>saleId(record)===id))return;
    const lead={id,title,customer:row.name,shopifyId:row.shopifyId,email:row.email||'',
      owner:row.owner,store:row.showroom,created:today,next:'Follow up on confirmed interest'};
    const {opportunity}=await window.TXTURSalesLink.request('create',{...lead,kind:'lead',source:'reconnect'});
    const record=addOpportunity(opportunity);record.next=lead.next;
  }
  function currentSalesRep(){
    const address=window.TXTUROutlookMail?.accountAddress?.trim().toLowerCase();
    const roster=window.threadGrowthStaff||{};
    return address&&Object.hasOwn(roster,address)?roster[address]:'';
  }
  const customerReminders=window.TXTURCustomerReminders?.create({
    element,button,canonical:primaryId,findCustomer:id=>contactById.get(id),
    getOwner:()=>window.TXTUROutlookMail?.accountAddress?.trim().toLowerCase()||'local',
    openCustomer:contact=>{tab='Contacts';query=contact.name;openProfile(contact);},
    refresh:render,
  });
  const customerGrowth=window.TXTURSalesGrowth?.create({
    element,button,today,refresh:render,outlookOriginal,loadBuyers:loadGrowthBuyers,
    currentRep:currentSalesRep,
    hasOrderImport:Object.keys(growthAttribution).length>0,
    orders:paidGrowthOrders.map(row=>row.transaction),qualify:qualifyGrowthLead,
  });
  const postcardCampaigns=window.TXTURPostcardCampaigns?.create({element,button});
  const deliverySandbox=window.TXTURDeliverySandbox?.create({element,button});
  window.addEventListener('txtur-microsoft-account',()=>{
    syncHomeowners({requests:[],staff:[],market:''});homeownerLoadError='';
    if(tab==='Campaigns'&&!postcardCampaigns?.canOpen())tab='Comms';
    render();
    loadHomeowners();
    loadSalesDirectory();
  });
  function render() {
    for(const control of nav.children){
      control.setAttribute('aria-current',control.textContent===tab?'page':'false');
      if(control.textContent==='Campaigns')control.hidden=!postcardCampaigns?.canOpen();
    }
    main.hidden=tab!=='Comms';panel.hidden=tab==='Comms';
    if(tab==='Comms'){updateCategoryIndex();activeClients();return;}
    panel.classList.toggle('contacts-workspace',tab==='Contacts');
    panel.classList.toggle('sales-workspace',tab==='Sales');
    panel.classList.toggle('orders-workspace',tab==='Orders');
    const title=element('h2',tab);title.id='workspace-title';
    panel.replaceChildren(title);
    if(tab==='Sales'&&(detail||profile)){
      const recordView=element('div',null,'sales-record-view');
      recordView.append(inspector());
      panel.append(recordView);
      return;
    }
    if(snapshot&&tab==='Orders')panel.append(element('p',orderCoverage,'workspace-coverage'));
    const layout=element('div',null,'review-layout');
    const result=element('section',null,'review-results');
    if(tab==='Contacts'){
      if(mailHistory)result.append(element('small','Outlook contact history · '+labelHistoryDate(mailHistory.start)+' to '+labelHistoryDate(mailHistory.end)));
      searchList(result,contactResults);
    }
    if(tab==='Sales'){
      if(customerGrowth){
        const navigation=viewSwitcher('Sales section',['Pipeline','Customer growth'],salesSection,value=>{
          salesSection=value;render();
          panel.querySelector('[aria-label="Sales section"] [aria-pressed="true"]')?.focus();
        });
        result.append(navigation);
      }
      if(customerGrowth&&salesSection==='Customer growth'){
        if(deliverySandbox?.canOpen())result.append(button('Review delivery sandbox',()=>{tab='Orders';history=false;deliverySandboxOpen=true;detail=profile=undefined;render();}));
        customerGrowth.mount(result);
      }
      else pipeline(result);
    }
    if(tab==='Orders')ordersView(result);
    if(tab==='Campaigns')postcardCampaigns?.mount(result);
    if(tab==='Admin'){
      if(!window.threadHosted)result.append(element('h3','Richmond handoff preview'),
        element('p','Try the sample customer as sales staff or as a CRM admin. This switch applies only to the sample.'),
        selectOptions(['Sales staff','CRM admin'],previewRole,value=>{previewRole=value;render();},'Sample role'),
        button('Open Jordan Brooks',()=>{tab='Contacts';query='Jordan Brooks';openProfile(contactById.get(handoff.contact));}));
      const salesView=element('label','Sales scoreboard preview');
      salesView.append(selectOptions(scoreViews,scoreView,value=>{
        scoreView=value;
        try{localStorage.setItem('txtur-sales-score-view',value);}catch{}
      },'Sales scoreboard preview'));
      result.append(salesView);
      result.append(element('h3','Integrations'),element('p',snapshot?'Shopify snapshot · '+timeLabel(snapshot.syncedAt)+' · '+snapshot.customers.length+' customers · '+snapshot.draftOrders.length+' open drafts · '+snapshot.orders.length+' orders':'Shopify snapshot unavailable.'),element('h3','People and access'),element('p','Salesperson view · Sample assignment.'),element('h3','Sales defaults'),element('p','Cooling starts after seven days without customer contact.'));
    }
    layout.append(result);
    if(detail||profile){layout.classList.add('review-reading');layout.append(inspector());}
    panel.append(layout);
  }
  for(const name of tabs)nav.append(button(name,()=>{
    tab=name;query='';detail=profile=undefined;feedback='';
    if(name==='Sales'){scope='Mine';queue='All active';salesSection='Pipeline';}
    if(name==='Orders'){history=false;deliverySandboxOpen=false;disposition='All';}
    render();
    if(name==='Comms')document.dispatchEvent(new Event('txtur:comms-home'));
    if(name==='Sales'){loadSalesDirectory();loadHomeowners();}
    window.scrollTo(0,0);
  }));
  render();
  loadSalesDirectory();
  loadHomeowners();
  window.addEventListener('txtur-drafting-updated',()=>{if(!detail&&!profile)loadSalesDirectory();});
  document.addEventListener('txtur:drafting-appointment',async event=>{
    await loadSalesDirectory();const record=records.find(row=>row.salesNumber===event.detail?.salesId);
    if(!record||!active(record)||!record.drafting)return;
    tab='Sales';salesSection='Pipeline';detail=profile=undefined;open(record);
    const controls=panel.querySelector('.drafting-appointment-edit');if(controls){controls.open=true;controls.scrollIntoView({block:'center'});}
  });
  setInterval(()=>{if(tab==='Sales'&&!detail&&!profile)loadSalesDirectory();},60000);

  // Hosted Thread: bring Shopify sales into an open page without disturbing work in progress.
  let liveSince=snapshot?.syncedAt, liveWaiting=false, liveBusy=false;
  function applyShopify(change){
    for(const row of change.customers||[]){
      const known=contactById.get(row.id), contact=shopifyContact(row);
      if(known){Object.assign(known,contact);continue;}
      snapshot.customers.push(row);shopifyContacts.push(contact);contacts.push(contact);contactById.set(row.id,contact);
    }
    if(change.customers)rebuildGroups();
    for(const [kind,source] of [['orders',change.orders],['drafts',change.draftOrders]])for(const row of source||[]){
      const list=kind==='orders'?orders:records;
      let record=list.find(item=>item.key===row.id);
      if(kind==='drafts'&&row.status==='COMPLETED'){
        if(!record||record===detail)continue;
        list.splice(list.indexOf(record),1);
        const activity=contactActivity.get(record.customer);
        if(activity)activity.drafts=activity.drafts.filter(item=>item!==record);
        continue;
      }
      if(record){
        // Stage and project name may have been set by staff since the draft arrived.
        const {stage,project,...fresh}=kind==='orders'?orderRecord(row):sourceRecord(row);
        Object.assign(record,fresh);
      }
      else{
        record=kind==='orders'?orderRecord(row):{...draftRecord(row),...restored[row.id]};
        list.push(record);
        if(kind==='orders')snapshot.orders.push(row);else snapshot.draftOrders.push(row);
      }
      indexNumber(record);indexActivity(kind,record);
    }
  }
  async function checkShopify(){
    if(document.hidden||liveBusy)return;
    liveBusy=true;
    try{
      const response=await fetch('/shopify-live?since='+encodeURIComponent(liveSince),{redirect:'error'});
      if(response.ok)for(const change of await response.json()){
        applyShopify(change);liveSince=snapshot.syncedAt=change.at;liveWaiting=true;
      }
    }catch{}finally{liveBusy=false;}
    const typing=panel.contains(document.activeElement)&&document.activeElement.matches('input,textarea,select');
    if(liveWaiting&&tab!=='Comms'&&!detail&&!profile&&!typing&&!document.querySelector('dialog[open]')){
      liveWaiting=false;
      const top=window.scrollY;render();window.scrollTo(0,top);
    }
  }
  if(window.threadHosted&&liveSince){
    setInterval(checkShopify,8000);
    document.addEventListener('visibilitychange',checkShopify);
  }
})();
