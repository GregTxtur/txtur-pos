const outlook=window.commsOutlookSnapshot;
const originalThread=item=>item.liveThread||window.commsOutlookThreads?.[item.id];
function linkedSources(item){
  const found=[];
  const seen=new Set([item.id]);
  const queue=[item.id];
  for(const parent of queue){
    for(const child of samples){
      if(state.linked[child.id]!==parent||seen.has(child.id))continue;
      seen.add(child.id);queue.push(child.id);found.push(child);
    }
  }
  return found;
}
function threadFor(item){
  const current=originalThread(item);
  const related=linkedSources(item);
  if(!current||!related.length)return current;
  const entries=[item,...related].flatMap(source=>(originalThread(source)?.messages||[]).map(
    message=>({...message,threadTitle:source.title})));
  const unique=new Map(entries.map(message=>[[message.at,message.sender,message.body].join('\u0000'),message]));
  return {...current,messages:[...unique.values()].sort((a,b)=>Date.parse(a.at)-Date.parse(b.at))};
}
const timeLabel=value=>!Number.isFinite(Date.parse(value))?'':new Intl.DateTimeFormat('en-US',{
  month:'short',day:'numeric',hour:'numeric',minute:'2-digit',timeZone:'America/New_York'
}).format(new Date(value))+' ET';
const lastMessage=item=>threadFor(item)?.messages.at(-1);
let microsoftOutlook=null,microsoftTeams=null;
const workspaceMessages=()=>[...(microsoftOutlook??(outlook?.items||[])),...(microsoftTeams??[])];
let samples=workspaceMessages();
const $=id=>document.getElementById(id);
let microsoftAccount='';
const replyAttachments=new Map();
const repliesSending=new Set();
let state={placement:{},tasks:{},reviewed:{},drafts:{},trash:{},priority:{},archive:{},linked:{},turn:{},teamsNextMove:{},teamsCleared:{},teamsUnread:{},teamsReadAt:{},mutedSenders:{}};
try{state={...state,...JSON.parse(localStorage.getItem('txtur-comms-after-hours'))};}catch{}
function save(){
  try{localStorage.setItem('txtur-comms-after-hours',JSON.stringify(state));return true;}
  catch{return false;}
}
function turnFor(item){
  if(item.source==='Teams')return state.teamsNextMove[item.id]||null;
  const latest=lastMessage(item);
  const override=state.turn[item.id];
  if(override&&(!item.microsoft||override.message===item.latestId))return override;
  if(item.operationalAlert==='voicemail')return {owner:'you',since:latest?.at||item.receivedAt};
  return latest?{owner:latest.sent?'them':'you',since:latest.at}:null;
}
function setTurn(item,owner){
  const current=turnFor(item);
  if(item.source==='Teams'){
    if(owner==='neutral')delete state.teamsNextMove[item.id];
    else if(current?.owner!==owner)state.teamsNextMove[item.id]={owner,since:new Date().toISOString()};
  }else{
    const incoming=threadFor(item)?.messages.findLast(message=>!message.sent);
    state.turn[item.id]={
      owner,message:item.latestId,
      since:current?.owner===owner?current.since:owner==='you'?(incoming?.at||new Date().toISOString()):new Date().toISOString(),
    };
  }
  save();render();
}
function aged(item){
  const turn=turnFor(item);
  return turn?.owner==='you'&&Date.now()-Date.parse(turn.since)>=48*60*60*1000;
}
let selected=null,filter='All',showAged=false,showAttention=false;
let sortingLiveMessages=false;
const conversation=$('conversation');
let returnFocus;
function closeReader(){
  selected=null;render();
  (returnFocus&&document.getElementById(returnFocus)||$('filters').querySelector('button'))?.focus();
}
document.addEventListener('txtur:comms-home',()=>{
  selected=null;returnFocus=null;filter='All';showAged=false;showAttention=false;sortTeamsByWait=false;
  render();
});
$('close-thread').onclick=closeReader;
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&selected&&event.target.closest('#conversation'))closeReader();
});
function element(tag,text,className){const el=document.createElement(tag);if(text)el.textContent=text;if(className)el.className=className;return el;}
function button(text,run){const el=element('button',text);el.type='button';el.onclick=run;return el;}
const activityId=item=>item.activityId||item.latestId;
const isRead=item=>item.microsoft?
  state.reviewed[item.id]===activityId(item)||(!state.teamsUnread[item.id]&&Boolean(item.wasRead)):
  state.reviewed[item.id]??Boolean(item.wasRead);
const clearedTeam=item=>state.teamsCleared[item.id]?.account===microsoftAccount&&state.teamsCleared[item.id];
function markRead(item){
  state.reviewed[item.id]=item.microsoft?activityId(item):true;
  if(item.source==='Teams'&&item.receivedAt)state.teamsReadAt[item.id]=item.receivedAt;
  delete state.teamsUnread[item.id];
}
function isRoutineOrderReminder(item){
  return /^Airtable Automations$/i.test(item.sender||'')
    && /^Please Check Order Status\b/i.test(item.title)
    && /\bsix weeks\b/i.test(item.body);
}
const isFyi=item=>state.placement[item.id]??(item.operationalAlert==='voicemail'?false:
  Boolean(item.fyi||item.operationalAlert==='airtable'||isRoutineOrderReminder(item)));
