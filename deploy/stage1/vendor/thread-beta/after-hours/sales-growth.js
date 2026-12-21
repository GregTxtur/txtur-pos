(() => {
  const key='txtur-thread-customer-growth-v1';
  const labels={cue:'Buying cue',timing:'Delivery check-in',referral:'Introduction invitation'};
  const salesRoster={
    Roanoke:[{name:'Nick'},{name:'Paola',aliases:['Paula']},{name:'Jordyn'}],
    Richmond:[{name:'Cameron'},{name:'Amanda Angela'},{name:'Suliyat',aliases:['Suli']}],
  };
  const sellerKey=value=>String(value||'').trim().replace(/\s+/g,' ').toLowerCase();
  const activeSellers=new Map(Object.values(salesRoster).flat().flatMap(rep=>
    [rep.name,...(rep.aliases||[])].map(alias=>[sellerKey(alias),rep.name])));
  const sampleCases=[
    {id:'demo:dining',name:'Jordan Lane',order:'Sofa',showroom:'Richmond',originalSeller:'Morgan Reed',
      owner:'Morgan Reed',ownership:'assigned',eligibility:'eligible',reviewed:true,issue:'clear',
      cue:'Customer plans to furnish the dining room after moving.',cueSource:'Showroom note',
      relativeDelivery:-400,relativeExchange:-75},
    {id:'demo:chair',name:'Casey Wood',order:'Dining chairs',showroom:'Richmond',originalSeller:'Morgan Reed',
      owner:'Morgan Reed',ownership:'assigned',eligibility:'eligible',reviewed:true,issue:'open',
      cue:'Check in about the lounge after the chairs arrive.',cueSource:'Customer email',
      relativeDelivery:-220,relativeExchange:-8},
    {id:'demo:handoff',name:'Drew Park',order:'Ottoman',showroom:'Richmond',originalSeller:'Previous seller',
      ownership:'departed',eligibility:'eligible',reviewed:true,issue:'clear',relativeDelivery:-210},
    {id:'demo:timing',name:'Avery Lake',order:'Sectional',showroom:'Richmond',originalSeller:'Morgan Reed',
      owner:'Morgan Reed',ownership:'assigned',eligibility:'eligible',reviewed:true,issue:'clear',
      relativeDelivery:-215,relativeExchange:-125},
    {id:'demo:recent',name:'Blair Stone',order:'Sofa',showroom:'Richmond',originalSeller:'Morgan Reed',
      owner:'Morgan Reed',ownership:'assigned',eligibility:'eligible',reviewed:true,issue:'clear',
      relativeDelivery:-45},
  ];
  const validDate=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value));
  function offset(today,days){
    return new Date(Date.parse(today)+days*86400000).toISOString().slice(0,10);
  }
  function months(today,amount){
    const origin=new Date(today), target=new Date(today);
    target.setUTCDate(1);target.setUTCMonth(target.getUTCMonth()+amount);
    const end=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
    target.setUTCDate(Math.min(origin.getUTCDate(),end));
    return target.toISOString().slice(0,10);
  }
  function reconnectDate(row,today,interval=6){
    const delivery=row.deliveryOrder===row.orderId?row.deliveredAt:undefined;
    return validDate(delivery)&&delivery<=today?months(delivery,interval):'';
  }
  function evaluate(row,today,interval=6){
    const holds=[];
    if(row.eligibility==='optout')holds.push('Customer opted out');
    else if(row.eligibility!=='eligible')holds.push('Confirm outreach eligibility');
    if(!row.sample&&!row.email)holds.push('No verified customer email');
    if(row.activeQuote)holds.push('Active quote or sales opportunity');
    if(row.activeConversation)holds.push('Active conversation');
    if(row.issue==='open'||row.hardOrderHold||row.orderHold&&row.deliveryOrder!==row.orderId)holds.push('Unresolved order issue');
    else if(row.issue!=='clear')holds.push('Review order and service history');
    if(!salesRoster[row.showroom])holds.push('Verify showroom ownership');
    if(row.ownership!=='assigned'||!row.owner)holds.push('Manager needs to assign a relationship owner');
    if(!row.reviewed)holds.push('Review purchase and correspondence history');
    const due=reconnectDate(row,today,interval);
    if(row.outcome?.qualifiedAt||row.outcome?.sentAt)return {state:'completed',holds:[],kind:row.outcome.kind};
    if(row.dismissed)return {state:'dismissed',holds:[]};
    if(validDate(row.snoozedUntil)&&row.snoozedUntil>today)return {state:'scheduled',due:row.snoozedUntil,holds};
    if(holds.length)return {state:'review',due,holds};
    if(!due)return {state:'review',holds:['Verify delivery or pickup for the timing check-in']};
    return {state:today<due?'scheduled':'ready',kind:'timing',due,holds:[]};
  }
  function reconnectDue(row,today,interval=6){
    const due=reconnectDate(row,today,interval);
    return Boolean(due&&due<=today);
  }
  function canAssignForReview(row,today,interval=6){
    return reconnectDue(row,today,interval)&&row.eligibility!=='optout'&&row.email&&
      !row.activeQuote&&!row.activeConversation&&!row.hardOrderHold&&row.issue!=='open'&&
      !row.dismissed&&!row.outcome?.sentAt&&!row.outcome?.qualifiedAt;
  }
  function rowsForRep(rows,rep,today,interval=6){
    if(!rep)return [];
    return rows.filter(row=>activeSellers.get(sellerKey(row.owner))===rep&&
      (reconnectDue(row,today,interval)||row.outcome?.sentAt||row.outcome?.qualifiedAt));
  }
  function assignOwners(rows,today,savedAssignments={},interval=6){
    const assignments={};
    const loads=new Map();
    const waiting=[];
    const finalRows=[...rows];
    function assign(index,owner,source){
      finalRows[index]={...rows[index],owner,ownership:'assigned',assignmentSource:source};
    }
    rows.forEach((row,index)=>{
      if(row.ownership==='assigned'&&row.owner)return;
      const market=salesRoster[row.showroom];
      const seller=sellerKey(row.originalSeller);
      if(!market)return;
      const active=activeSellers.get(seller);
      if(active){assign(index,active,'Original salesperson');return;}
      if(seller&&!/^[\p{L}][\p{L}\s.'’-]*$/u.test(seller))return;
      const saved=savedAssignments[row.id];
      const owner=saved?.showroom===row.showroom&&saved.seller===seller&&
        market.find(rep=>rep.name===saved.owner)?.name;
      if(owner){
        assignments[row.id]=saved;
        loads.set(owner,(loads.get(owner)||0)+1);
        assign(index,owner,'Showroom reassignment');
      }else if(canAssignForReview(row,today,interval)){
        waiting.push(index);
      }
    });
    waiting.sort((left,right)=>String(rows[left].id).localeCompare(String(rows[right].id)));
    for(const index of waiting){
      const row=rows[index];
      const owner=[...salesRoster[row.showroom]].sort((a,b)=>(loads.get(a.name)||0)-(loads.get(b.name)||0))[0].name;
      loads.set(owner,(loads.get(owner)||0)+1);
      assignments[row.id]={owner,showroom:row.showroom,seller:sellerKey(row.originalSeller)};
      assign(index,owner,'Showroom reassignment');
    }
    return {rows:finalRows,assignments};
  }
  function classifyProduct(line){
    return /\b(sofa|couch|sectional|loveseat)\b/i.test(line)?'Sofa & sectional':
      /\b(dining|banquet)\w*/i.test(line)?'Dining':
      /\b(chair|stool|bench)\b/i.test(line)?'Seating':'Other items';
  }
  function patterns(orders){
    const totals=new Map();
    for(const order of orders){
      if(order.displayFinancialStatus!=='PAID'||order.cancelledAt)continue;
      const location=order.retailLocation?.name||'Showroom unavailable';
      const titles=(order.lineItems?.nodes||[]).map(line=>line.name).filter(Boolean);
      if(!titles.length)continue;
      for(const family of new Set(titles.map(classifyProduct))){
        const id=location+'|'+family;
        const stat=totals.get(id)||{location,family,count:0};
        stat.count++;totals.set(id,stat);
      }
    }
    return [...totals.values()].sort((a,b)=>b.count-a.count);
  }
  function create(context){
    const {element:el,button,today,refresh,loadBuyers,orders,qualify}=context;
    let db={cases:{},campaigns:[]};
    try{const saved=JSON.parse(localStorage.getItem(key));if(saved?.cases&&Array.isArray(saved.campaigns))db=saved;}catch{}
    const hosted=Boolean(window.threadHosted);
    const initialMode=hosted||context.hasOrderImport?'actual':'pilot';
    let mode=initialMode,section='reconnect',list=initialMode==='actual'?'open':'ready',query='',limit=18,feedback='';
    const visible=new Set();
    let interval=6, policyAccount='', policyReady=false, policyPending=false, canEditPolicy=false, policyError='';
    function loadPolicy(){
      const mail=window.TXTUROutlookMail;
      const address=mail?.accountAddress?.trim().toLowerCase()||'';
      if(address!==policyAccount){
        policyAccount=address;policyReady=false;policyPending=false;canEditPolicy=false;policyError='';interval=6;
      }
      if(!address||policyReady||policyPending||policyError)return;
      policyPending=true;
      mail.campaignRequest('reconnectSettings').then(result=>{
        if(address!==policyAccount)return;
        interval=result.months;canEditPolicy=result.canEdit;policyReady=true;policyPending=false;refresh();
      }).catch(error=>{
        if(address!==policyAccount)return;
        policyError=error.message;policyPending=false;refresh();
      });
    }
    function reconnectControls(result){
      const panel=el('details',null,'growth-card');
      panel.append(el('summary','Reconnect settings'));
      if(!canEditPolicy)return;
      const [label,field]=input('Months after confirmed delivery','number',String(interval));
      field.min='1';field.max='24';field.step='1';field.required=true;
      const form=el('form',null,'growth-fields');
      const save=el('button','Save timing');save.type='submit';
      form.append(label,save);panel.append(form);
      panel.append(el('p','Changes apply to open follow-ups across both showrooms. Recorded and dismissed follow-ups stay closed.','growth-muted'));
      form.onsubmit=async event=>{
        event.preventDefault();if(!form.reportValidity())return;
        save.disabled=true;
        try{
          const response=await window.TXTUROutlookMail.campaignRequest('saveReconnectSettings',{reconnect_months:Number(field.value)});
          interval=response.months;feedback='Reconnect timing saved for both showrooms.';refresh();
        }catch(error){feedback=error.message;refresh();}finally{save.disabled=false;}
      };
      result.append(panel);
    }
    window.addEventListener('txtur-microsoft-account',()=>{policyReady=false;policyError='';loadPolicy();});

    function persist(next){
      try{localStorage.setItem(key,JSON.stringify(next));db=next;return true;}
      catch{feedback='Thread could not save this change on this device.';return false;}
    }
    function patch(id,value,repaint=true){
      const next={...db,cases:{...db.cases,[id]:{...db.cases[id],...value}}};
      const ok=persist(next);
      if(repaint)refresh();
      return ok;
    }
    const dateLabel=value=>validDate(value)?new Intl.DateTimeFormat('en-US',{
      month:'short',day:'numeric',year:'numeric',timeZone:'UTC',
    }).format(new Date(value)):value||'Unavailable';
    function sampleRows(){
      return sampleCases.map(s=>({...s,sample:true,orderId:s.id+'-order',
        deliveryOrder:s.id+'-order',
        deliveredAt:s.relativeDelivery!=null?offset(today,s.relativeDelivery):'',
        lastExchange:s.relativeExchange!=null?{at:offset(today,s.relativeExchange),title:'Showroom follow-up'}:null
      }));
    }
    function rows(){
      const cases=(mode==='pilot'?sampleRows():loadBuyers()).map(row=>{
        const merged={...row,...db.cases[row.id]};
        merged.activeConversation=merged.conversation==='open'||Boolean(row.recentExchange&&
          (!merged.exchangeReviewedAt||Date.parse(merged.exchangeReviewedAt)<Date.parse(row.lastExchange?.at)));
        return merged;
      });
      if(mode==='pilot')return cases;
      const result=assignOwners(cases,today,db.assignments,interval);
      if(JSON.stringify(result.assignments)!==JSON.stringify(db.assignments||{}))
        persist({...db,assignments:result.assignments});
      return result.rows;
    }
    function input(label,type,value=''){
      const wrap=el('label',label), field=el('input');
      field.type=type;field.value=value||'';wrap.append(field);return [wrap,field];
    }
    function select(label,options,value){
      const wrap=el('label',label), field=el('select');
      for(const [id,title] of options){
        const option=el('option',title);option.value=id;field.append(option);
      }
      field.value=value||'';wrap.append(field);return [wrap,field];
    }
    function action(label,run,style){
      const control=button(label,run);
      if(style)control.className=style;
      return control;
    }
    function outcome(row,changes){
      return patch(row.id,{outcome:{...db.cases[row.id]?.outcome,...changes}});
    }
    function editor(row){
      const detail=el('details',null,'growth-editor');
      detail.open=visible.has(row.id);
      detail.ontoggle=()=>{if(detail.open)visible.add(row.id);else visible.delete(row.id);};
      detail.append(el('summary','Review evidence and ownership'));
      const form=el('form',null,'growth-fields');
      const pairs=[
        ['showroom',select('Verified owning showroom',[['','Unknown'],['Richmond','Richmond'],['Roanoke','Roanoke']],row.showroom)],
        ['owner',input('Assigned relationship owner','text',row.owner)],
        ['ownership',select('Relationship assignment',[['','Unassigned'],['assigned','Assigned'],['departed','Seller left · manager review']],row.ownership)],
        ['originalSeller',input('Original seller','text',row.originalSeller)],
        ['eligibility',select('Outreach eligibility',[['','Unverified'],['eligible','Confirmed eligible'],['optout','Opted out']],row.eligibility)],
        ['issue',select('Order and service issues',[['','Unreviewed'],['clear','Confirmed clear'],['open','Open issue']],row.issue)],
        ['conversation',select('Personal correspondence',[['','Unreviewed'],['clear','No active conversation'],['open','Active conversation']],row.conversation)],
        ['deliveredAt',input('Verified delivery or pickup date for this purchase','date',row.deliveryOrder===row.orderId?row.deliveredAt:'')],
      ];
      const checks=[
        ['reviewed','I reviewed this purchase and correspondence'],
      ].map(([name,label])=>{
        const [wrap,control]=input(label,'checkbox');
        control.checked=Boolean(row[name]);wrap.className='growth-check';return [name,[wrap,control]];
      });
      const submit=el('button','Save review');submit.type='submit';submit.className='primary-action';
      const notice=el('p');notice.setAttribute('role','status');
      form.append(...pairs.map(([, [wrap]])=>wrap),...checks.map(([, [wrap]])=>wrap),submit,notice);
      form.onsubmit=event=>{
        event.preventDefault();
        const values=Object.fromEntries(pairs.map(([name,[,field]])=>[name,field.value.trim()]));
        for(const [name,[,field]] of checks)values[name]=field.checked;
        if(values.deliveredAt>today){notice.textContent='Delivery or pickup must have already taken place.';return;}
        if(values.ownership==='assigned'&&!values.owner){notice.textContent='Enter the assigned rep’s name.';return;}
        if(row.assignmentSource&&values.owner===row.owner&&values.ownership===row.ownership){
          values.owner='';
          values.ownership='';
        }
        values.deliveryOrder=values.deliveredAt?row.orderId:null;
        values.exchangeReviewedAt=values.conversation==='clear'?new Date().toISOString():null;
        feedback='Customer review saved.';
        list='open';patch(row.id,values);
      };
      detail.append(form);return detail;
    }
    function draft(row,decision){
      const saved=db.cases[row.id]?.draft;
      const operation=saved?.operation||crypto.randomUUID();
      const kind=saved?.kind||decision.kind;
      const dlg=el('dialog',null,'project-email-dialog growth-dialog');
      const heading=el('h3','Reconnect draft');heading.id='growth-draft-title';dlg.setAttribute('aria-labelledby',heading.id);
      const [subjectWrap,subject]=input('Subject','text',saved?.subject||
        (kind==='referral'?'An invitation to the TXTUR showroom':'Checking in from TXTUR'));
      const body=el('textarea');body.rows=7;body.maxLength=4000;
      body.value=saved?.body||(kind==='referral'?
        'Hi '+row.name.split(' ')[0]+',\n\nIf a friend is furnishing their home, feel free to forward this invitation to visit our showroom. They can reach out when they’re ready.\n\nhttps://www.txtur.com/showrooms/':
        'Hi '+row.name.split(' ')[0]+',\n\nI wanted to check in after your TXTUR purchase.\n\n');
      const bodyWrap=el('label','Message');bodyWrap.append(body);
      const note=el('p',row.sample?'Fictional customer. Draft preview only.':'You review and send this from Outlook.','growth-muted');
      const status=el('p');status.setAttribute('role','status');
      const actions=el('div',null,'workspace-actions');
      const saveLocal=()=>{
        if(!subject.value.trim()||!body.value.trim()){status.textContent='Enter a subject and message.';return false;}
        return patch(row.id,{draft:{...db.cases[row.id]?.draft,operation,kind,subject:subject.value.trim(),body:body.value.trim()}},false);
      };
      const save=action('Save draft',()=>{if(saveLocal())status.textContent='Draft saved in Thread.';});
      const link=el('a','Open in Outlook');link.target='_blank';link.rel='noopener noreferrer';link.hidden=true;
      const showLink=value=>{
        try{
          const url=new URL(value);
          if(url.protocol==='https:'&&['outlook.office.com','outlook.office365.com','outlook.live.com'].includes(url.hostname)){
            link.href=url.href;link.hidden=false;
          }
        }catch{}
      };
      showLink(saved?.url);
      actions.append(save);
      if(!row.sample){
        const prepare=action('Prepare Outlook draft',async()=>{
          if(!saveLocal())return;
          prepare.disabled=true;
          try{
            const mail=window.TXTUROutlookMail;
            if(!mail||!(await mail.request('status')).growthDrafts)
              throw Error('Use Switch Microsoft account in Comms to connect the updated Outlook service.');
            const current=db.cases[row.id].draft;
            const result=await mail.request('growthDraft',{...current,recipient:row.email});
            if(result.sent){
              patch(row.id,{outcome:{...db.cases[row.id].outcome,kind,sentAt:result.sentAt}},false);
              status.textContent='Outlook confirmed this message was sent.';
            }else{
              patch(row.id,{draft:{...current,url:result.url}},false);showLink(result.url);
              status.textContent='Outlook draft ready. Open it to review and send.';
            }
          }catch(error){status.textContent=error.message;}
          finally{prepare.disabled=false;}
        });
        if(!saved?.url)actions.append(prepare);
        actions.append(link);
      }
      actions.append(action('Close',()=>dlg.close()));
      dlg.append(heading,el('p',[row.name,row.email].filter(Boolean).join(' · ')),subjectWrap,bodyWrap,note,status,actions);
      dlg.addEventListener('close',()=>{dlg.remove();refresh();},{once:true});
      document.body.append(dlg);dlg.showModal();
    }
    function card(row,decision){
      const article=el('article',null,'growth-card');
      const heading=el('header',null,'growth-card-head');
      const tag=el('span',labels[decision.kind]||({
        review:'Needs review',scheduled:'Scheduled',dismissed:'Dismissed',completed:'Recorded',
      })[decision.state],'growth-badge');
      tag.dataset.state=decision.state;
      heading.append(el('h4',row.name),tag);
      article.append(heading,el('p',row.order||'Purchase details unavailable'),
        el('small',[row.orderRef,row.showroom,row.originalSeller?'Original seller '+row.originalSeller:''].filter(Boolean).join(' · '),'growth-muted'),
        el('p',['Relationship owner',row.owner||'Unassigned',row.assignmentSource].filter(Boolean).join(' · ')),
        el('small',row.lastExchange?'Last personal exchange · '+dateLabel(String(row.lastExchange.at).slice(0,10))+' · '+row.lastExchange.title:
          'No personal exchange in the available history.','growth-muted'));
      if(row.lastExchange?.url){
        const link=context.outlookOriginal(row.lastExchange.url);
        if(link)article.append(link);
      }
      if(row.cue)article.append(el('p',row.cue,'growth-evidence'),el('small',row.cueSource||'Source needs verification','growth-muted'));
      if(decision.holds.length){
        const issues=el('ul',null,'growth-holds');
        issues.append(...decision.holds.map(reason=>el('li',reason)));article.append(issues);
      }else if(decision.due||row.outcome?.sentAt){
        article.append(el('p',row.outcome?.sentAt?'Sent · '+dateLabel(row.outcome.sentAt.slice(0,10)):'Follow up · '+dateLabel(decision.due)));
      }
      if(row.outcome?.replyAt)article.append(el('p','Reply recorded · '+row.outcome.replyNote));
      if(row.outcome?.qualifiedAt)article.append(el('p','Qualified lead · '+row.outcome.qualification));
      if(row.pastOutreach?.length){
        const history=el('details');
        history.append(el('summary','Prior reconnect activity'),...row.pastOutreach.map(event=>
          el('p',[labels[event.kind],event.sentAt&&'Sent '+dateLabel(event.sentAt.slice(0,10)),event.replyNote]
            .filter(Boolean).join(' · '))));
        article.append(history);
      }
      const actions=el('div',null,'workspace-actions');
      if(decision.state==='ready'||row.draft&&decision.state==='completed'){
        actions.append(action(row.draft?'Open saved draft':'Review draft',()=>draft(row,decision),'primary-action'));
      }
      if(!row.sample&&row.draft&&!row.outcome?.sentAt){
        actions.append(action('Check sent status',async event=>{
          const control=event.currentTarget;control.disabled=true;
          try{
            const mail=window.TXTUROutlookMail;
            if(!mail||!(await mail.request('status')).growthDrafts)throw Error('Reconnect Microsoft in Comms first.');
            const value=await mail.request('growthCheckSent',{operation:row.draft.operation,recipient:row.email});
            feedback=value.sent?'Outlook confirmed the send.':'Outlook has not confirmed a send.';
            if(value.sent){list='completed';outcome(row,{kind:row.draft.kind,sentAt:value.sentAt});}
            else refresh();
          }catch(error){feedback=error.message;refresh();}
          finally{control.disabled=false;}
        }));
      }
      if(['ready','scheduled','review'].includes(decision.state)){
        actions.append(action('Snooze 14 days',()=>{
          feedback='Follow-up snoozed.';patch(row.id,{snoozedUntil:offset(today,14)});
        }),action('Dismiss',()=>{
          feedback='Follow-up dismissed.';patch(row.id,{dismissed:true});
        }));
      }
      if(decision.state==='dismissed'||row.snoozedUntil>today){
        actions.append(action('Return to review',()=>{list='open';patch(row.id,{dismissed:false,snoozedUntil:null});}));
      }
      if(row.outcome?.sentAt&&!row.outcome.replyAt){
        const [wrap,note]=input('Reply summary','text');
        const reply=el('details');reply.append(el('summary','Record customer reply'),wrap,action('Save reply',()=>{
          if(!note.value.trim()){note.focus();return;}
          outcome(row,{replyAt:today,replyNote:note.value.trim()});
        }));
        article.append(reply);
      }
      if(!row.outcome?.qualifiedAt&&!row.activeQuote&&row.eligibility!=='optout'&&row.ownership==='assigned'&&row.owner){
        const task=el('details');
        const [wrap,interest]=input('Confirmed buying interest / project title','text');
        task.append(el('summary','Qualify as a lead'),wrap,action('Create qualified lead',async event=>{
          if(!interest.value.trim()){interest.focus();return;}
          const control=event.currentTarget;control.disabled=true;
          try{
            const saved=db.cases[row.id]?.outcome?.leadId||'SALE-'+crypto.randomUUID();
            if(!patch(row.id,{outcome:{...db.cases[row.id]?.outcome,leadId:saved}},false))
              throw Error('Could not save the lead reference.');
            if(!row.sample)await qualify(row,interest.value.trim(),saved);
            feedback=row.sample?'Fictional lead qualification recorded for the pilot.':'Qualified lead added to Sales.';
            list='completed';outcome(row,{qualifiedAt:today,qualification:interest.value.trim()});
          }catch(error){feedback=error.message;refresh();}
          finally{control.disabled=false;}
        }));
        article.append(task);
      }
      article.append(actions,editor(row));return article;
    }
    function reconnect(result){
      const filter=el('div',null,'workspace-actions growth-controls');
      const modes=select('Records',[...(hosted?[]:[['pilot','Fictional pilot']]),['actual','Shopify customers']],mode);
      modes[1].onchange=()=>{mode=modes[1].value;list=mode==='actual'?'open':'ready';query='';limit=18;refresh();};
      const picker=select('Queue',[['open','Open follow-ups'],['ready','Ready'],['scheduled','Scheduled'],['review','Needs review'],
        ['completed','Recorded'],['dismissed','Dismissed'],['all','All customers']],list);
      picker[1].onchange=()=>{list=picker[1].value;limit=18;refresh();};
      const search=input('Find a customer or purchase','search',query);
      filter.append(modes[0],picker[0],search[0]);result.append(filter);
      const rep=context.currentRep?.();
      loadPolicy();
      if(policyReady&&canEditPolicy)reconnectControls(result);
      if(mode==='actual'){
        result.append(el('p',rep?'Your follow-ups · '+rep:
          'Connect a Microsoft work account on the sales roster in Comms to see your follow-ups.','growth-muted'));
        if(!rep)return;
        if(!policyReady){
          result.append(el('p',policyError?'Reconnect settings unavailable.':'Loading Reconnect timing…','growth-muted'));
          if(policyError)result.append(action('Retry',()=>{policyError='';loadPolicy();refresh();}));
          return;
        }
        result.append(el('p','Customers enter '+interval+' month'+(interval===1?'':'s')+' after delivery and stay until you record outreach or dismiss the card.','growth-muted'));
      }
      const grid=el('div',null,'growth-grid');
      const counter=el('p',null,'growth-muted');
      result.append(counter,grid);
      const candidates=rows();
      const cases=(mode==='actual'?rowsForRep(candidates,rep,today,interval):candidates)
        .map(row=>({row,decision:evaluate(row,today,interval)}));
      function draw(){
        const match=query.trim().toLowerCase();
        const matching=cases.filter(({row,decision})=>(list==='all'||list===decision.state||
          list==='open'&&['ready','review'].includes(decision.state))&&
          (!match||[row.id,row.name,row.order,row.orderRef,row.owner].some(value=>String(value||'').toLowerCase().includes(match))));
        matching.sort((a,b)=>(a.decision.due||'9999').localeCompare(b.decision.due||'9999')||a.row.name.localeCompare(b.row.name));
        counter.textContent=matching.length+' in this view · '+cases.filter(x=>x.decision.state==='ready').length+' ready · '+cases.filter(x=>x.decision.state==='review').length+' need review';
        grid.replaceChildren(...matching.slice(0,limit).map(({row,decision})=>card(row,decision)));
        if(!matching.length)grid.append(el('p','No customers in this view.'));
        if(matching.length>limit)grid.append(action('Show more',()=>{limit+=18;draw();}));
      }
      search[1].oninput=()=>{query=search[1].value;limit=18;draw();};
      draw();
    }
    function campaigns(result){
      const summary=el('section',null,'growth-campaign');
      summary.append(el('h4','Purchase patterns'),el('p','Paid orders by product family. One order can appear in more than one family. Showroom requires Shopify attribution.','growth-muted'));
      const table=el('table');
      const titles=el('tr');titles.append(...['Showroom','Product family','Orders'].map(name=>el('th',name)));
      const head=el('thead');head.append(titles);table.append(head);
      const body=el('tbody');
      for(const {location,family,count} of patterns(orders)){
        const row=el('tr');row.append(...[location,family,String(count)].map(value=>el('td',value)));body.append(row);
      }
      if(body.childElementCount){table.append(body);summary.append(table);}
      else summary.append(el('p','No paid orders with product lines in the import.'));
      const draft=el('section',null,'growth-campaign');
      const form=el('form',null,'growth-fields');
      const [nameWrap,name]=input('Campaign name','text');
      const [creativeWrap,creative]=input('Creative test','text');
      creative.placeholder='Sofa image vs. broader room';
      const create=el('button','Save campaign');create.type='submit';create.className='primary-action';
      const formStatus=el('p');formStatus.setAttribute('role','status');
      form.append(nameWrap,creativeWrap,create,formStatus);
      form.onsubmit=event=>{
        event.preventDefault();
        if(!name.value.trim()||!creative.value.trim()){formStatus.textContent='Enter the campaign and creative test.';return;}
        persist({...db,campaigns:[...db.campaigns,{
          id:'TXT-'+crypto.randomUUID().slice(0,8).toUpperCase(),name:name.value.trim(),
          creative:creative.value.trim(),events:{},
        }]});refresh();
      };
      draft.append(el('h4','Postcard campaign'),el('p','Plan the creative test and record results from the mail and form systems. No customer records are shared.','growth-muted'),form);
      for(const campaign of db.campaigns){
        const item=el('section',null,'growth-campaign growth-campaign-record');
        item.append(el('h4',campaign.name),el('p',campaign.creative),el('small','Campaign prefix · '+campaign.id,'growth-muted'));
        const metrics=Object.values(campaign.events||{});
        item.append(el('p',[
          metrics.filter(event=>event.postal==='mailed').length+' mailed',
          metrics.filter(event=>event.postal==='delivered').length+' delivered',
          metrics.filter(event=>event.postal==='returned').length+' returned',
          metrics.filter(event=>event.visit).length+' unique card visits',
          metrics.filter(event=>event.form).length+' cards with a submitted form',
        ].join(' · ')));
        const entry=el('form',null,'growth-fields');
        const [codeWrap,code]=input('Printed card code','text');
        code.required=true;
        const [typeWrap,type]=select('Result',[
          ['mailed','Mailed'],['delivered','Delivered'],['returned','Returned'],
          ['visit','Card visited'],['form','Form submitted'],
        ],'mailed');
        const add=el('button','Record result');add.type='submit';
        const status=el('p');status.setAttribute('role','status');
        entry.append(codeWrap,typeWrap,add,status);
        entry.onsubmit=event=>{
          event.preventDefault();
          const ref=code.value.trim().toUpperCase();
          if(!ref.startsWith(campaign.id+'-')||!/^[A-Z0-9-]{13,40}$/.test(ref)||ref.length<=campaign.id.length+1){
            status.textContent='Enter a unique card code starting with '+campaign.id+'-.';return;
          }
          const existing=campaign.events?.[ref]||{};
          const next=type.value==='visit'||type.value==='form'?{...existing,[type.value]:true}:{...existing,postal:type.value};
          if(persist({...db,campaigns:db.campaigns.map(record=>record.id===campaign.id?
            {...record,events:{...record.events,[ref]:next}}:record)}))refresh();
        };
        item.append(entry);draft.append(item);
      }
      result.append(summary,draft);
    }
    function mount(result){
      const nav=el('div',null,'workspace-actions growth-tabs');
      for(const [value,label] of [['reconnect','Reconnect'],['campaigns','Postcard campaigns']]){
        const control=action(label,()=>{section=value;feedback='';refresh();});
        control.setAttribute('aria-pressed',String(section===value));nav.append(control);
      }
      result.append(nav);
      if(feedback){const state=el('p',feedback);state.setAttribute('role','status');result.append(state);}
      if(section==='reconnect')reconnect(result);else campaigns(result);
    }
    function editCustomer(id){
      mode='actual';section='reconnect';list='all';query=id;visible.add(id);
    }
    return {mount,editCustomer};
  }

  const api={evaluate,patterns,months,assignOwners,rowsForRep,create};
  if(typeof module==='object')module.exports=api;
  if(typeof window!=='undefined')window.TXTURSalesGrowth=api;
})();
