(() => {
  const isTest=batch=>batch.test??Boolean(batch.dryRun);
  function mailingProgress(rows){
    const eligible=rows.filter(({batch,card})=>!batch.archived&&!isTest(batch)&&!card.hold);
    const has=(card,...kinds)=>card.events.some(event=>kinds.includes(event.kind));
    return {
      eligible,
      accepted:eligible.filter(({card})=>card.acceptedAt||card.sentAt),
      mailed:eligible.filter(({card})=>card.sentAt),
      transit:eligible.filter(({card})=>has(card,'In Transit','In Local Area','Processed for Delivery','Delivered')),
      delivery:eligible.filter(({card})=>has(card,'Processed for Delivery','Delivered')),
      returned:eligible.filter(({card})=>has(card,'Returned')),
      exceptions:eligible.filter(({card})=>has(card,'Lob submission started')&&!card.acceptedAt&&!card.sentAt||
        has(card,'Lob processing failed','Lob tracking exception'))
    };
  }
  function scoreboardData(batches,{mode='live',market='All'}={}){
    const groups=new Map();
    for(const batch of batches){
      if((batch.pilot?'pilot':isTest(batch)?'test':'live')!==mode||market!=='All'&&batch.market!==market)continue;
      const group=groups.get(batch.month)||{month:batch.month,batches:[],cards:[]};
      group.batches.push(batch);
      group.cards.push(...batch.cards.map(card=>({batch,card})));
      groups.set(batch.month,group);
    }
    const months=[...groups.values()].sort((a,b)=>b.month.localeCompare(a.month));
    const active=months.flatMap(group=>group.cards).filter(({batch})=>!batch.archived);
    const latest=months.find(group=>group.batches.some(batch=>!batch.archived));
    const sent=active.filter(({batch,card})=>!isTest(batch)&&card.sentAt);
    const unknown=active.filter(({batch,card})=>!isTest(batch)&&card.acceptedAt&&!card.sentAt);
    const visits=[],activity=[],contacts=new Map();
    for(const row of active){
      const {card}=row;
      const scans=card.events.filter(event=>event.kind==='QR visited').sort((a,b)=>a.at.localeCompare(b.at));
      if(scans.length){
        visits.push({...row,at:scans[0].at,last:scans.at(-1).at});
        activity.push({...row,at:scans.at(-1).at,label:'QR visited'});
      }
      if(card.acceptedAt&&!isTest(row.batch))activity.push({...row,at:card.acceptedAt,label:'Accepted by Lob'});
      if(card.sentAt&&!isTest(row.batch))activity.push({...row,at:card.sentAt,label:card.sentEvidence||'Mailed confirmed'});
      if(!isTest(row.batch))for(const event of card.events){
        if(['In Transit','In Local Area','Processed for Delivery','Delivered','Returned','Lob processing failed','Lob tracking exception'].includes(event.kind))
          activity.push({...row,at:event.at,label:event.kind});
      }
      for(const response of card.responses){
        const label=response.wantsHelp?'Sales help requested':'Welcome / perk signup';
        activity.push({...row,at:response.at,label:response.contactId!=null?label:'Form needs review'});
        if(response.contactId==null)continue;
        const contact=contacts.get(response.contactId)||[];
        contact.push({...row,response,label,at:response.at});
        contacts.set(response.contactId,contact);
      }
    }
    activity.sort((a,b)=>b.at.localeCompare(a.at));
    visits.sort((a,b)=>b.last.localeCompare(a.last));
    const leads=[...contacts.values()].map(entries=>entries.sort((a,b)=>
      Number(b.response.wantsHelp)-Number(a.response.wantsHelp)||b.at.localeCompare(a.at)));
    leads.sort((a,b)=>b[0].at.localeCompare(a[0].at));
    return {months,latest,sent,unknown,visits,leads,activity};
  }

  function create({element,button}){
    let encoder;
    const stamp=new Intl.DateTimeFormat('en-US',{dateStyle:'medium',timeStyle:'short',timeZone:'America/New_York'});
    const month=new Intl.DateTimeFormat('en-US',{month:'long',year:'numeric',timeZone:'UTC'});
    const mail=()=>window.TXTUROutlookMail;
    function canOpen(){
      if(window.txturCentralStaffEnabled)return Boolean(mail()?.centralAdmin);
      const address=mail()?.accountAddress?.trim().toLowerCase();
      return Boolean(address&&window.threadCampaignAdmins?.includes(address));
    }
    function timestamp(value){
      return stamp.format(new Date(/[zZ]|[+-]\d\d:\d\d$/.test(value)?value:value+'Z'));
    }
    function showQR(target,url){
      const base=(window.threadHosted?location.origin:'http://127.0.0.1:60482')+'/static/qr-encoder/';
      encoder ||= Promise.all([import(base+'index.mjs'),import(base+'QRErrorCorrectLevel.mjs')]);
      encoder.then(([{default:QRCode},{default:level}])=>{
        if(!target.isConnected)return;
        const code=new QRCode(-1,level.M);
        code.addData(url);
        code.make();
        const svgNS='http://www.w3.org/2000/svg';
        const svg=document.createElementNS(svgNS,'svg');
        const side=code.getModuleCount();
        svg.setAttribute('viewBox',`-4 -4 ${side+8} ${side+8}`);
        svg.setAttribute('role','img');
        svg.setAttribute('aria-label','QR code for this test postcard');
        const path=document.createElementNS(svgNS,'path');
        const squares=[];
        for(let y=0;y<side;y++){
          for(let x=0;x<side;x++){
            if(code.isDark(y,x))squares.push(`M${x} ${y}h1v1h-1z`);
          }
        }
        path.setAttribute('d',squares.join(''));
        svg.append(path);
        target.append(svg);
      }).catch(()=>{target.textContent='QR preview unavailable. Use Open welcome proof.';});
    }
    function mount(root,{initialMarket="All"}={}){
      const region=element('div',null,'postcard-workspace');
      const notice=element('p','Loading campaigns…','growth-muted');
      notice.setAttribute('role','status');
      const content=element('div',null,'postcard-dashboard');
      const navigation=element('div',null,'workspace-switcher');
      const batchButton=button('Scoreboard',()=>{view='batches';render();});
      const guideButton=button('Controls',()=>{view='instructions';render();});
      navigation.append(batchButton,guideButton);
      region.append(navigation,notice,content);
      root.append(region);
      if(!canOpen()){notice.textContent='Campaigns is available to administrators.';return;}
      const expanded=new Set();
      let data,view='batches',requestsInFlight=0;
      let mode='live',market=initialMarket,historyOpen=false,historyQuery='',intakeOpen=false;
      function render(){
        batchButton.setAttribute('aria-pressed',String(view==='batches'));
        guideButton.setAttribute('aria-pressed',String(view==='instructions'));
        if(!data)return;
        guideButton.hidden=false;
        if(view==='instructions'){content.replaceChildren(controlsPanel());return;}
        content.replaceChildren();
        const model=scoreboardData(data.batches,{mode,market});
        content.append(filters());
        if(mode!=='test')content.append(nextMailing(model),progressPanel(model));
        content.append(metrics(model));
        if(mode==='test')content.append(lobTestPanel());
        for(const group of model.months){
          const pending=group.batches.filter(batch=>batch.state==='draft'&&!batch.archived);
          if(pending.length)content.append(monthSummary(group,pending,true));
          if(mode==='live'||mode==='pilot'){
            const waiting=group.batches.filter(batch=>!batch.archived&&batch.state==='approved'&&
              !batch.cards.some(card=>card.acceptedAt||card.sentAt));
            if(waiting.length)content.append(monthSummary(group,waiting,false));
          }
        }
        if(mode==='test'&&model.latest){
          const approved=model.latest.batches.filter(batch=>batch.state!=='draft'&&!batch.archived);
          if(approved.length)content.append(monthSummary(model.latest,approved,false));
        }
        content.append(recentActivity(model.activity),batchHistory(model.months));
        if(data.intake)content.append(intakePanel(data.intake));
      }
      function download(blob,filename){
        const url=URL.createObjectURL(blob);
        const link=document.createElement('a');
        link.href=url;link.download=filename;
        document.body.append(link);
        link.click();link.remove();
        setTimeout(()=>URL.revokeObjectURL(url),1000);
      }
      async function run(action,fields,control){
        requestsInFlight++;
        if(control)control.disabled=true;
        if(action==='checkReports')notice.textContent='Checking the Campaign Reports folder…';
        if(action==='submitLobTest')notice.textContent='Generating the two Lob Test proofs…';
        try{
          const result=await mail().campaignRequest(action,fields);
          if(!region.isConnected||!canOpen())return;
          if(action==='downloadDryRun'){
            download(result,'Thread_Postcards_'+fields.month.slice(0,7)+'_TEST_ONLY.zip');
            return;
          }
          if(action==='downloadCampaignArt'||action==='downloadCampaignPreview'){
            download(result,(fields.control.side||'local-qr-proof')+'-'+fields.control.version+'.png');
            return;
          }
          if(action==='downloadLobTest'){
            download(result,'Thread_Lob_TEST_Artwork.zip');
            return;
          }
          data=result;
          notice.textContent={
            checkReports:'Campaign Reports checked. See the intake log.',
            saveCampaignControl:'Campaign settings saved.',
            scheduleBatch:'Planned mailing date saved.',
            submitCampaignProof:'Lob Test artwork proof checked. No mail was sent.',
            archiveTest:'Test batch archived. Find it in Batch history.',
            restoreTest:'Test batch restored.',
            prepareLobTest:'Two fictional postcard backs prepared and QR codes decoded.',
            submitLobTest:'Lob Test proof requests completed. No mail was sent.',
          }[action]||'';
          if(action==='checkReports'&&data.batches.some(batch=>isTest(batch)&&!batch.archived&&batch.state==='draft'))mode='test';
          render();
          if(control&&!control.isConnected){
            const replacement=[...content.querySelectorAll('button')].find(item=>item.textContent===control.textContent);
            replacement?.focus();
          }
        }catch(error){
          if(region.isConnected)notice.textContent=error.message==='Failed to fetch'?'The local Campaigns service is unavailable.':error.message;
        }finally{requestsInFlight--;if(control)control.disabled=false;}
      }
      function lobTestPanel(){
        const section=element('section',null,'growth-card postcard-section');
        section.append(element('h3','Lob Test proofs · Approved back v5'));
        const cards=data.batches.filter(batch=>isTest(batch)&&!batch.dryRun&&!batch.archived)
          .flatMap(batch=>batch.cards.filter(card=>!card.hold).map(card=>({batch,card})));
        const prepared=cards.length===2&&cards.every(({card})=>card.lobTest?.prepared);
        const submitted=prepared&&cards.every(({card})=>card.lobTest?.lobId);
        const verified=submitted&&cards.every(({card})=>card.lobTest?.proofVerified);
        section.append(element('p','Two fictional recipients · local QR links · no mailing','growth-muted'));
        const actions=element('div',null,'workspace-actions');
        if(!cards.length&&!data.batches.some(batch=>isTest(batch)&&!batch.dryRun))
          actions.append(button('Create fictional proof fixtures',event=>run('seed',{},event.currentTarget)));
        if(!prepared&&cards.length===2)actions.append(button('Prepare two test postcards',event=>run('prepareLobTest',{},event.currentTarget)));
        if(prepared){
          actions.append(button('Download test artwork',event=>run('downloadLobTest',{},event.currentTarget)));
          if(!verified)actions.append(button(submitted?'Check Lob proof QR codes':'Generate revised Lob Test proofs',
            event=>run('submitLobTest',{},event.currentTarget)));
        }
        section.append(actions);
        for(const {batch,card} of cards){
          const row=element('p',batch.market+' · '+(card.lobTest?.proofVerified?'Lob proof QR verified':
            card.lobTest?.lobId?'Lob proof created · QR verification pending':card.lobTest?.prepared?'QR checked':'Draft'));
          if(card.lobTest?.proofUrl){
            const link=element('a','Open Lob proof');
            link.href=card.lobTest.proofUrl;link.target='_blank';link.rel='noopener noreferrer';
            row.append(' · ',link);
          }
          if(card.lobTest?.previousProofUrl){
            const prior=element('a','Previous test proof');
            prior.href=card.lobTest.previousProofUrl;prior.target='_blank';prior.rel='noopener noreferrer';
            row.append(' · ',prior);
          }
          section.append(row);
        }
        return section;
      }
      function controlsPanel(){
        const panel=element('div',null,'postcard-controls');
        const heading=element('section',null,'growth-card postcard-section');
        heading.append(element('h3','Campaign definitions'),element('p','Each campaign has its own market tag, receiving showroom and artwork revisions. The current Richmond and Roanoke designs are identical.','growth-muted'));
        panel.append(heading);
        const campaigns=data.controls||[];
        for(const campaign of campaigns)panel.append(campaignEditor(campaign));
        if(campaigns.length){
          const add=element('details',null,'growth-card postcard-section');
          add.append(element('summary','Create a campaign'),campaignEditor(campaigns[0],true));panel.append(add);
        }
        if(data.intake){
          const guide=element('details',null,'growth-card postcard-section');
          guide.append(element('summary','Submission email · instructions'),instructions(data.intake));panel.append(guide);
        }
        const lob=element('details',null,'growth-card postcard-section');
        lob.append(element('summary','Lob artwork specifications'),
          element('p','Front and back: 1875 × 1275 px PNG at 300 dpi, 6 × 4 inch finished postcard with bleed. Keep the back white and leave the lower-right postal area clear. The approved QR slot is x 146, y 713, size 270 px from the top-left of the bleed canvas.'),
          element('p','Keep at least four QR modules of quiet zone, and allow Thread to composite the unique code. A test proof must be checked for overlay clearance and QR readability before mailing. Use the Lob Test panel on Scoreboard for the original approved proofs. New artwork revisions have their own test proof action.'),
          element('p','Market tags identify import rows. Existing reports use Richmond or Roanoke. Use the exact market tag in the CSV market column; each tag maps to the selected showroom. New receiving showrooms require additional Pipeline configuration.'));
        panel.append(lob);return panel;
      }
      function campaignEditor(campaign,creating=false){
        const version=campaign.versions.at(-1);
        const card=element('section',null,'growth-card postcard-section postcard-control-card');
        card.append(element('h3',creating?'New campaign':campaign.name));
        if(!creating)card.append(element('p',campaign.marketTag+' → '+campaign.showroom+' · '+version.label,'growth-muted'));
        const previews=element('div',null,'postcard-template-previews');
        const files={};
        for(const side of ['front','back']){
          const column=element('div',null,'postcard-template-side');
          column.append(element('strong',side==='front'?'Front':'Back'));
          const image=element('img');image.src=version[side+'Preview'];image.alt=side+' postcard artwork';
          const input=element('input');input.type='file';input.accept='image/png';input.setAttribute('aria-label','Replace '+side+' artwork');
          input.onchange=()=>{if(input.files[0]){if(image.dataset.previewUrl)URL.revokeObjectURL(image.dataset.previewUrl);image.src=image.dataset.previewUrl=URL.createObjectURL(input.files[0]);}};
          files[side]=input;
          column.append(image,input);previews.append(column);
        }
        card.append(previews);
        const grid=element('div',null,'postcard-control-fields');
        function field(label,value,type='text'){
          const wrapper=element('label',label),input=element('input');input.type=type;input.value=value;wrapper.append(input);grid.append(wrapper);return input;
        }
        const name=field('Campaign name',creating?'':campaign.name),tag=field('Market tag',creating?'':campaign.marketTag);
        const showroomLabel=element('label','Receiving showroom'),showroom=element('select');
        for(const value of ['Richmond','Roanoke']){const option=element('option',value);option.value=value;showroom.append(option);}
        showroom.value=campaign.showroom;showroomLabel.append(showroom);grid.append(showroomLabel);
        const x=field('QR left (px)',version.x,'number'),y=field('QR top (px)',version.y,'number'),size=field('QR square (px)',version.size,'number');
        card.append(grid);
        const save=button(creating?'Create campaign':'Save campaign revision',async event=>{
          const control=event.currentTarget;control.disabled=true;
          try{
            const form={id:creating?null:campaign.id,copyFrom:campaign.id,name:name.value,marketTag:tag.value,showroom:showroom.value,x:x.value,y:y.value,size:size.value};
            for(const side of ['front','back'])if(files[side].files[0]){
              if(files[side].files[0].size>12000000)throw Error('Choose a PNG under 12 MB.');
              form[side]=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(files[side].files[0]);});
            }
            await run('saveCampaignControl',{control:form},control);
          }catch(error){notice.textContent=error.message||'Could not read artwork.';}finally{control.disabled=false;}
        });
        card.append(save);
        if(!creating){
          card.append(button('Download local QR proof',event=>run('downloadCampaignPreview',{control:{version:version.id}},event.currentTarget)));
          card.append(element('small','Uses a fictional QR URL for artwork review.','growth-muted'));
          if(!version.id.endsWith('-v5')){
            const proof=version.testProof||{};
            const actions=element('div',null,'workspace-actions');
            if(!proof.proofVerified)actions.append(button(proof.lobId?'Check Lob Test proof':'Generate Lob Test proof',event=>run('submitCampaignProof',{control:{id:campaign.id,version:version.id}},event.currentTarget)));
            if(proof.proofUrl&&proof.proofUrl.startsWith('https://')){const link=element('a',proof.proofVerified?'Open QR-verified Lob Test proof':'Open Lob Test proof');link.href=proof.proofUrl;link.target='_blank';link.rel='noopener noreferrer';actions.append(link);}
            card.append(actions,element('small','Fictional showroom recipient; uses the existing showroom QR fixture.','growth-muted'));
          }
          const history=element('details',null,'postcard-section');history.append(element('summary','Artwork versions · '+campaign.versions.length));
          for(const revision of [...campaign.versions].reverse()){
            const row=element('div',null,'workspace-actions');row.append(element('span',revision.label));
            for(const side of ['front','back'])row.append(button('Download '+side,event=>run('downloadCampaignArt',{control:{version:revision.id,side}},event.currentTarget)));
            history.append(row);
          }
          card.append(history);
        }
        return card;
      }
      function instructions(intake){
        const section=element('section',null,'growth-card postcard-month');
        section.append(element('h3','Email a homeowner test report'),
          element('p','Recipient: any connected @txtur.com Outlook mailbox. Send internally from a TXTUR account.'),
          element('p','Send one UTF-8 CSV attachment under 250 KB. Thread checks each connected TXTUR mailbox Inbox and optional Campaign Reports subfolder while its workspace is open. Administrators can also run Check Campaign Reports.'),
          element('p','Subject: [THREAD TEST] Homeowner report | YYYY-MM'),
          element('p','Keep this column order. Use YYYY-MM for month, YYYY-MM-DD for sale date, a whole-dollar price, five ZIP digits, and a TEST- source ID. Unit is optional. A blank source URL holds that row for review. Use .invalid URLs for the test.'),
          element('pre',intake.headers,'postcard-file-schema'),
          button('Download sample CSV',()=>{
            const sample='2026-12,Roanoke,2026-12-03,325000,9001 Thread ROA Fixture Way,,Roanoke,VA,24011,TEST-2026-12-ROA-001,https://example.invalid/thread-fixtures/TEST-2026-12-ROA-001';
            download(new Blob([intake.headers+'\r\n'+sample+'\r\n'],{type:'text/csv;charset=utf-8'}),'Thread_Postcard_Sample_TEST_ONLY.csv');
          }),
          element('p','Check the intake log, review the market counts, approve the month, and download the printer proof. The approved QR links record visits to the preview. This setup does not send mail or call Lob.'));
        return section;
      }
      function intakePanel(intake){
        const section=element('details',null,'growth-card postcard-section postcard-intake');
        section.open=intakeOpen;
        section.ontoggle=()=>{intakeOpen=section.open;};
        section.append(element('summary','Campaign Reports intake'));
        const check=button('Check Campaign Reports',event=>run('checkReports',{},event.currentTarget));
        check.disabled=!intake.canCheck;
        section.append(check);
        if(!intake.canCheck)section.append(element('p','Connect a TXTUR Outlook account to check its reports.','growth-muted'));
        if(!intake.entries.length)section.append(element('small','No test reports received.'));
        for(const entry of intake.entries){
          const record=element('details',null,'postcard-mailpiece');
          record.append(element('summary',[entry.outcome,entry.filename||'Campaign report',entry.accepted+' accepted',
            entry.held+' held',entry.rejected+' rejected'].join(' · ')),
            element('p',timestamp(entry.received)+' · '+entry.copies+' email '+(entry.copies===1?'copy':'copies'),'growth-muted'));
          for(const issue of entry.issues)record.append(element('p',issue));
          section.append(record);
        }
        return section;
      }
      function monthName(value){return month.format(new Date(value));}
      function filters(){
        const bar=element('div',null,'postcard-filters');
        const markets=element('label','Showroom');
        const chooser=element('select');
        for(const name of [...new Set(['All','Richmond','Roanoke',initialMarket,...(data.controls||[]).map(c=>c.marketTag),...data.batches.map(b=>b.market)])]){
          const option=element('option',name);option.value=name;chooser.append(option);
        }
        chooser.value=market;
        chooser.onchange=()=>{
          market=chooser.value;render();
          content.querySelector('.postcard-filters select')?.focus();
        };
        markets.append(chooser);
        const modes=element('div',null,'workspace-switcher');
        modes.setAttribute('role','group');
        modes.setAttribute('aria-label','Campaign environment');
        for(const [key,label] of [['live','Live'],['pilot','Internal live pilot'],['test','Test batches']]){
          const control=button(label,()=>{
            mode=key;historyOpen=false;historyQuery='';render();
            content.querySelector('.postcard-filters [aria-pressed="true"]')?.focus();
          });
          control.setAttribute('aria-pressed',String(mode===key));modes.append(control);
        }
        const refresh=button('Refresh activity',event=>run('list',{},event.currentTarget));
        bar.append(markets,modes,refresh);
        return bar;
      }
      function dialog(title,contents,opener){
        const modal=element('dialog',null,'contact-merge-dialog postcard-dialog');
        const header=element('header',null,'growth-card-head');
        const heading=element('h3',title);
        heading.id='postcard-detail-'+crypto.randomUUID();
        modal.setAttribute('aria-labelledby',heading.id);
        const close=button('Close',()=>modal.close());
        header.append(heading,close);
        modal.append(header,...contents);
        modal.addEventListener('close',()=>{modal.remove();opener?.focus();},{once:true});
        document.body.append(modal);modal.showModal();close.focus();
      }
      function detailList(items,empty,describe){
        const list=element('div',null,'postcard-detail-list');
        if(!items.length)list.append(element('p',empty,'growth-muted'));
        for(const item of items)list.append(describe(item));
        return list;
      }
      function recordLink({batch,card},detail){
        const row=element('div',null,'postcard-detail-row');
        const link=button(card.address,event=>dialog('Mailpiece',[cardRow(batch,card,true)],event.currentTarget));
        link.className='postcard-text-link';
        row.append(link,element('small',[monthName(batch.month),batch.market,detail].filter(Boolean).join(' · ')));
        return row;
      }
      function addresses(group,items,opener,title='Addresses'){
        dialog(title+' · '+monthName(group.month),[detailList(items,'No matching addresses.',({batch,card})=>cardRow(batch,card))],opener);
      }
      function nextMailing(model){
        const section=element('section',null,'growth-card postcard-section');
        section.append(element('h3','Next mailing'));
        const upcoming=model.months.flatMap(group=>group.batches.map(batch=>({group,batch})))
          .filter(({batch})=>!batch.archived&&['draft','approved'].includes(batch.state)&&
            !batch.cards.some(card=>card.acceptedAt||card.sentAt))
          .sort((a,b)=>(a.batch.scheduledOn||'9999').localeCompare(b.batch.scheduledOn||'9999')||
            a.group.month.localeCompare(b.group.month));
        if(!upcoming.length){section.append(element('p','No upcoming batch scheduled.','growth-muted'));return section;}
        for(const {group,batch} of upcoming){
          const pending=group.cards.filter(row=>row.batch===batch&&!row.card.hold);
          const line=element('div',null,'postcard-detail-row');
          const schedule=element('input');schedule.type='date';schedule.value=batch.scheduledOn||'';
          schedule.setAttribute('aria-label','Planned mailing date for '+batch.market);
          line.append(element('strong',monthName(group.month)+' · '+batch.market),
            element('small',pending.length+' recipients · '+(batch.state==='approved'?'Approved':'Awaiting approval')+
              ' · Estimated postage and printing '+new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(pending.length*0.909)),
            schedule,
            button('Save date',event=>run('scheduleBatch',{batch:batch.id,scheduledOn:schedule.value||null},event.currentTarget)),
            button('Review batch',event=>addresses(group,pending,event.currentTarget,'Upcoming batch')));
          section.append(line);
        }
        return section;
      }
      function progressPanel(model){
        const section=element('section',null,'growth-card postcard-section');
        const groups=model.months.filter(group=>group.cards.some(({batch,card})=>!batch.archived&&
          (card.acceptedAt||card.sentAt||card.events.some(event=>event.kind==='Lob submission started'))));
        const header=element('header',null,'growth-card-head');
        header.append(element('h3','Mailing progress'));
        section.append(header);
        if(!groups.length){section.append(element('p','No submitted mailings in this view.','growth-muted'));return section;}
        const selector=element('select');
        selector.setAttribute('aria-label','Mailing batch');
        for(const group of groups){const option=element('option',monthName(group.month));option.value=group.month;selector.append(option);}
        const body=element('div',null,'postcard-progress-grid');
        header.append(selector);section.append(body);
        const status=data.tracking;
        if(!status) section.append(element('small','Live tracking is not connected in this environment.','growth-muted'));
        if(status) section.append(element('small',status.error?'Tracking refresh unavailable · last saved events shown':
          status.lastChecked?'Tracking last checked '+timestamp(status.lastChecked):'Awaiting first tracking refresh','growth-muted'));
        function draw(){
          const group=groups.find(item=>item.month===selector.value)||groups[0];
          const progress=mailingProgress(group.cards);
          const milestones=[
            ['Accepted by Lob','accepted'],['Confirmed mailed','mailed'],['In transit or beyond','transit'],
            ['Processed for delivery or delivered','delivery'],['Returned','returned'],['Exceptions','exceptions']
          ];
          body.replaceChildren(...milestones.map(([label,key])=>{
            const rows=progress[key];
            const tile=button('',event=>addresses(group,rows,event.currentTarget,label));
            tile.className='postcard-score'+((key==='exceptions'||key==='returned')&&rows.length?' postcard-attention':'');
            tile.append(element('span',label),element('strong',String(rows.length)+(key==='returned'||key==='exceptions'?'':' / '+progress.eligible.length)));
            return tile;
          }));
        }
        selector.onchange=draw;draw();
        return section;
      }
      function metrics(model){
        const grid=element('section',null,'postcard-scoreboard');
        grid.setAttribute('aria-label','Campaign scoreboard');
        const latest=model.latest;
        const latestRows=latest?.cards.filter(row=>!row.batch.archived)||[];
        const newestSent=model.sent.filter(row=>row.batch.month===latest?.month).length;
        function metric(label,value,description,open){
          const tile=button('',event=>open(event.currentTarget));
          tile.className='postcard-score';
          tile.append(element('span',label),element('strong',String(value)),element('small',description));
          return tile;
        }
        const mailing=mode==='test'
          ?metric('Postcard proofs',model.months.flatMap(group=>group.cards).filter(({batch,card})=>!batch.archived&&card.approved).length,
            'Approved test cards',opener=>dialog('Postcard proofs',[detailList(
              model.months.flatMap(group=>group.cards).filter(({batch,card})=>!batch.archived&&card.approved),
              'No approved postcard proofs.',row=>recordLink(row,'Dry run · proof ready'))],opener))
          :metric('Postcards sent',model.sent.length,model.unknown.length+' accepted · mailing unconfirmed',opener=>
            dialog('Postcards sent',[
              element('p','Confirmed mailings · '+model.sent.length,'growth-muted'),
              detailList(model.sent,'No confirmed mailings.',row=>recordLink(row,(row.card.sentEvidence||'Mailed confirmed')+' '+timestamp(row.card.sentAt))),
              element('p','Accepted by Lob · mailing unconfirmed · '+model.unknown.length,'growth-muted'),
              detailList(model.unknown,'No accepted postcards awaiting confirmation.',row=>recordLink(row,'Accepted '+timestamp(row.card.acceptedAt))),
            ],opener));
        const won=[...new Map(model.leads.flat().filter(entry=>entry.response.won&&entry.response.dealId)
          .map(entry=>[entry.response.dealId,entry])).values()];
        grid.append(mailing,
          metric('Latest batch',latest?monthName(latest.month):'—',
            mode==='test'?(latestRows.some(row=>row.card.approved)?'Dry run · proof ready':'Test batches only'):newestSent+' sent',opener=>{
              if(latest)addresses(latest,latestRows,opener,'Latest batch');
              else dialog('Latest batch',[element('p','No batches in this view.')],opener);
            }),
          metric('Cards visited',model.visits.length,'Unique postcards',opener=>
            dialog('Cards visited',[detailList(model.visits,'No QR visits in this view.',row=>
              recordLink(row,'First visit '+timestamp(row.at)+(row.at===row.last?'':' · Latest '+timestamp(row.last))))],opener)),
          metric('Leads',model.leads.length,'Unique contacts from forms',opener=>
            dialog('Leads',[detailList(model.leads,'No valid form submissions in this view.',entries=>{
              const row=element('div',null,'postcard-lead-detail');
              const first=entries[0];
              const note=first.response.wantsHelp?'Sales help requested':'Welcome / perk signup · No follow-up needed';
              row.append(element('strong',note),...entries.map(entry=>recordLink(entry,entry.label+' · '+timestamp(entry.at)+
                (entry.response.dealId?' · Showroom lead created':entry.response.wantsHelp?' · '+entry.response.state:''))));
              return row;
            })],opener)),
          metric('Sales converted',won.length,'Unique won sales',opener=>
            dialog('Sales converted',[detailList(won,'No converted sales in this view.',entry=>
              recordLink(entry,'Won sale'))],opener)),
        );
        return grid;
      }
      function monthSummary(group,batches,pending){
        const section=element('section',null,'growth-card postcard-section postcard-review');
        const rows=group.cards.filter(row=>batches.includes(row.batch));
        const held=rows.filter(({card})=>card.hold);
        const usable=rows.length-held.length;
        const test=isTest(batches[0]);
        const dryRun=batches.some(batch=>batch.dryRun);
        const header=element('header',null,'growth-card-head');
        header.append(element('h3',monthName(group.month)),element('small',pending?'Import review':
          test?'Dry run · proof ready':'Approved for release','growth-badge'));
        const controls=element('div',null,'workspace-actions');
        controls.append(button('Held · '+held.length,event=>addresses(group,held,event.currentTarget,'Held addresses')),
          button('View addresses',event=>addresses(group,rows,event.currentTarget)));
        if(pending&&test&&usable){
          controls.append(button('Approve import',event=>dryRun
            ?run('approveDryRun',{month:group.month},event.currentTarget)
            :run('approveProof',{month:group.month},event.currentTarget)));
        }
        if(!pending&&dryRun)controls.append(button('Download printer proof ZIP',event=>
          run('downloadDryRun',{month:group.month},event.currentTarget)));
        if(test)controls.append(button('Archive test batch',event=>run('archiveTest',{month:group.month},event.currentTarget)));
        section.append(header,element('p',rows.length+' candidates · '+held.length+' held · '+usable+
          (pending?' ready':' approved'), 'growth-muted'),controls);
        return section;
      }
      function recentActivity(items){
        const section=element('section',null,'growth-card postcard-section');
        const groups=new Map();
        for(const item of items){
          const day=stamp.formatToParts(new Date(/[zZ]|[+-]\d\d:\d\d$/.test(item.at)?item.at:item.at+'Z'))
            .filter(part=>['year','month','day'].includes(part.type)).map(part=>part.value).join('-');
          const key=[day,item.label,item.batch.month].join('|');
          const group=groups.get(key)||{...item,rows:new Map()};
          group.rows.set(item.card.id||item.card.saleReference,item);
          groups.set(key,group);
        }
        section.append(element('h3','Recent activity'),detailList([...groups.values()].slice(0,6),'No recent campaign activity.',item=>{
          const row=element('div',null,'postcard-activity');
          const entries=[...item.rows.values()];
          const title=button(entries.length+' · '+item.label,event=>dialog(item.label,[
            detailList(entries,'No matching postcards.',entry=>recordLink(entry,timestamp(entry.at)))
          ],event.currentTarget));
          title.className='postcard-text-link';
          row.append(title,element('small',timestamp(item.at)+' · '+monthName(item.batch.month)));
          return row;
        }));
        return section;
      }
      function batchHistory(groups){
        const section=element('details',null,'growth-card postcard-section postcard-ledger');
        section.open=historyOpen;
        section.ontoggle=()=>{historyOpen=section.open;};
        section.append(element('summary','Batch history · '+groups.length+' months'));
        const search=element('input');
        search.type='search';search.placeholder='Month, showroom or address';
        const label=element('label','Search history');label.append(search);
        search.value=historyQuery;
        const list=element('div',null,'postcard-history-list');
        search.oninput=()=>{historyQuery=search.value;draw();};
        section.append(label,list);
        function draw(){
          const query=historyQuery.trim().toLowerCase();
          const matching=groups.filter(group=>[group.month,monthName(group.month),...group.batches.map(batch=>batch.market),
            ...group.cards.flatMap(({card})=>[card.address,card.saleReference])].some(value=>String(value||'').toLowerCase().includes(query)));
          list.replaceChildren(...matching.map(group=>{
            const entry=element('details',null,'postcard-mailpiece');
            const archived=group.batches.every(batch=>batch.archived);
            const approved=group.batches.every(batch=>batch.state!=='draft');
            const test=isTest(group.batches[0]);
            const sent=group.cards.filter(({card})=>card.sentAt).length;
            const accepted=group.cards.filter(({card})=>card.acceptedAt&&!card.sentAt).length;
            const summary=[monthName(group.month),group.cards.length+' candidates',
              archived?'Archived':test?(approved?'Dry run · proof ready':'Draft'):
                (sent+' sent · '+accepted+' accepted by Lob, mailing unconfirmed')];
            entry.append(element('summary',summary.join(' · ')));
            for(const batch of group.batches){
              const held=batch.cards.filter(card=>card.hold).length;
              const campaign=data.controls?.find(item=>item.id===batch.campaignKey);
              const marketLine=element('p',(campaign?.name||batch.market)+' · '+batch.cards.length+' candidates · '+held+' held · '+
                batch.cards.filter(card=>card.events.some(event=>event.kind==='QR visited')).length+' cards visited');
              entry.append(marketLine);
            }
            const controls=element('div',null,'workspace-actions');
            controls.append(button('View addresses',event=>addresses(group,group.cards,event.currentTarget)));
            if(approved&&group.batches.some(batch=>batch.dryRun)) controls.append(button('Download printer proof ZIP',event=>
              run('downloadDryRun',{month:group.month},event.currentTarget)));
            if(test)controls.append(button(archived?'Restore test batch':'Archive test batch',event=>
              run(archived?'restoreTest':'archiveTest',{month:group.month},event.currentTarget)));
            entry.append(controls);
            return entry;
          }));
          if(!matching.length)list.append(element('p','No batches in this history view.','growth-muted'));
        }
        draw();
        return section;
      }
      function cardRow(batch,card,forceOpen=false){
        const details=element('details',null,'postcard-mailpiece');
        const key=batch.id+'-'+card.saleReference;
        details.open=forceOpen||expanded.has(key);
        details.ontoggle=()=>{if(details.open)expanded.add(key);else expanded.delete(key);};
        const state=card.hold?'Held':isTest(batch)&&card.approved?'Dry run · proof ready':
          card.sentAt?(card.sentEvidence||'Mailed confirmed'):card.acceptedAt?'Accepted by Lob':card.approved?'Approved':'Ready for review';
        const summary=element('summary');
        summary.append(element('span',card.address),element('small',state));
        details.append(summary,element('p',batch.pilot?'Internal pilot recipient':'Sale date '+card.saleDate+' · '+card.saleReference,'growth-muted'));
        if(card.hold)details.append(element('p',card.hold));
        const history=[...card.events.filter(event=>event.kind!=='Accepted by simulator').map(event=>({at:event.at,label:event.kind})),...card.responses.map(response=>({
          at:response.at,label:(response.wantsHelp?'Sales help requested':'Welcome / perk signup')+' · '+response.state+' · '+response.market,
        }))].sort((a,b)=>a.at.localeCompare(b.at));
        if(history.length){
          const timeline=element('ul',null,'postcard-history');
          for(const event of history)timeline.append(element('li',timestamp(event.at)+' · '+event.label));
          details.append(timeline);
        }
        if(card.url){
          const proof=element('div',null,'postcard-proof');
          const qr=element('div',null,'postcard-qr');
          const link=element('a','Open welcome proof');
          link.href=card.url;link.target='_blank';link.rel='noopener noreferrer';
          const actions=element('div',null,'workspace-actions');
          actions.append(link);
          proof.append(qr,actions);details.append(proof);
          if(details.open)requestAnimationFrame(()=>showQR(qr,card.url));
          details.addEventListener('toggle',()=>{if(details.open&&!qr.hasChildNodes())showQR(qr,card.url);});
        }
        return details;
      }
      run('list');
      const refreshTimer=setInterval(()=>{
        if(!region.isConnected){clearInterval(refreshTimer);return;}
        if(view==='batches'&&canOpen()&&!document.hidden&&!requestsInFlight&&
          !region.querySelector('[role="dialog"]')&&!region.contains(document.activeElement))run('list');
      },900000);
    }
    return {canOpen,mount};
  }
  const api={create,scoreboardData,mailingProgress};
  if(typeof module==='object')module.exports=api;
  if(typeof window!=='undefined')window.TXTURPostcardCampaigns=api;
})();