const needsAttention=item=>turnFor(item)?.owner==='you';
function open(item){
  returnFocus=document.activeElement?.id?.replace('expanded-','row-');
  if(categoryDialog.open)categoryDialog.close();
  selected=item;
  markRead(item);save();render();$('close-thread').focus();
  if(item.microsoft)loadMicrosoftConversation(item);
}
window.openThreadConversation=open;
const iconPaths={
  Unread:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m4 7 8 6 8-6"/>',
  Read:'<path d="M3 10 12 3l9 7v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="m3 10 9 6 9-6"/>',
  Dismiss:'<path d="m6 6 12 12M6 18 18 6"/>',
};
function rowIcon(label){
  return '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+iconPaths[label]+'</svg>';
}
function marker(label,text){
  const badge=element('span',text);badge.className='row-marker';badge.title=label;
  badge.setAttribute('aria-label',label);badge.setAttribute('role','img');
  return badge;
}
function isHiddenFromComms(item){
  if(item.source!=='Outlook')return false;
  const subject=String(item.title||'').trim();
  const promotion=/^(?:(?:picks? for you|recommended for you)\s*[:–—-]\s*)?(?:fresh new arrivals|new arrivals just dropped)\b/i;
  return Boolean(item.senderAddress&&state.mutedSenders[item.senderAddress])||promotion.test(subject);
}
function renderHiddenSenders(){
  const container=$('hidden-sender-list');
  const senders=Object.entries(state.mutedSenders);
  container.replaceChildren(...senders.map(([address,name])=>{
    const row=element('div',null,'tools');
    row.append(element('span',name+' · '+address),button('Show again',()=>{
      delete state.mutedSenders[address];save();render();
    }));
    return row;
  }));
  if(!senders.length)container.append(element('p','No senders hidden.'));
}
function clearFromWorkflow(item,reason){
  if(reason==='Dismissed')state.reviewed[item.id]=true;
  state.archive[item.id]=reason;save();
  if(categoryDialog.open)categoryDialog.close();
  if(selected===item)closeReader();else render();
}
function clearTeam(item){
  const {id,title,chat,team,channel,latestId}=item;
  state.teamsCleared[id]={id,title,chat,team,channel,latestId,account:microsoftAccount,
    at:Math.max(Date.now(),Date.parse(item.receivedAt)||0)};
  markRead(item);save();
  if(selected?.id===id)closeReader();else render();
}
function returnTeam(item){
  delete state.teamsCleared[item.id];
  delete state.reviewed[item.id];
  state.teamsUnread[item.id]=true;
  save();
}
const newerTeamMessage=(entry,at)=>Date.parse(at)>entry.at;
async function restoreTeam(entry){
  try{
    if(!samples.some(item=>item.id===entry.id)){
      const mail=window.TXTUROutlookMail;
      let item;
      if(entry.chat){
        const {messages}=await mail.request('teamsMessages',{chat:entry.chat});
        const message=messages.at(-1);
        if(!message)throw new Error('This Teams conversation is unavailable.');
        item=liveTeamsItem({...message,chat:entry.chat,title:entry.title,read:true});
      }else item=await clearedChannelItem(entry);
      if(entry.account!==microsoftAccount||!state.teamsCleared[entry.id])return;
      if(!samples.some(candidate=>candidate.id===item.id)){
        microsoftTeams=[...(microsoftTeams||[]),item];samples=workspaceMessages();
      }
    }
    delete state.teamsCleared[entry.id];save();render();
  }catch(error){notify(error.message);}
}
function teamClearButton(item){
  const control=button('Clear',()=>clearTeam(item));
  control.title='Clear from dashboard';
  control.setAttribute('aria-label','Clear '+item.title+' from dashboard');
  control.className='teams-clear';
  return control;
}
function teamsExchange(item){
  const list=element('div',null,'teams-turns');
  for(const [sender,time,body] of [...(item.earlier||[]),...item.recent]){
    const entry=element('section',null,sender==='You'?'teams-turn teams-own':'teams-turn');
    const meta=element('div',null,'teams-meta');
    meta.append(element('strong',sender),element('small',time));
    entry.append(meta,element('p',body));list.append(entry);
  }
  return list;
}
function updateHeadline(item){
  const subject=String(item.title||'Untitled message').trim();
  const purchase=subject.match(/purchase (?:request|order)\s*[-–—]\s*(.+?)\s*[-–—]\s*\d+\s*(?:yards?|yds?)\b/i);
  const order=subject.match(/\bTU[ -]?\d+\b/i);
  const content=[item.brief,item.body,item.fullBody].filter(Boolean).join(' ');
  if(purchase&&order&&/\b(?:attached is|please find|attached you.ll find)\b[^.!?]{0,100}\backnowledg(?:e)?ment\b/i.test(content)){
    return 'Vendor acknowledgement · '+order[0].toUpperCase()+' · '+purchase[1].trim();
  }
  return subject;
}
let updateHeadlineQueue=Promise.resolve();
const requestedUpdateHeadlines=new Map();
let headlineServiceUnavailable=false;
function applyUpdateHeadline(item,title){
  const token=window.txturSalesBridgeToken;
  if(!token||location.protocol!=='file:')return;
  const subject=item.title.slice(0,500);
  const message=[item.body,item.fullBody,item.brief].find(value=>typeof value==='string'&&value.trim())?.slice(0,4000)||'';
  if(!message)return;
  const key=JSON.stringify([subject,message]);
  if(!requestedUpdateHeadlines.has(key)){
    const request=updateHeadlineQueue.then(async()=>{
      if(headlineServiceUnavailable)return;
      try{
        const response=await fetch('http://127.0.0.1:60460/headline',{
          method:'POST',headers:{'Content-Type':'application/json','X-TXTUR-Sales':token},
          body:JSON.stringify({subject,message}),signal:AbortSignal.timeout(22000)
        });
        if(response.ok)return (await response.json()).headline;
        if(response.status===503)headlineServiceUnavailable=true;
      }catch{headlineServiceUnavailable=true;}
    });
    requestedUpdateHeadlines.set(key,request);
    updateHeadlineQueue=request;
  }
  requestedUpdateHeadlines.get(key).then(headline=>{
    if(headline&&title.isConnected)title.firstChild.data=headline;
  });
}
const updatesPanel=document.querySelector('.updates');
const inboxPanel=document.querySelector('.inbox-pane');
const teamsPanel=document.querySelector('.teams-pane');
if(updatesPanel&&inboxPanel&&typeof ResizeObserver!=='undefined'){
  new ResizeObserver(([entry])=>{
    const height=entry.target.offsetHeight+'px';
    updatesPanel.style.setProperty('--updates-height',height);
    teamsPanel?.style.setProperty('--updates-height',height);
  }).observe(inboxPanel);
}
function card(item,compact=false,prefix='row-'){
  const b=button('',()=>open(item));b.className='thread';b.id=prefix+item.id;b.setAttribute('aria-current',String(item===selected));
  const title=element('strong',compact?updateHeadline(item):item.title);
  if(compact){
    applyUpdateHeadline(item,title);
    b.title=item.title;
    if(!isRead(item))b.setAttribute('aria-description','Unread');
  }
  if(!compact&&!isRead(item))title.append(element('small','New'));

  const copy=element('div');copy.append(title);
  if(!compact){
    const sender=item.sender||item.senderAddress;
    if(sender)copy.append(element('span',sender,'outlook-row-sender'));
  }
  if(state.priority[item.id])title.append(element('small','High priority'));
  if(item.drafting){
    const marker=element('small',item.drafting.ambiguous?'Review Sales ID':`Sales ID ${item.drafting.salesId}${item.drafting.respond?' · Respond':''}`,'drafting-mail-marker');title.append(marker);
  }
  b.append(copy);
  const row=element('div');row.className='message-row';
  if(!compact)row.classList.add('outlook-message-row');
  const markers=element('div');markers.className='row-markers';
  const relationship=item.kind.startsWith('Internal')?'Internal':'External';
  markers.append(marker(relationship,relationship==='Internal'?'IN':'EXT'));
  const readStatus=isRead(item)?'Read':'Unread';
  const envelope=marker(readStatus);envelope.innerHTML=rowIcon(readStatus);markers.append(envelope);
  const latest=lastMessage(item);
  if(latest||!item.snapshot)markers.append(directionBadge(Boolean(latest?.sent)));
  const received=threadFor(item)?.messages.findLast(message=>!message.sent)?.at||item.receivedAt;
  const age=messageAge(received,'Latest received email');
  if(age)markers.append(age);
  row.append(b,markers,dismissControl(item));return row;
}
function dismissControl(item){
  const dismiss=button('',()=>clearFromWorkflow(item,'Dismissed'),'row-dismiss');
  dismiss.className='row-dismiss';dismiss.title='Dismiss from Comms';
  dismiss.setAttribute('aria-label','Dismiss '+item.title+' from Comms');
  dismiss.innerHTML=rowIcon('Dismiss');
  return dismiss;
}

function editLinkedTask(item){
  const dialog=$('task-dialog');
  const form=$('task-form');
  const input=$('linked-task-title');
  const existing=state.tasks[item.id];
  const defaultTitle=item.action||item.title;
  $('task-dialog-title').textContent=existing?'Rename task':'Add task';
  $('save-linked-task').textContent=existing?'Save title':'Add task';
  input.value=existing?.title||defaultTitle;
  $('cancel-linked-task').onclick=()=>dialog.close();
  form.onsubmit=event=>{
    event.preventDefault();
    state.tasks[item.id]={...state.tasks[item.id],done:state.tasks[item.id]?.done??false,title:input.value.trim()||defaultTitle};
    save();
    dialog.close();
    render();
    $('edit-linked-task')?.focus();
  };
  dialog.showModal();
  input.select();
}

const categoryIcons={Quotes:'S',Actions:'✓',Questions:'?',Memos:'≡'};
const buckets=['Quotes','Actions','Questions','Memos'];
function categoryIcon(name){
  const icon=element('span',categoryIcons[name],'category-glyph'+(name==='Quotes'?' category-glyph-quote':''));
  icon.setAttribute('aria-hidden','true');
  return icon;
}
function categoryHeading(name){
  const heading=element('h3');
  heading.append(categoryIcon(name),document.createTextNode(name));return heading;
}
function updateCategoryIndex(){
  const inbox=$('inbox');
  const overflows=[...inbox.children].some(panel=>panel.getBoundingClientRect().bottom>window.innerHeight);
  $('category-index').hidden=!inbox.getClientRects().length||!(buckets.length>4||overflows);
}
window.addEventListener('resize',updateCategoryIndex);
const categoryDialog=$('category-dialog');
function categoryMetrics(items){
  if(sortingLiveMessages)return 'Sorting messages…';
  const read=items.filter(isRead).length;
  return `${items.length} total · ${read} read · ${items.length-read} unread`;
}
function expandCategory(name,items){
  $('category-title').textContent=name;
  $('category-metrics').textContent=categoryMetrics(items);
  $('category-rows').replaceChildren(...items.map(item=>card(item,false,'expanded-')));
  categoryDialog.showModal();
}
const linkDialog=$('link-dialog');
let linkTarget,linkCandidate;
function normalizedSubject(title){
  return title.replace(/^(?:(?:re|fw|fwd):\s*)+/i,'').toLowerCase().replace(/[^a-z0-9 ]/g,' ').replace(/\s+/g,' ').trim();
}
function linkCandidates(item){
  return samples.filter(source=>source!==item&&source.snapshot&&!state.linked[source.id]);
}
function suggestedLinks(item){
  const normalized=normalizedSubject(item.title);
  if(normalized.length<10||!item.sender)return [];
  return linkCandidates(item).filter(source=>source.sender===item.sender&&normalizedSubject(source.title)===normalized);
}
function openLinkDialog(item){
  linkTarget=item;linkCandidate=null;$('link-query').value='';renderLinkResults();linkDialog.showModal();$('link-query').focus();
}
function renderLinkResults(){
  const query=$('link-query').value.trim().toLowerCase();
  const suggestions=suggestedLinks(linkTarget);
  const results=(query?linkCandidates(linkTarget).filter(source=>{
    const thread=originalThread(source);
    return [source.title,source.sender,source.body,...(thread?.messages.flatMap(message=>[message.sender,message.preview])||[])]
      .filter(Boolean).join(' ').toLowerCase().includes(query);
  }):suggestions).slice(0,30);
  $('link-results').replaceChildren(...(results.length?results.map(source=>{
    const result=button('',()=>previewLink(source),'link-result');
    result.className='link-result';
    const where=state.trash[source.id]?'In Trash':state.archive[source.id]?'Cleared':isFyi(source)?'Updates':'Primary';
    result.append(element('strong',source.title),element('small',[source.sender,source.time,where].filter(Boolean).join(' · ')));
    return result;
  }):[element('p',query?'No matches among loaded conversations.':'Search to find older conversations.')]));
  $('link-preview').hidden=true;
  linkCandidate=null;
}
function previewLink(source){
  linkCandidate=source;
  const panel=$('link-preview');
  const messages=originalThread(source)?.messages||[];
  const parts=messages.length?messages.map(message=>{
    const section=element('article');
    section.append(element('small',(message.sent?'You':message.sender)+' · '+timeLabel(message.at)),element('blockquote',message.body||message.preview));
    return section;
  }):[element('blockquote',source.body)];
  const originals=element('details',null,'link-originals');
  originals.append(element('summary','Review original messages'),...parts);
  const confirm=button('Confirm link',()=>{
    if(linkCandidate!==source||!linkCandidates(linkTarget).includes(source))return;
    state.linked[source.id]=linkTarget.id;save();linkDialog.close();render();
  });confirm.className='primary-action';
  panel.replaceChildren(element('h3',source.title),element('p',source.brief),originals,
    element('p','Link this to “'+linkTarget.title+'” in Comms? Replies still use the active Outlook thread.'),confirm);
  panel.hidden=false;
}
$('link-query').oninput=renderLinkResults;
function splitMessage(body){
  const lines=String(body||'').replace(/\r\n?/g,'\n').split('\n');
  const quoteStart=lines.findIndex((line,index)=>{
    if(index===0||!lines.slice(0,index).some(prior=>prior.trim()))return false;
    if(/^\s*(?:-{2,}\s*Original Message\s*-{2,}|On .+ wrote:)\s*$/i.test(line))return true;
    if(!/^\s*(?:\*\*)?From(?:\*\*)?\s*:/i.test(line))return false;
    return /\b(?:Sent|Date|To|Subject)\s*(?:\*\*)?\s*:/i.test(lines.slice(index,index+6).join(' '));
  });
  const own=quoteStart<0?lines:lines.slice(0,quoteStart);
  const clean=own.filter(line=>!/^\s*>/.test(line))
    .join('\n').replace(/<mailto:[^>]+>/gi,'').replace(/\n{3,}/g,'\n\n').trim();
  const quoted=[...own.filter(line=>/^\s*>/.test(line)),...(quoteStart<0?[]:lines.slice(quoteStart))]
    .join('\n').trim();
  return [clean,quoted];
}
let sortTeamsByWait=false;
function waitingLabel(since,now=Date.now()){
  if(!Number.isFinite(Date.parse(since)))return '';
  const minutes=Math.max(0,Math.floor((now-Date.parse(since))/60000));
  if(minutes<1)return 'Just now';
  if(minutes<60)return minutes+'m';
  const hours=Math.floor(minutes/60);
  return hours<24?hours+'h':Math.floor(hours/24)+'d';
}
function messageAge(at,label){
  const age=waitingLabel(at);
  if(!age)return null;
  const clock=element('time',age,'message-age');
  clock.dateTime=at;
  clock.title=label+' · '+timeLabel(at);
  clock.setAttribute('aria-label',clock.title);
  return clock;
}
function directionBadge(sent){
  return element('span',sent?'Responded':'Received',
    'direction-badge '+(sent?'direction-sent':'direction-received'));
}
function teamsCard(item){
  const unread=!isRead(item);
  const turn=turnFor(item);
  const row=element('div',null,'teams-row');
  row.dataset.unread=String(unread);
  const control=button('',()=>open(item));control.className='teams-thread';control.id='row-'+item.id;
  control.setAttribute('aria-current',String(item===selected));
  const top=element('span',null,'teams-row-top');
  const dot=element('span',null,'teams-unread-dot');
  dot.setAttribute('aria-hidden','true');
  const title=element('strong',item.title);
  top.append(dot,title);
  const age=messageAge(item.receivedAt,'Latest Teams message');
  if(age)top.append(age);
  const preview=element('span',item.brief,'teams-row-preview');
  if(unread&&item.sender&&item.sender!==item.title)preview.prepend(element('strong',item.sender+' · '));
  const meta=element('span',null,'teams-row-meta');
  const category={Quotes:'Quote',Actions:'Action',Questions:'Question',Memos:'Memo'}[item.group];
  if(category)meta.append(element('span',category,'teams-category'));
  meta.append(directionBadge(Boolean(item.sent)));
  const mentioned=unread&&teamsMentioned(item);
  if(mentioned)meta.append(element('span','Mentioned you','teams-category'));
  const wait=waitingLabel(turn?.since);
  const nextMove=turn?.owner==='you'?'Your move':turn?.owner==='them'?'Their move':'';
  if(nextMove)meta.append(element('span',nextMove+(wait?' · '+wait:''),turn.owner==='you'?'teams-needs-reply':'teams-next-move'));
  control.setAttribute('aria-label',[item.title,unread?'Unread':'Read',item.sent?'Responded':'Received',
    mentioned?'Mentioned you':'',nextMove&&(nextMove+(wait?' · '+wait:''))].filter(Boolean).join(', '));
  control.append(top,preview,meta);
  row.append(control,teamClearButton(item));
  return row;
}
function teamsActivityOrder(a,b){
  return messageTime(b.receivedAt)-messageTime(a.receivedAt);
}
const messageTime=value=>Date.parse(value)||0;
function teamsMentioned(item){
  const noted=teamMentionCache.get(categoryKey(item))??messageTime(item.mentionAt);
  return noted>Math.max(messageTime(item.readAt),messageTime(state.teamsReadAt[item.id]));
}
function teamsPriority(item){
  if(turnFor(item)?.owner==='you')return 0;
  return !isRead(item)&&(item.direct||teamsMentioned(item))?1:2;
}
const turnTime=item=>messageTime(turnFor(item)?.since)||Infinity;
function teamsPriorityOrder(a,b){
  const rank=teamsPriority(a), other=teamsPriority(b);
  return rank-other||(rank===0?turnTime(a)-turnTime(b):0)||teamsActivityOrder(a,b);
}
function teamsWaitOrder(a,b){
  return turnTime(a)-turnTime(b)||teamsPriorityOrder(a,b);
}
$('teams-waiting').onclick=()=>{
  sortTeamsByWait=!sortTeamsByWait;
  render();
};
function render(){
  const liveLabel=[microsoftOutlook&&'Live Outlook',microsoftTeams&&'Live Teams'].filter(Boolean).join(' + ');
  $('dataset-label').textContent=window.threadDraftingPreview?(window.threadPreviewLabel||'Fictional Drafting preview'):liveLabel||(outlook?.items.length?'Outlook snapshot · '+outlook.date:'');
  renderHiddenSenders();
  const live=samples.filter(i=>i.source==='Teams'?!clearedTeam(i):
    !state.trash[i.id]&&!state.archive[i.id]&&!state.linked[i.id]&&!isHiddenFromComms(i));
  $('teams-waiting').setAttribute('aria-pressed',String(sortTeamsByWait));
  const teams=live.filter(item=>item.source==='Teams').sort(sortTeamsByWait?teamsWaitOrder:teamsPriorityOrder);
  $('teams-list').replaceChildren(...(teams.length?teams.map(teamsCard):[element('p',microsoftTeams===null?'Connect Microsoft to load Teams.':'No Teams conversations')]));
  const inbox=live.filter(item=>item.source==='Outlook'&&!isFyi(item));
  const ageCount=inbox.filter(aged).length;
  const directionFilters=element('div',null,'direction-filter');
  directionFilters.style.setProperty('--active-tab',String(['All','Received','Responded'].indexOf(filter)));
  const indicator=element('span',null,'direction-indicator');
  indicator.setAttribute('aria-hidden','true');directionFilters.append(indicator);
  directionFilters.setAttribute('role','group');
  directionFilters.setAttribute('aria-label','Latest message direction');
  directionFilters.append(...['All','Received','Responded'].map(value=>{
    const control=button(value,()=>{filter=value;render();});
    control.setAttribute('aria-pressed',String(filter===value));
    return control;
  }));
  const late=button('48h+',()=>{showAged=!showAged;render();});
  late.className='age-filter';
  late.setAttribute('aria-label','48 hours or older · '+ageCount+' items awaiting your action');
  late.setAttribute('aria-pressed',String(showAged));
  const age=element('div',null,'age-controls');
  const ageMetric=element('span',null,'age-count');
  ageMetric.append(element('strong',String(ageCount)),element('span','overdue'));
  age.append(late,ageMetric);
  const attention=button('Needs attention',()=>{showAttention=!showAttention;render();});
  attention.setAttribute('aria-pressed',String(showAttention));
  $('filters').replaceChildren(directionFilters,attention,age);
  const directionMatches=item=>{
    if(filter==='All')return true;
    const latest=lastMessage(item);
    if(!latest&&item.snapshot)return false;
    const responded=item.microsoft?(item.sent||turnFor(item)?.owner==='them'):Boolean(latest?.sent);
    return filter===(responded?'Responded':'Received');
  };
  const primary=inbox.filter(item=>directionMatches(item)&&(!showAged||aged(item))&&(!showAttention||needsAttention(item)))
    .sort((a,b)=>Number(Boolean(state.priority[b.id]))-Number(Boolean(state.priority[a.id])));
  $('inbox-count').textContent=sortingLiveMessages?'Checking recent messages…':primary.length+' '+(primary.length===1?'conversation':'conversations');
  const groups=buckets.map(name=>{
    const items=primary.filter(i=>i.group===name);
    const group=element('section');group.className='bucket';
    const header=element('div');header.className='bucket-header';
    const label=element('div');
    label.append(categoryHeading(name),element('p',categoryMetrics(items)));
    const expand=button('Expand',()=>expandCategory(name,items));
    expand.setAttribute('aria-label','Expand '+name);
    expand.disabled=items.length===0;
    header.append(label,expand);
    const list=element('div');list.className='bucket-rows';
    list.append(...(items.length?items.map(item=>card(item)):[element('p','No conversations')]));
    group.append(header,list);return group;
  });
  $('inbox').replaceChildren(...groups);
  const index=element('table',null,'category-counts');
  index.setAttribute('aria-label','Outlook category counts');
  const headings=element('tr');
  for(const title of ['', 'Total','Read','Unread']){
    const heading=element('th',title);heading.scope='col';headings.append(heading);
  }
  const indexHeader=element('thead');indexHeader.append(headings);
  const indexBody=element('tbody');
  for(const name of buckets){
    const items=primary.filter(item=>item.group===name);
    const read=items.filter(isRead).length;
    const row=element('tr'), label=element('th');
    label.scope='row';
    const link=button('',()=>expandCategory(name,items));
    link.setAttribute('aria-label',name);link.title=name;link.append(categoryIcon(name));
    link.disabled=!items.length;
    label.append(link);row.append(label);
    for(const count of [items.length,read,items.length-read])row.append(element('td',sortingLiveMessages?'—':String(count)));
    indexBody.append(row);
  }
  index.append(indexHeader,indexBody);$('category-links').replaceChildren(index);
  requestAnimationFrame(updateCategoryIndex);
  $('highlights').replaceChildren(...live.filter(item=>item.source==='Outlook'&&isFyi(item)).map(item=>card(item,true)));
  $('archive').replaceChildren(...samples.filter(i=>i.source!=='Teams'&&state.archive[i.id]).map(item=>{
    const row=element('div');row.className='tools';
    row.append(element('span',item.title+' · '+state.archive[item.id]),button('Restore',()=>{delete state.archive[item.id];save();render();}));
    return row;
  }),...Object.values(state.teamsCleared).filter(entry=>entry.account===microsoftAccount).map(entry=>{
    const row=element('div',null,'tools');
    const restore=button('Restore',()=>restoreTeam(entry));
    restore.setAttribute('aria-label','Restore '+entry.title);
    row.append(element('span',entry.title+' · Teams'),restore);
    return row;
  }));
  $('trash').replaceChildren(...samples.filter(i=>i.source!=='Teams'&&state.trash[i.id]).map(item=>button('Restore '+item.title,()=>{delete state.trash[item.id];save();render();})));
  for(const [id,done] of [['tasks',false],['completed',true]]){
    const rows=samples.filter(i=>state.tasks[i.id]?.done===done).map(item=>{
      const row=element('div');row.className='task-row';
      const link=button(state.tasks[item.id].title||item.action||item.title,()=>open(item));link.className='task-link';link.id='task-'+item.id;
      row.append(link);
      if(item.source!=='Teams'&&state.trash[item.id]){const tag=element('small','Source in Trash');tag.className='task-source';row.append(tag);}
      row.append(button(done?'Reopen':'Complete',()=>{state.tasks[item.id].done=!done;save();render();}));return row;});
    $(id).replaceChildren(...(rows.length?rows:[element('p',done?'No completed tasks.':'No open tasks.','task-empty')]));
  }
  const item=selected;
  conversation.hidden=!item;
  conversation.classList.toggle('teams-reader',item?.source==='Teams');
  document.querySelector('main').classList.toggle('reading',Boolean(item));
  if(!item){$('detail').replaceChildren();return;}
  const tools=element('div',null,'reader-actions');
  const group=(label,...controls)=>{
    const actions=element('div',null,'reader-action-group');actions.setAttribute('role','group');actions.setAttribute('aria-label',label);
    actions.append(...controls);tools.append(actions);return actions;
  };
  const action=(label,description,run)=>{
    const control=button(label,run);control.title=description;control.setAttribute('aria-label',description);return control;
  };
  const priority=action('Flag','Flag high priority',()=>{state.priority[item.id]=!state.priority[item.id];save();render();});
  priority.setAttribute('aria-pressed',String(Boolean(state.priority[item.id])));
  const hasTask=Boolean(state.tasks[item.id]);
  const addTask=action(hasTask?'Rename task':'Add task',hasTask?'Rename linked task':'Add a task linked to this conversation',()=>editLinkedTask(item));
  addTask.id='edit-linked-task';
  if(!hasTask)addTask.className='primary-action';
  const quote=action('Draft quote','Quote drafting is planned',()=>{});quote.disabled=true;
  if(item.source==='Outlook'&&window.TXTUREmailQuote){
    quote.disabled=false;
    quote.textContent='Start quote in Spec';
    quote.title='Start quote in Spec';
    quote.setAttribute('aria-label','Start quote in Spec');
    quote.classList.add('primary-action');
    addTask.classList.remove('primary-action');
    quote.onclick=()=>window.TXTUREmailQuote.open({
      title:item.title,sender:item.sender,address:item.sent?'':item.senderAddress,url:item.outlookUrl,
      messages:originalThread(item)?.messages||[item],clean:classificationText,
      load:item.microsoft?async()=>{
        const {messages}=await window.TXTUROutlookMail.request('outlookConversation',{id:item.replyId});
        return messages;
      }:null
    });
  }
  const work=group('Follow up',addTask,priority,quote);
  if(item.drafting?.salesId)work.append(action('Appointment','Add or review a project appointment',()=>document.dispatchEvent(new CustomEvent('txtur:drafting-appointment',{detail:{salesId:item.drafting.salesId}}))));
  const linked=linkedSources(item);
  const linkControls=element('div',null,'linked-sources');
  if(item.snapshot&&!state.linked[item.id]){
    const count=suggestedLinks(item).length;
    work.insertBefore(action(count?'Link ('+count+')':'Link','Link related Outlook conversations',()=>openLinkDialog(item)),quote);
  }
  if(item.source==='Teams'){
    if(clearedTeam(item))group('Dashboard',action('Restore to dashboard','Restore to dashboard',()=>restoreTeam(clearedTeam(item))));
    else group('Dashboard',teamClearButton(item));
  }else{
    group('Move conversation',
      ...(item.source==='Outlook'?[action(isFyi(item)?'↑ Primary':'↘ Updates',isFyi(item)?'Move to Primary':'Move to Updates',()=>{
        state.placement[item.id]=!isFyi(item);save();render();if(isFyi(item)){closeReader();notify(item.title);}
      })]:[]),
      action('Dismiss','Dismiss from Comms',()=>clearFromWorkflow(item,'Dismissed')),
      ...(item.source==='Outlook'&&item.senderAddress?[action('Hide sender','Hide this sender from Comms without changing Outlook',()=>{
        state.mutedSenders[item.senderAddress]=item.sender||item.senderAddress;
        save();closeReader();
      })]:[]));
    group('Close or remove',
      action('Resolve','Mark conversation resolved',()=>clearFromWorkflow(item,'Mark resolved')),
      action('Done elsewhere','Mark handled outside Comms',()=>clearFromWorkflow(item,'Handled outside Comms')),
      action('Trash','Move to Comms Trash',()=>{state.trash[item.id]=true;save();closeReader();}));
  }
  if(linked.length){
    linkControls.append(element('h3','Linked conversations'));
    for(const source of linked){
      const row=element('div',null,'tools');
      row.append(element('span',source.title),button('Unlink',()=>{delete state.linked[source.id];save();render();}));
      linkControls.append(row);
    }
  }
  const turn=turnFor(item);
  const turnBar=element('div',null,'turn-controls');
  if(item.source==='Teams'||item.source==='Outlook'){
    const piece=element('span','♝','next-move-piece');
    piece.setAttribute('aria-hidden','true');
    const choices=element('div',null,'next-move-choices');
    choices.setAttribute('role','radiogroup');
    choices.setAttribute('aria-label','Next move');
    const moves=item.source==='Teams'?[['you','Yours'],['neutral','Neutral'],['them','Theirs']]:[['you','Yours'],['them','Theirs']];
    for(const [owner,label] of moves){
      const option=element('label',null,'next-move-option');
      const radio=element('input');
      radio.type='radio';radio.name='reader-next-move';radio.id='reader-next-move-'+owner;
      radio.value=owner;radio.checked=(turn?.owner||'neutral')===owner;
      radio.onchange=()=>{
        if(!radio.checked)return;
        setTurn(item,owner);
        $(radio.id)?.focus({preventScroll:true});
      };
      option.append(radio,element('span',label));
      choices.append(option);
    }
    turnBar.append(piece,choices);
  }
  const original=element('article');
  const messageBody=readableBody(item);
  const thread=threadFor(item);
  if(item.recent){
    original.append(teamsExchange(item));
  }else if(thread?.messages.length){
    const {messages}=thread;
    const latest=messages.at(-1);
    function renderMessage(message,isLatest=false){
      const entry=element('section',null,'timeline-message'+(message.sent?' timeline-sent':'')+(isLatest?' timeline-latest':''));
      const meta=element('div',null,'timeline-meta');
      const sender=message.sent?(isLatest?'You replied':'You'):(message.sender||'Sender unavailable');
      meta.append(element('strong',sender),element('small',[timeLabel(message.at),message.threadTitle].filter(Boolean).join(' · ')));
      const [body,quoted]=splitMessage(readableBody(message));
      entry.append(meta,element('blockquote',body||message.preview||''));
      if(quoted){
        const fold=element('details',null,'quoted-message');
        fold.append(element('summary','Quoted history'),element('blockquote',quoted));entry.append(fold);
      }
      if(message.truncated)entry.append(element('small','Open Outlook for the complete original.'));
      if(message.url){
        const link=element('a','Open original in Outlook');link.href=message.url;link.target='_blank';link.rel='noopener noreferrer';entry.append(link);
      }
      return entry;
    }
    const latestEntry=renderMessage(latest,true);
    if(messages.length>1){
      const history=element('details',null,'thread-history');
      const previous=$('detail').querySelector('.thread-history');
      history.dataset.thread=item.id;
      history.open=previous?.dataset.thread===item.id && previous.open;
      const label=element('summary');
      const updateLabel=()=>{label.textContent=history.open?'Hide earlier messages':'Show full conversation';};
      updateLabel();
      label.addEventListener('click',()=>{
        if(history.open)return;
        const top=latestEntry.getBoundingClientRect().top;
        requestAnimationFrame(()=>{if(history.open)window.scrollBy(0,latestEntry.getBoundingClientRect().top-top);});
      });
      history.addEventListener('toggle',updateLabel);
      const timeline=element('div',null,'thread-timeline');
      timeline.append(...messages.slice(0,-1).map(message=>renderMessage(message)));
      history.append(label,timeline);original.append(history);
    }
    original.append(latestEntry);
  }else if(item.snapshot){
    original.append(element('h2','Outlook preview'),element('blockquote',messageBody));
    if(item.fullBody){
      const full=element('details');
      full.append(element('summary','Read full message'),element('blockquote',item.fullBody));
      original.append(full);
    }
    if(item.outlookUrl){const link=element('a','Open full message in Outlook');link.href=item.outlookUrl;link.target='_blank';link.rel='noopener noreferrer';original.append(link);}
  }else if(messageBody.split(/\s+/).length>80){
    const disclosure=element('details');
    disclosure.append(element('summary','Read full message'),element('blockquote',messageBody));
    original.append(element('h2','Summary'),element('p',item.brief),disclosure);
  }else original.append(element('h2','Original message'),element('blockquote',messageBody));
  const actions=element('article');
  if(item.action){
    const list=element('ul');
    for(const step of item.steps||[item.action])list.append(element('li',step));
    actions.append(element('h2','Suggested actions'),list);
  }
  const compose=element('details');compose.append(element('summary',state.drafts[item.id]?.body?'Reply draft · In progress':'Reply draft'));
  const direction=lastMessage(item);
  const previousCompose=$('detail').querySelector('[data-reply-draft]');
  compose.dataset.replyDraft=item.id;
  compose.open=previousCompose?.dataset.replyDraft===item.id ? previousCompose.open :
    item.source==='Teams'||(direction?!direction.sent:Boolean(state.drafts[item.id]?.body));
  const saveStatus=element('small');
  saveStatus.setAttribute('role','status');
  const addresses=value=>value.split(/[,;]+/).map(address=>address.trim()).filter(Boolean);
  const replyFields={};
  const baseMessages=originalThread(item)?.messages||[];
  const replyMessage=baseMessages.findLast(message=>!message.sent)||baseMessages.at(-1);
  const editable=item.source==='Outlook'&&Boolean(replyMessage?.editableReplyRecipients);
  const ownAddresses=new Set([microsoftAccount,...baseMessages.filter(message=>message.sent).map(message=>message.senderAddress)]);
  const people=message=>message?[...message.replyTo||[],...message.to||[],...message.cc||[],
    {name:message.sender,address:message.senderAddress}]:[];
  const distinct=entries=>[...new Map(entries.filter(entry=>entry.address&&!ownAddresses.has(entry.address.toLowerCase()))
    .map(entry=>[entry.address.toLowerCase(),entry])).values()];
  const defaultTo=distinct(replyMessage?.sent ? replyMessage.to||[] : replyMessage?.replyTo?.length ?
    replyMessage.replyTo : people(replyMessage).slice(-1));
  const participantList=distinct(baseMessages.flatMap(people));
  if(item.source==='Outlook'){
    const suggestions=distinct([...participantList,...samples.filter(message=>message.source==='Outlook')
      .flatMap(message=>people(originalThread(message)?.messages.at(-1)||message))]);
    for(const name of ['To','CC']){
      const wrap=element('label',name),input=element('input');
      const matches=element('div',null,'reply-recipient-options');
      input.value=state.drafts[item.id]?.[name]??(name==='To'?defaultTo.map(person=>person.address).join(', '):'');
      input.readOnly=!editable;
      input.autocomplete='off';
      input.oninput=()=>{
        store(name,input.value);
        const tokens=addresses(input.value);
        const term=input.value.split(/[,;]/).at(-1).trim().toLowerCase();
        matches.replaceChildren();
        if(!term)return;
        for(const person of suggestions.filter(person=>[person.name,person.address].some(value=>
          value?.toLowerCase().includes(term))).slice(0,6)){
          matches.append(button([person.name,person.address].filter(Boolean).join(' · '),()=>{
            tokens.pop();setRecipients(name,[...tokens,person.address]);
            matches.replaceChildren();input.focus();
          }));
        }
      };
      replyFields[name]={input,matches};
      wrap.append(input);compose.append(wrap,matches);
    }
    if(editable&&participantList.length){
      const quick=element('div',null,'reply-recipient-options');
      const others=distinct([...(replyMessage?.to||[]),...(replyMessage?.cc||[])]);
      quick.append(button('Reply all',()=>{
        const to=distinct([...defaultTo,...(replyMessage?.to||[])]).map(person=>person.address);
        setRecipients('To',to);
        setRecipients('CC',distinct(replyMessage?.cc||[]).map(person=>person.address)
          .filter(address=>!to.some(recipient=>recipient.toLowerCase()===address.toLowerCase())));
      }));
      for(const person of distinct([...others,...participantList]).slice(0,8)){
        const copy=button('CC '+(person.name||person.address),()=>{
          if(addresses(replyFields.To.input.value).some(address=>address.toLowerCase()===person.address.toLowerCase()))return;
          setRecipients('CC',[...addresses(replyFields.CC.input.value),person.address]);
        });
        copy.title=person.address;quick.append(copy);
      }
      compose.append(quick);
    }
  }
  function setRecipients(name,values){
    const {input}=replyFields[name];
    input.value=[...new Map(values.map(address=>[address.toLowerCase(),address])).values()].join(', ');
    store(name,input.value);
  }
  function store(key,value){
    state.drafts[item.id]??={};state.drafts[item.id][key]=value;
    saveStatus.textContent=save()?'Draft saved on this device.':'Draft could not be saved. Copy your text before closing.';
  }
  const label=element('label','Message'),draft=element('textarea');draft.id='conversation-reply';draft.rows=4;draft.value=state.drafts[item.id]?.body||'';draft.oninput=()=>store('body',draft.value);label.append(draft);
  const composeTools=element('div',null,'teams-composer-utilities');
  const replyActions=element('div',null,'teams-composer-actions');
  let shortcuts;
  const replyStatus=element('small');
  replyStatus.setAttribute('role','status');
  const followHint=element('div',null,'follow-hint');followHint.hidden=true;
  const updateFollowHint=()=>{
    followHint.hidden=!/\b(?:i(?:['’]ll| will)|we(?:['’]ll| will))\s+(?:(?:check|look|confirm|review|reach|send|circle|follow|get|touch)\b)/i.test(draft.value);
  };
  const keep=button('Keep on my list',()=>setTurn(item,'you'));
  followHint.append(element('p','Promising to follow up? Keep the next move with you.'),keep);
  draft.addEventListener('input',updateFollowHint);
  updateFollowHint();
  let pendingPolish;
  const updatePolishButton=()=>{
    const canRevert=typeof state.drafts[item.id]?.beforePolish==='string';
    const name=pendingPolish?'Polishing…':canRevert?'Revert':'Polish';
    polishLabel.textContent=canRevert?'Revert':'';
    polishLabel.hidden=!canRevert;
    polish.setAttribute('aria-label',name);
    polish.title=name;
    polish.disabled=Boolean(pendingPolish);
  };
  const cancelPolish=()=>{
    if(!pendingPolish)return;
    pendingPolish.abort();
    pendingPolish=undefined;
    updatePolishButton();
  };
  function setPolishedDraft(value,original){
    draft.value=value;
    state.drafts[item.id]??={};
    if(typeof original==='string')state.drafts[item.id].beforePolish=original;
    else delete state.drafts[item.id].beforePolish;
    store('body',value);
    updateFollowHint();
    updatePolishButton();
  }
  const polish=button('Polish',async()=>{
    const undo=state.drafts[item.id]?.beforePolish;
    if(typeof undo==='string'){
      setPolishedDraft(undo);
      replyStatus.textContent='Original draft restored.';
      draft.focus();
      return;
    }
    const original=draft.value;
    if(!original.trim()){replyStatus.textContent='Write a draft first.';return;}
    const request=window.TXTURPolishDraft;
    if(!request){replyStatus.textContent='Open the local Thread beta to use Draft Polish.';return;}
    const controller=new AbortController();
    pendingPolish=controller;
    updatePolishButton();
    replyStatus.textContent='Polishing your draft…';
    try{
      const revised=await request(original,item.source==='Teams'?'teams':'email',controller.signal);
      if(controller.signal.aborted||!draft.isConnected||draft.value!==original)return;
      if(revised===original){replyStatus.textContent='No changes suggested.';return;}
      setPolishedDraft(revised,original);
      replyStatus.textContent='Polished draft ready. Revert restores your original until you edit.';
    }catch(error){
      if(!controller.signal.aborted&&draft.isConnected)replyStatus.textContent=error.message;
    }finally{
      if(pendingPolish===controller)pendingPolish=undefined;
      if(draft.isConnected)updatePolishButton();
    }
  });
  draft.addEventListener('input',()=>{
    const record=state.drafts[item.id];
    if(typeof record?.beforePolish==='string'){
      delete record.beforePolish;save();
      replyStatus.textContent='';
    }
    if(pendingPolish)replyStatus.textContent='';
    cancelPolish();updatePolishButton();
  });
  const copy=button('Copy',async()=>{
    if(!draft.value.trim()){replyStatus.textContent='Write a draft first.';return;}
    try{await navigator.clipboard.writeText(draft.value);replyStatus.textContent='Draft copied to the clipboard.';}
    catch{draft.focus();draft.select();replyStatus.textContent='Draft selected. Press Command-C to copy.';}
  });
  const polishMark=element('span','✦','polish-mark');
  polishMark.setAttribute('aria-hidden','true');
  const polishLabel=element('span');
  polish.classList.add('polish-control');
  polish.replaceChildren(polishMark,polishLabel);
  updatePolishButton();
  const aiPolish=element('button');
  aiPolish.type='button';
  aiPolish.disabled=true;
  aiPolish.className='polish-control';
  aiPolish.setAttribute('aria-label','AI Polish');
  aiPolish.title='AI Polish is not available yet.';
  aiPolish.append(polishMark.cloneNode(true),element('span','AI'));
  const newLine=button('New line',()=>{
    if(draft.readOnly)return;
    draft.setRangeText('\n',draft.selectionStart,draft.selectionEnd,'end');
    draft.dispatchEvent(new Event('input',{bubbles:true}));
    draft.focus();
  });
  newLine.setAttribute('aria-keyshortcuts','Shift+Enter');
  composeTools.append(polish,aiPolish,copy,newLine);
  const attachments=element('ul',null,'reply-attachments');
  const files=()=>replyAttachments.get(item.id)||[];
  const fileAccess=element('span',null,'reply-file-access');
  let syncAttachmentControls;
  if(item.microsoft){
    const picker=element('input');picker.type='file';picker.multiple=true;picker.hidden=true;
    const attach=button('Attach files',()=>picker.click());
    function drawAttachments(){
      const sending=repliesSending.has(item.id);
      attach.disabled=sending;
      attachments.replaceChildren(...files().map((file,index)=>{
        const row=element('li',file.name);
        const remove=button('Remove',()=>{
          replyAttachments.set(item.id,files().filter((_,position)=>position!==index));
          drawAttachments();
        });
        remove.setAttribute('aria-label','Remove '+file.name);
        remove.disabled=sending;
        row.append(remove);
        return row;
      }));
      attachments.hidden=!files().length;
    }
    function addFiles(incoming){
      if(repliesSending.has(item.id))return;
      const next=files().slice();
      const rejected=[];
      for(const file of incoming){
        if(next.some(previous=>previous.name===file.name&&previous.size===file.size&&previous.lastModified===file.lastModified))continue;
        if(file.size>2*1024*1024||file.name.length>180||next.length===3){rejected.push(file.name);continue;}
        next.push(file);
      }
      replyAttachments.set(item.id,next);
      replyStatus.textContent=rejected.length?'Skipped '+rejected.join(', ')+'. Attach up to three files, 2 MB each.':'';
      drawAttachments();
    }
    picker.onchange=()=>{addFiles(picker.files);picker.value='';};
    draft.addEventListener('dragover',event=>{
      if(event.dataTransfer.types.includes('Files'))event.preventDefault();
    });
    draft.addEventListener('drop',event=>{
      if(!event.dataTransfer.types.includes('Files'))return;
      event.preventDefault();
      addFiles(event.dataTransfer.files);
    });
    composeTools.append(attach,picker);
    syncAttachmentControls=drawAttachments;
    drawAttachments();
    const send=button('Send reply',async()=>{
      const body=draft.value.trim();
      const queued=files().slice();
      if(repliesSending.has(item.id))return;
      if(!body&&!queued.length){replyStatus.textContent='Write a reply or attach a file first.';return;}
      repliesSending.add(item.id);
      syncAttachmentControls();
      cancelPolish();
      send.disabled=true;draft.readOnly=true;
      try{
        const fields={id:item.replyId||item.latestId,chat:item.chat,team:item.team,
          channel:item.channel,message:item.latestId,body};
        if(item.source==='Outlook'&&!editable&&(state.drafts[item.id]?.To||state.drafts[item.id]?.CC)){
          throw Error('Reconnect to the updated Outlook service before sending a reply with edited recipients.');
        }
        if(editable){
          fields.to=addresses(replyFields.To.input.value);fields.cc=addresses(replyFields.CC.input.value);
          if(!fields.to.length)throw Error('Add a To recipient before sending.');
        }
        if(queued.length){
          const mail=window.TXTUROutlookMail;
          const account=await mail.request('status');
          if(item.source==='Teams'&&!account.teamsFiles){
            if(!fileAccess.childElementCount){
              const enable=button('Enable Teams attachments',async()=>{
                enable.disabled=true;
                try{
                  await mail.connect(fileAccess,{teamsFiles:true,address:microsoftAccount});
                  replyStatus.textContent='Teams file access enabled. Click Send reply when ready.';
                }catch(error){
                  replyStatus.textContent=error.message;
                  enable.disabled=false;fileAccess.replaceChildren(enable);
                }
              });
              fileAccess.append(enable);
            }
            throw Error('Connect Microsoft file access to send Teams attachments.');
          }
          if(!account.replyFiles)throw Error('Use Switch Microsoft account in Comms to enable Outlook attachments.');
          fields.files=await Promise.all(queued.map(file=>new Promise((resolve,reject)=>{
            const reader=new FileReader();
            reader.onerror=()=>reject(Error('Could not read '+file.name+'.'));
            reader.onload=()=>resolve({name:file.name,content:String(reader.result).split(',')[1]});
            reader.readAsDataURL(file);
          })));
        }
        const action=item.channel?'channelReply':item.chat?'teamsReply':editable?'outlookReplyWithRecipients':'outlookReply';
        const result=await window.TXTUROutlookMail.request(action,fields);
        delete state.drafts[item.id];
        replyAttachments.delete(item.id);repliesSending.delete(item.id);
        if(result.message){
          item.recent.push(teamTurn(result.message));
          item.latestId=result.message.id;item.sent=true;item.receivedAt=result.message.at;
          item.brief=readableBody(result.message);
        }
        if(item.source==='Teams'){
          item.sent=true;
          item.wasRead=true;
          markRead(item);
          save();render();
          if(selected===item)$('conversation-reply')?.focus({preventScroll:true});
        }else setTurn(item,'them');
        notify('Microsoft accepted your reply.');
        if(!result.message)loadMicrosoftConversation(item);
      }catch(error){
        replyStatus.textContent=error.message;
        repliesSending.delete(item.id);syncAttachmentControls();
        send.disabled=false;draft.readOnly=false;
      }
    });
    send.className='primary-action';
    send.disabled=draft.readOnly=repliesSending.has(item.id);
    replyActions.append(send);
    if(item.source==='Teams'){
      shortcuts=element('small','Enter to send · Shift + Enter for a new line','teams-reply-shortcuts');
      shortcuts.id='teams-reply-shortcuts';
      draft.setAttribute('aria-describedby',shortcuts.id);
      send.setAttribute('aria-keyshortcuts','Enter');
      draft.addEventListener('keydown',event=>{
        if(event.key!=='Enter'||event.shiftKey||event.ctrlKey||event.metaKey||event.altKey||
          event.isComposing||event.keyCode===229)return;
        event.preventDefault();
        if(!event.repeat&&!send.disabled)send.click();
      });
    }
  }
  if(item.outlookUrl){
    const openReply=element('a','Open in Outlook');
    openReply.href=item.outlookUrl;openReply.target='_blank';openReply.rel='noopener noreferrer';
    composeTools.append(openReply);
  }
  const footer=element('div',null,'teams-composer-footer');
  if(turnBar.childElementCount)replyActions.prepend(turnBar);
  footer.append(composeTools,replyActions);
  compose.append(label);
  if(item.microsoft)compose.append(attachments);
  compose.append(footer,fileAccess);
  if(shortcuts)compose.append(shortcuts);
  compose.append(saveStatus,replyStatus,followHint,
    element('small',item.microsoft?'Replies send from your connected Microsoft account.':'This conversation is from an Outlook snapshot.'));
  const title=element('h2',item.title);title.id='conversation-title';
  const trashed=item.source!=='Teams'&&Boolean(state.trash[item.id]);
  const archived=item.source!=='Teams'&&state.archive[item.id];
  if(archived)tools.prepend(button('Restore to dashboard',()=>{delete state.archive[item.id];save();render();}));
  const banner=element('div');banner.className='source-trash';
  banner.append(element('p','In Trash'),button('Restore conversation',()=>{delete state.trash[item.id];save();render();}));
  const detail=$('detail');
  const header=element('header',null,'conversation-heading');
  header.append(element('small',[item.source,item.sender,item.kind,item.time,item.response].filter(Boolean).join(' · ')),title,trashed?banner:tools);
  if(item.source==='Teams'){
    const previous=detail.querySelector('.teams-message-scroll');
    const sameThread=previous?.dataset.conversation===item.id;
    const keepPosition=sameThread&&previous.dataset.message===String(activityId(item))&&
      previous.scrollHeight-previous.clientHeight-previous.scrollTop>32;
    const oldPosition=keepPosition?previous.scrollTop:0;
    const messages=element('div',null,'teams-message-scroll');
    messages.dataset.conversation=item.id;
    messages.dataset.message=String(activityId(item));
    messages.tabIndex=0;
    messages.setAttribute('role','region');
    messages.setAttribute('aria-label','Teams message history');
    messages.append(...(linked.length?[linkControls]:[]),original,...(item.action?[actions]:[]));
    compose.classList.add('teams-composer');
    detail.replaceChildren(header,messages,...(trashed?[]:[compose]));
    conversation.style.setProperty('--reader-top',Math.max(0,conversation.getBoundingClientRect().top+window.scrollY)+'px');
    messages.scrollTop=keepPosition?oldPosition:messages.scrollHeight;
  }else{
    detail.replaceChildren(header,...(linked.length?[linkControls]:[]),original,
      ...(item.action?[actions]:[]),...(trashed?[]:[compose]));
  }
}
let timer;
function notify(title){const n=$('notice');n.hidden=false;n.textContent=title;clearTimeout(timer);
  const start=()=>{clearTimeout(timer);timer=setTimeout(()=>n.hidden=true,5000);};n.onpointerenter=()=>clearTimeout(timer);n.onpointerleave=start;start();}
render();

function readableBody(message){
  return [message.body,message.preview,message.brief].find(value=>typeof value==='string'&&value.trim())||
    'There is no text preview for this message.';
}
function teamTurn(message){
  return [message.sent?'You':message.sender||'Teams',timeLabel(message.at),readableBody(message)];
}
function microsoftCategory(subject,preview){
  const title=String(subject||'').replace(/^(?:(?:re|fw|fwd):\s*)+/i,'').trim();
  const text=[title,preview].filter(Boolean).join(' ').replace(/\s+/g,' ');
  if(/\b(?:RFQ|quote request|pricing request|price quote|revised quote|quote revision)\b/i.test(text)||
    /\b(?:could|can|would) you (?:please )?(?:quote|price)\b/i.test(text))return 'Quotes';
  if(/\b(?:action required|approval (?:needed|required)|please (?:review|approve|confirm|send|sign|update|schedule|call|check|complete|release))\b/i.test(text)||
    /\b(?:need|needs) (?:your approval|you to)\b/i.test(text))return 'Actions';
  if(/\b(?:quote|quotation|estimate|proposal)\b/i.test(title))return 'Quotes';
  const inquiry=/\b(?:looking for|checking (?:on|in (?:on|for))|following up (?:on|for)|waiting (?:on|for)|wondering (?:about|when|if))\b[^.!?]{0,80}\b(?:status|update|delivery date|lead time|arrival date|ship date|ETA|when)\b/i;
  if(/\?|\b(?:follow-up question|quick question|can you tell|do you know|lead time inquiry|let (?:me|us) know)\b/i.test(text)||inquiry.test(text))return 'Questions';
  return 'Memos';
}
function classificationText(message){
  const [body]=splitMessage(readableBody(message));
  return body.split(/\n(?:--\s*$|\s*(?:sent from my (?:iphone|ipad|android)|get outlook for|(?:kind |best |warm )?regards[,!]*|best[,!]*)\s*$)/im,1)[0].trim();
}
function categorizeRecent(item,messages){
  if(item.operationalAlert==='voicemail')return 'Actions';
  const inboxMessage=item.inboxId&&messages.find(message=>message.id===item.inboxId);
  const latest=inboxMessage||(item.source==='Outlook'&&messages.findLast(message=>!message.sent))||messages.at(-1);
  if(!latest)return item.group;
  const body=classificationText(latest);
  const acknowledgement=/^(?:yes[, ]*(?:please)?|no[, ]*(?:thanks)?|sounds good|thank you|thanks|got it)[.! ]*$/i;
  const shortReply=acknowledgement.test(body)||(body.split(/\s+/).length<=10&&
    !/\?|\b(?:please|quote|status|approve|confirm|need|request)\b/i.test(body));
  const index=messages.indexOf(latest);
  const previous=shortReply&&index>0?messages[index-1]:null;
  const recent=previous?[body,classificationText(previous)].join(' '):body;
  const category=microsoftCategory(latest.title||item.title,recent);
  return category==='Memos'&&item.previewCategory?item.previewCategory:category;
}
const classificationStorageKey='txtur-comms-categories-v1';
const liveClassificationCache=new Map();
const teamMentionCache=new Map();
try{
  for(const [key,group] of JSON.parse(localStorage.getItem(classificationStorageKey)||'[]')){
    if(typeof key==='string'&&buckets.includes(group))liveClassificationCache.set(key,group);
  }
}catch{}
const categoryKey=item=>item.id+'|'+(item.inboxId||item.latestId);
const needsTeamMentionCheck=item=>item.chat&&!item.direct&&!isRead(item)&&!teamMentionCache.has(categoryKey(item));
function rememberTeamMentions(item,messages){
  const key=categoryKey(item);
  teamMentionCache.set(key,Math.max(0,...messages.filter(message=>message.mentioned&&!message.sent).map(message=>messageTime(message.at))));
  if(teamMentionCache.size>500)teamMentionCache.delete(teamMentionCache.keys().next().value);
}
function saveLiveCategories(){
  try{
    localStorage.setItem(classificationStorageKey,JSON.stringify([...liveClassificationCache].slice(-500)));
  }catch{}
}
let classificationRun=0;
async function classifyLiveItems(items){
  const run=++classificationRun;
  let cursor=0, failed=0;
  const mail=window.TXTUROutlookMail;
  const worker=async()=>{
    while(run===classificationRun&&cursor<items.length){
      const item=items[cursor++];
      const key=categoryKey(item);
      try{
        let category=liveClassificationCache.get(key);
        if(!category||needsTeamMentionCheck(item)){
          const {messages}=item.chat?await mail.request('teamsMessages',{chat:item.chat}):
            await mail.request('outlookConversation',{id:item.replyId});
          if(run!==classificationRun)return;
          if(item.chat)rememberTeamMentions(item,messages);
          if(!category){
            category=categorizeRecent(item,messages);
            liveClassificationCache.set(key,category);
          }
        }
        if(run!==classificationRun)return;
        item.group=category;
      }catch{failed++;}
    }
  };
  await Promise.all(Array.from({length:4},worker));
  if(run!==classificationRun)return;
  saveLiveCategories();
  sortingLiveMessages=false;
  const input=document.activeElement;
  if(input instanceof HTMLTextAreaElement&&input.closest('#conversation')){
    input.addEventListener('blur',()=>{setTimeout(()=>{if(run===classificationRun)render();},0);},{once:true});
  }else render();
  const status=$('microsoft-status');
  if(status.dataset.classifying===String(run)){
    status.textContent=failed?'Outlook and Teams are connected. Some items are sorted using previews.':'Outlook and Teams are connected.';
    delete status.dataset.classifying;
  }
}
function liveOutlookItem(message){
  const category=message.operationalAlert==='voicemail'?'Actions':microsoftCategory(message.title,message.preview||message.body);
  return {id:'live-outlook:'+message.conversation,source:'Outlook', microsoft:true,
    latestId:message.id,inboxId:message.id,replyId:message.id,title:message.title||'Untitled email', sender:message.sender,senderAddress:message.senderAddress,operationalAlert:message.operationalAlert,drafting:message.drafting,
    kind:message.direct?'Direct email':'Copied email',fyi:!message.direct,
    group:category,previewCategory:category,
    brief:message.preview||'',body:readableBody(message),outlookUrl:message.url,wasRead:message.read,sent:message.sent,
    time:message.at?timeLabel(message.at):'',receivedAt:message.at,liveThread:{messages:[message]}};
}
function liveTeamsItem(message, fields={}){
  const chat=Boolean(message.chat);
  return {id:(chat?'live-chat:'+message.chat:'live-channel:'+fields.channel+':'+message.id),
    source:'Teams', microsoft:true, latestId:message.id,title:message.title||fields.title||'Teams conversation',
    chat:message.chat, sender:message.sender,kind:chat?'Group or direct chat':'Channel post',
    group:microsoftCategory(message.title||fields.title,message.body), brief:message.body||'',body:readableBody(message),wasRead:message.read,
    sent:message.sent,direct:message.direct,readAt:message.readAt,mentionAt:message.mentioned?message.at:null,
    time:message.at?timeLabel(message.at):'', recent:[teamTurn(message)],
    receivedAt:message.at,rootTurn:chat?null:teamTurn(message),...fields};
}
async function clearedChannelItem(entry){
  const fields={team:entry.team,channel:entry.channel,title:entry.title};
  const {messages}=await window.TXTUROutlookMail.request('channelMessages',fields);
  const root=messages.find(message=>message.id===entry.latestId);
  return root?liveTeamsItem(root,fields):
    liveTeamsItem({id:entry.latestId,read:true},{...fields,rootTurn:null,recent:[]});
}
function updateChannelActivity(item,messages){
  item.recent=[...(item.rootTurn?[item.rootTurn]:[]),...messages.map(teamTurn)];
  const latest=messages.at(-1);
  if(latest&&(!item.receivedAt||Date.parse(latest.at)>=Date.parse(item.receivedAt))){
    item.activityId=latest.id;item.sent=latest.sent;item.receivedAt=latest.at;
    item.sender=latest.sender;
    item.brief=readableBody(latest);
  }
  const mention=messages.findLast(message=>message.mentioned&&!message.sent);
  if(mention)item.mentionAt=mention.at;
}
async function loadMicrosoftConversation(item){
  try{
    const mail=window.TXTUROutlookMail;
    if(item.source==='Outlook'){
      const {messages}=await mail.request('outlookConversation',{id:item.replyId});
      if(messages.length){
        item.liveThread={messages};
        item.replyId=messages.findLast(message=>!message.sent)?.id||item.replyId;
        item.latestId=messages.at(-1).id;
        item.group=categorizeRecent(item,messages);
      }
    }else{
      const {messages}=item.chat?await mail.request('teamsMessages',{chat:item.chat}):
        await mail.request('channelMessages',{team:item.team,channel:item.channel,message:item.latestId});
      if(item.chat&&messages.length){
        item.earlier=messages.slice(0,-5).map(teamTurn);item.recent=messages.slice(-5).map(teamTurn);
        item.latestId=messages.at(-1).id;item.sent=messages.at(-1).sent;item.receivedAt=messages.at(-1).at;
        item.sender=messages.at(-1).sender;
        item.brief=readableBody(messages.at(-1));
        rememberTeamMentions(item,messages);
        item.group=categorizeRecent(item,messages);
      }else if(item.channel)updateChannelActivity(item,messages);
      if(selected===item){markRead(item);save();}
    }
    if(selected===item)render();
  }catch(error){notify(error.message);}
}
let microsoftRefreshGeneration=0;
let lastMicrosoftFeed={};
function canAutoRefreshMicrosoft(){
  return !document.hidden&&!document.querySelector('main').hidden&&!selected&&
    !document.querySelector('dialog[open]');
}
async function refreshMicrosoft({automatic=false}={}){
  const generation=++microsoftRefreshGeneration;
  const mail=window.TXTUROutlookMail;
  const status=$('microsoft-status');
  let changed=false;
  const valid=()=>generation===microsoftRefreshGeneration&&(!automatic||canAutoRefreshMicrosoft());
  async function loadFeed(action){
    const {items,draftingSyncWarning}=await mail.request(action);
    if(draftingSyncWarning)status.textContent=draftingSyncWarning;
    if(!valid())return;
    if(action==='teamsChats')$('microsoft-last-check').textContent=
      'Teams checked at '+new Date().toLocaleTimeString([], {hour:'numeric',minute:'2-digit',second:'2-digit'});
    const feed=JSON.stringify(items);
    if(automatic&&lastMicrosoftFeed[action]===feed)return;
    if(action==='teamsChats'){
      const chats=items.map(message=>liveTeamsItem(message));
      await Promise.allSettled(chats.map(async item=>{
        const entry=clearedTeam(item);
        if(!entry||!newerTeamMessage(entry,item.receivedAt))return;
        const incoming=!item.sent||(await mail.request('teamsMessages',{chat:item.chat})).messages
          .some(message=>!message.sent&&newerTeamMessage(entry,message.at));
        if(incoming&&valid()&&clearedTeam(item)===entry){
          item.wasRead=false;returnTeam(item);
        }
      }));
      if(!valid())return;
      const channels=(microsoftTeams||[]).filter(item=>item.channel);
      microsoftTeams=[...chats,...channels];
    }else{
      const conversations=new Map();
      for(const message of items){
        const key=message.conversation||message.id;
        if(!conversations.has(key))conversations.set(key,liveOutlookItem({...message,conversation:key}));
      }
      microsoftOutlook=[...conversations.values()];
      if(items.some(item=>item.drafting))window.dispatchEvent(new Event('txtur-drafting-updated'));
    }
    lastMicrosoftFeed[action]=feed;
    changed=true;
    samples=workspaceMessages();
    for(const item of samples){
      const category=liveClassificationCache.get(categoryKey(item));
      if(category)item.group=category;
    }
    if(selected?.microsoft)selected=samples.find(item=>item.id===selected.id)||selected;
    render();
  }
  async function refreshClearedChannels(){
    const entries=Object.values(state.teamsCleared).filter(entry=>entry.account===microsoftAccount&&entry.channel);
    for(const entry of entries){
      if(!valid())return;
      try{
        const route={team:entry.team,channel:entry.channel,message:entry.latestId};
        const {messages}=await mail.request('channelMessages',route);
        if(!messages.some(message=>!message.sent&&newerTeamMessage(entry,message.at)))continue;
        let item=microsoftTeams?.find(candidate=>candidate.id===entry.id);
        if(!item)item=await clearedChannelItem(entry);
        if(!valid()||state.teamsCleared[entry.id]!==entry)continue;
        updateChannelActivity(item,messages);
        microsoftTeams=[...(microsoftTeams||[]).filter(candidate=>candidate.id!==item.id),item];
        returnTeam(item);
        changed=true;samples=workspaceMessages();render();
      }catch(error){
        // Keep the thread cleared if this check fails and try again on the next refresh.
      }
    }
  }
  const settled=await Promise.allSettled([loadFeed('outlookInbox'),loadFeed('teamsChats'),refreshClearedChannels()]);
  if(!valid())return;
  const failures=settled.flatMap((entry,index)=>entry.status==='rejected'?
    [(index===0?'Outlook: ':'Teams: ')+entry.reason.message]:[]);
  if(settled[1].status==='rejected')$('microsoft-last-check').textContent='';
  if(!changed){
    if(failures.length)status.textContent=failures.join(' ');
    else if(!sortingLiveMessages)status.textContent='Outlook and Teams are connected.';
    return;
  }
  const candidates=samples.filter(item=>item.microsoft&&!item.channel&&(item.source==='Teams'||!isFyi(item))&&!isHiddenFromComms(item));
  const pending=candidates.filter(item=>{
    const category=liveClassificationCache.get(categoryKey(item));
    if(!category||needsTeamMentionCheck(item))return true;
    item.group=category;
    return false;
  });
  sortingLiveMessages=pending.length>0;
  render();
  status.textContent=failures.length?failures.join(' '):sortingLiveMessages?
    'Outlook and Teams are connected. Sorting new messages…':'Outlook and Teams are connected.';
  if(sortingLiveMessages){
    if(!failures.length)status.dataset.classifying=String(classificationRun+1);
    else delete status.dataset.classifying;
    void classifyLiveItems(pending);
  }else{
    classificationRun++;
    delete status.dataset.classifying;
  }
}
function openTeamsChannels(){
  const mail=window.TXTUROutlookMail;
  const dialog=element('dialog',null,'project-email-dialog');
  dialog.setAttribute('aria-label','Teams channels');
  const team=element('select');team.setAttribute('aria-label','Team');
  const channel=element('select');channel.setAttribute('aria-label','Channel');
  const status=element('p');status.setAttribute('role','status');
  const options=(select,items,placeholder)=>select.replaceChildren(new Option(placeholder,''),...items.map(item=>new Option(item.title,item.id)));
  options(team,[],'Choose team');options(channel,[],'Choose channel');channel.disabled=true;
  team.onchange=async()=>{
    channel.disabled=true;options(channel,[],'Choose channel');
    const chosen=team.value;
    if(!chosen)return;
    try{
      const {items}=await mail.request('teamsChannels',{team:chosen});
      if(team.value!==chosen)return;
      options(channel,items,'Choose channel');channel.disabled=false;
    }catch(error){status.textContent=error.message;}
  };
  const view=button('Open channel',async()=>{
    if(!team.value||!channel.value){status.textContent='Choose a team and channel.';return;}
    view.disabled=true;
    const fields={team:team.value,channel:channel.value,title:channel.selectedOptions[0].textContent};
    try{
      const {messages}=await mail.request('channelMessages',fields);
      if(!messages.length){status.textContent='This channel has no recent messages.';view.disabled=false;return;}
      const items=messages.slice().reverse().map(message=>liveTeamsItem(message,fields));
      microsoftTeams=[...(microsoftTeams||[]).filter(item=>item.channel!==fields.channel),...items];
      samples=workspaceMessages();dialog.close();
      const first=items.find(item=>!clearedTeam(item));
      if(first)open(first);else render();
    }catch(error){status.textContent=error.message;view.disabled=false;}
  });
  dialog.append(element('h2','Teams channels'),team,channel,view,button('Close',()=>dialog.close()),status);
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  document.body.append(dialog);dialog.showModal();
  mail.request('teamsList').then(({items})=>options(team,items,'Choose team')).catch(error=>{status.textContent=error.message;});
}
document.addEventListener('DOMContentLoaded',()=>{
  const mail=window.TXTUROutlookMail;
  const connect=$('connect-microsoft'), refresh=$('refresh-microsoft'), channels=$('open-teams-channels'), status=$('microsoft-status');
  if(!mail){connect.disabled=true;status.textContent='Open the local Thread beta to connect Microsoft.';return;}
  const interval=20000;
  let connected=false,inFlight=false,lastChecked=0;
  async function check(automatic=false){
    if(!connected||inFlight||(automatic&&(!canAutoRefreshMicrosoft()||Date.now()-lastChecked<interval)))return;
    inFlight=true;lastChecked=Date.now();
    refresh.disabled=true;
    try{
      await refreshMicrosoft({automatic});
      if(!automatic)window.TXTUROutreachDrafts?.refresh();
    }
    finally{inFlight=false;refresh.disabled=false;}
  }
  async function load(account){
    if(!account.address){status.textContent=account.error||'Connect Microsoft to start live updates.';return;}
    const address=account.address.toLowerCase();
    if(microsoftAccount&&microsoftAccount!==address){
      replyAttachments.clear();
      teamMentionCache.clear();
    }
    microsoftAccount=address;
    connected=true;
    refresh.hidden=channels.hidden=false;
    connect.textContent='Switch Microsoft account';
    status.textContent='Loading '+account.address+'…';
    await check();
  }
  connect.onclick=async()=>{
    connect.disabled=true;refresh.hidden=channels.hidden=true;
    connected=false;microsoftRefreshGeneration++;lastMicrosoftFeed={};$('microsoft-last-check').textContent='';
    if(linkDialog.open)linkDialog.close();
    if(categoryDialog.open)categoryDialog.close();
    status.textContent='Preparing Microsoft sign-in…';
    try{
      const account=await mail.connect(status);
      classificationRun++;sortingLiveMessages=false;microsoftOutlook=microsoftTeams=null;samples=workspaceMessages();closeReader();
      await load(account);
    }catch(error){status.textContent=error.message;}
    finally{connect.disabled=false;}
  };
  refresh.onclick=()=>check();
  setInterval(()=>check(true),5000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)check(true);});
  window.addEventListener('focus',()=>check(true));
  channels.onclick=openTeamsChannels;
  mail.request('status').then(load).catch(error=>{status.textContent=error.message;});
});
