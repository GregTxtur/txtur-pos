(() => {
  const vendors=['Crypton','Burch','Carroll Leather','Moore & Giles'];
  const preview=()=> (location.protocol==='file:'||['localhost','127.0.0.1'].includes(location.hostname))&&window.threadPurchasingReview;
  const email=/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
  const dateLabel=value=>value ? new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'}).format(new Date(value+'T00:00:00Z')) : '—';
  function initialSettings(){
    return {deliveryDays:21,subjectTag:'[TXTUR PO]',folder:'Material Purchasing',sender:'',reviewRecipient:'paola@txtur.com',billingRecipient:'ap@txtur.com',receivingAddress:'',pickupRecipient:'chris@txtur.com',purchaseCc:['nick@txtur.com','ap@txtur.com','paola@txtur.com'],paymentRecipients:['adam@txtur.com','ap@txtur.com'],paymentCc:['nick@txtur.com'],reviewCc:[],
      vendors:Object.fromEntries(vendors.map(name=>[name,{primary:'',alternates:[]}]))};
  }
  function create({element,button}){
    let pane='Queue',settings=null,requests=[],reviewNotifications=[],pickups=[],documents=[],loading=false,feedback='',selectedVendor='Crypton';
    const storage='txtur-purchasing-review-settings';
    const isReview=Boolean(preview());
    function canOpen(){return isReview||Boolean(window.TXTUROutlookMail?.centralAdmin);}
    function loadPreview(){
      settings={...initialSettings(),...structuredClone(preview()?.settings||{})};
      try{const saved=JSON.parse(localStorage.getItem(storage)||'null');if(saved)settings={...initialSettings(),...saved};}catch{}
      requests=structuredClone(preview()?.requests||[]);
    }
    if(isReview)loadPreview();
    async function load(){
      if(isReview)return;
      if(!canOpen())throw Error('Administrator access is required.');
      const response=await window.TXTURSalesLink.request('purchasingSettings');
      settings=response.settings;requests=response.requests||[];
      reviewNotifications=response.reviewNotifications||[];pickups=response.pickups||[];documents=response.documents||[];
    }
    function control(name,value,type='text'){
      const label=element('label',name),input=element('input');input.type=type;input.value=value??'';
      label.append(input);return {label,input};
    }
    function section(title){const card=element('section',null,'growth-card purchasing-card');card.append(element('h3',title));return card;}
    function switcher(render){
      const nav=element('div',null,'workspace-switcher');nav.setAttribute('aria-label','Purchasing sections');
      for(const name of ['Queue','Controls','Test message']){
        const b=button(name,()=>{pane=name;feedback='';render();});b.setAttribute('aria-pressed',String(pane===name));nav.append(b);
      }
      return nav;
    }
    const statusClass=status=>status==='Review'?'review':status==='PO Accepted (Auto)'?'accepted':status==='PO Sent (Auto)'?'sent':'pending';
    function queue(render){
      const root=element('div',null,'purchasing-stack');
      const counts=element('div',null,'purchasing-stats');
      for(const [label,status] of [['Pending dispatch','Pending'],['Awaiting reply','PO Sent (Auto)'],['Accepted','PO Accepted (Auto)'],['Reserved','Reserved'],['Needs review','Review']]){
        const tile=element('section',null,'growth-card purchasing-stat');
        tile.append(element('span',label),element('strong',String(requests.filter(item=>item.status===status).length)));counts.append(tile);
      }
      root.append(counts);
      const list=section(isReview?'Rehearsal purchase requests':'Purchase requests');
      if(!requests.length)list.append(element('p',isReview?'No test requests yet.':'No hosted fictional purchase requests yet.','growth-muted'));
      for(const item of requests){
        const entry=element('article',null,'purchasing-entry');
        const main=element('div');main.append(element('strong',item.vendor+' · '+item.tu),element('p',item.material+' · '+item.quantity));
        if(item.note)main.append(element('p',item.note,'purchasing-review-note'));
        const meta=element('div',null,'purchasing-entry-meta');
        meta.append(element('span',item.status,'purchasing-badge '+statusClass(item.status)),element('small','Due '+dateLabel(item.due)));
        entry.append(main,meta);list.append(entry);
      }
      if(isReview)list.append(button('Run a confirmation test',()=>{pane='Test message';render();}));
      root.append(list);
      const alerts=section('Material review notifications');
      if(!reviewNotifications.length)alerts.append(element('p','No vendor exceptions awaiting notification.','growth-muted'));
      for(const alert of reviewNotifications){
        const entry=element('article',null,'purchasing-entry'),main=element('div'),meta=element('div',null,'purchasing-entry-meta');
        main.append(element('strong',alert.vendor+' · '+alert.tus.join(', ')),element('p',alert.recipient||'Purchasing review contact'));
        if(alert.reason)main.append(element('p',alert.reason,'purchasing-review-note'));
        meta.append(element('span',alert.status,'purchasing-badge '+(alert.status==='Sent'?'accepted':'review')));
        entry.append(main,meta);alerts.append(entry);
      }
      root.append(alerts);
      const pickupList=section('Reserved material pickups');
      pickupList.append(element('p',settings.pickupRecipient?'Coordinate with '+settings.pickupRecipient:'Set the pickup coordinator in Controls.','growth-muted'));
      for(const item of pickups)pickupList.append(element('p',item.vendor+' · '+item.tu+' · Ready '+dateLabel(item.ready)));
      if(!pickups.length)pickupList.append(element('p','No confirmed pickups.','growth-muted'));
      const docs=section('Invoice review and forwarding');
      for(const item of documents)docs.append(element('p',[item.tus.join(', ')||item.filename,item.status,item.reason].filter(Boolean).join(' · ')));
      if(!documents.length)docs.append(element('p','No matched invoices yet.','growth-muted'));
      root.append(pickupList,docs);return root;
    }
    function controls(render){
      const form=element('form',null,'purchasing-stack');
      const policy=section('Purchasing policy'),fields=element('div',null,'purchasing-form-grid');
      const deadline=control('Delivery deadline (calendar days)',settings.deliveryDays,'number');
      deadline.input.min=1;deadline.input.max=90;deadline.input.step=1;deadline.input.required=true;
      const trigger=control('Overdue review starts','Day '+(settings.deliveryDays+1));trigger.input.readOnly=true;
      deadline.input.oninput=()=>trigger.input.value='Day '+(Number(deadline.input.value)+1);
      fields.append(deadline.label,trigger.label);
      policy.append(fields,element('p','One purchase request per vendor per paid sale. Inventory purchases use the selected TU. New material lines are grouped by material.','growth-muted'));
      form.append(policy);
      const directory=section('Vendor recipients');
      directory.append(element('p','Primary recipients receive the request. Alternate addresses are kept for reference.','growth-muted'));
      const recipientFields={};
      for(const vendor of vendors){
        const row=element('div',null,'purchasing-vendor-row'),heading=element('h4',vendor);
        const primary=control('Primary recipient',settings.vendors[vendor].primary,'email');
        const alternate=control('Alternate recipients (optional)',settings.vendors[vendor].alternates.join(', '));
        row.append(heading,primary.label,alternate.label);directory.append(row);recipientFields[vendor]={primary,alternate};
      }
      form.append(directory);
      const routing=section('Email routing'),routingGrid=element('div',null,'purchasing-form-grid');
      const routeFields={};
      for(const [key,label,type] of [['sender','Purchasing sender mailbox','email'],['reviewRecipient','Purchasing review contact','email'],['billingRecipient','Accounts payable email','email'],['pickupRecipient','Pickup coordinator (Chris)','email'],['subjectTag','Purchase request subject tag','text'],['folder','Outlook folder','text']]){
        const field=control(label,settings[key],type);routeFields[key]=field.input;routingGrid.append(field.label);
      }
      const listFields={};
      for(const [key,label] of [['purchaseCc','Purchase request CC'],['reviewCc','Additional material review CC'],['paymentRecipients','Payment exception recipients'],['paymentCc','Payment exception CC']]){const field=control(label,(settings[key]||[]).join(', '));listFields[key]=field.input;routingGrid.append(field.label);}
      const receiving=element('label','Plant receiving address'),address=element('textarea');address.rows=2;address.value=settings.receivingAddress;receiving.append(address);routingGrid.append(receiving);
      routing.append(routingGrid,element('p','Vendor exceptions are routed to the purchasing review contact with the affected TUs and original correspondence. Routine confirmations update Airtable.','growth-muted'));
      const diagnostics=element('div',null,'workspace-actions');
      const diagnosticStatus=element('p',isReview?'Mailbox checks will run against the hosted server application.':'Check the existing service mailbox before testing a send.','growth-muted');
      diagnosticStatus.setAttribute('role','status');
      async function mailCheck(action,control){
        if(isReview)return;
        control.disabled=true;diagnosticStatus.textContent='Checking Microsoft…';
        try{
          const {mailboxTest:result}=await window.TXTURSalesLink.request(action);
          diagnosticStatus.textContent=[result.mailbox||'No mailbox configured','Inbox: '+result.read,'Test send: '+result.send,result.detail].filter(Boolean).join(' · ');
        }catch(error){diagnosticStatus.textContent=error.message;}
        finally{control.disabled=false;}
      }
      const check=button('Check mailbox access',event=>mailCheck('purchasingMailCheck',event.currentTarget));
      const test=button('Send internal test to me',event=>mailCheck('purchasingMailTest',event.currentTarget));
      check.disabled=test.disabled=isReview;
      diagnostics.append(check,test);routing.append(diagnostics,diagnosticStatus);form.append(routing);
      const actions=element('div',null,'workspace-actions');const save=element('button','Save controls','staff-primary');save.type='submit';
      const message=element('span',feedback,'growth-muted');message.setAttribute('role','status');actions.append(save,message);form.append(actions);
      form.onsubmit=async event=>{
        event.preventDefault();
        if(!form.reportValidity())return;
        const next={deliveryDays:Number(deadline.input.value),receivingAddress:address.value.trim(),vendors:{}};
        for(const [key,input] of Object.entries(routeFields))next[key]=input.value.trim();
        for(const [key,input] of Object.entries(listFields))next[key]=input.value.split(',').map(x=>x.trim()).filter(Boolean);
        for(const [vendor,{primary,alternate}] of Object.entries(recipientFields)){
          const primaryAddress=primary.input.value.trim();
          const alternates=alternate.input.value.split(',').map(x=>x.trim()).filter(Boolean);
          if((primaryAddress&&!email.test(primaryAddress))||alternates.some(x=>!email.test(x))||new Set([primaryAddress,...alternates].map(x=>x.toLowerCase())).size!==alternates.length+1){
            message.textContent='Check '+vendor+' email addresses.';return;
          }
          next.vendors[vendor]={primary:primaryAddress,alternates};
        }
        save.disabled=true;
        try{
          if(isReview){localStorage.setItem(storage,JSON.stringify(next));settings=next;feedback='Review controls saved on this device.';}
          else {const response=await window.TXTURSalesLink.request('purchasingSettingsSave',{settings:next});settings=response.settings;feedback='Purchasing controls saved.';}
          message.textContent=feedback;
        }catch(error){message.textContent=error.message;}
        finally{save.disabled=false;}
      };
      return form;
    }
    function testMessage(render){
      const root=element('div',null,'purchasing-stack'),card=section('Purchase request preview');
      const vendorField=element('label','Vendor'),selector=element('select');
      for(const vendor of vendors){const option=element('option',vendor);option.value=vendor;selector.append(option);}
      selector.value=selectedVendor;selector.onchange=()=>{selectedVendor=selector.value;render();};vendorField.append(selector);card.append(vendorField);
      const pickup=['Crypton','Moore & Giles'].includes(selectedVendor);
      const materials=selectedVendor==='Crypton'?[{tu:'TU1001',material:'Lush Eclipse',qty:'22 yards'},{tu:'TU1002',material:'Badlands Flax',qty:'10 yards'},{tu:'TU1003',material:'Capri Natural',qty:'8 yards'}]:
        [{tu:'TU1004',material:selectedVendor==='Moore & Giles'?'Mont Blanc Caribbean':selectedVendor==='Burch'?'Whisper Bone':'Evolution Java',qty:['Moore & Giles','Carroll Leather'].includes(selectedVendor)?'56 square feet':'18 yards'}];
      const date=new Date('2026-12-23T12:00:00Z');date.setUTCDate(date.getUTCDate()+settings.deliveryDays);const due=date.toISOString().slice(0,10);
      const mail=element('article',null,'purchasing-mail');
      const envelope=element('header');envelope.append(element('strong',settings.subjectTag+' TXTUR material request — '+materials.map(m=>m.tu).join(', ')),
        element('small','To: '+(settings.vendors[selectedVendor].primary||'Recipient not configured')),element('small','From: '+(settings.sender||'Purchasing mailbox pending')));
      mail.append(envelope);
      const body=element('div',null,'purchasing-mail-body');body.append(element('h3','Txtur Uph Order Request for '+selectedVendor),
        element('p',(pickup?'Requested readiness for pickup: ':'Requested arrival at plant: ')+dateLabel(due)),element('p','Please confirm availability below. Reply to this email chain with your invoice or order acknowledgment.'));
      const form=element('form',null,'purchasing-confirm-form'),answers=[];
      for(const material of materials){
        const row=element('section',null,'purchasing-confirm-row');const description=element('div');description.append(element('strong',material.material),element('small',material.tu+' · '+material.qty));
        const tools=element('div',null,'purchasing-confirm-fields'),label=element('label','Availability'),select=element('select');select.required=true;
        for(const [value,text] of [['','Choose availability'],['yes',(pickup?'Reserve for pickup by ':'Available by ')+dateLabel(due)],['later','Delayed / backordered'],['unavailable','Unavailable / discontinued'],['other','Other issue']]){
          const option=element('option',text);option.value=value;select.append(option);
        }
        label.append(select);const ship=control(pickup?'Earliest pickup readiness date':'Estimated ship date','','date');ship.label.hidden=true;
        const note=element('label','Additional details'),notes=element('textarea');notes.rows=2;note.append(notes);note.hidden=true;
        select.onchange=()=>{ship.input.required=select.value==='later'||(pickup&&select.value==='yes');ship.label.hidden=!ship.input.required;note.hidden=!['later','unavailable','other'].includes(select.value);notes.required=select.value==='other';};
        tools.append(label,ship.label,note);row.append(description,tools);form.append(row);answers.push({material,select,ship:ship.input,notes});
      }
      const reference=control('Vendor order reference (optional)','');form.append(reference.label);
      const submit=element('button','Submit test confirmation','staff-primary');submit.type='submit';submit.disabled=!isReview;
      const message=element('p','','growth-muted');message.setAttribute('role','status');
      form.append(submit,message);form.onsubmit=event=>{
        event.preventDefault();if(!isReview||!form.reportValidity())return;
        const outcomes=answers.map(({material,select,ship,notes})=>({vendor:selectedVendor,tu:material.tu,material:material.material,quantity:material.qty,
          status:select.value==='yes'&&(!pickup||ship.value<=due)?(pickup?'Reserved':'PO Accepted (Auto)'):'Review',due,note:select.value==='yes'?'':select.value==='later'?'Delayed; estimated ship '+dateLabel(ship.value)+(notes.value?' · '+notes.value:''):notes.value||'Vendor reports material unavailable.'}));
        requests=requests.filter(item=>!outcomes.some(outcome=>outcome.tu===item.tu));requests.push(...outcomes);
        const count=outcomes.filter(item=>item.status==='Review').length;message.textContent=count?count+' material item(s) flagged for review.':'All materials confirmed on time.';submit.disabled=true;
      };
      body.append(form,element('p','Hold any material that cannot meet the requested date. '+(settings.billingRecipient?'Direct billing questions to '+settings.billingRecipient+'.':'Confirm the accounts payable address before rollout.'),'growth-muted'));
      if(pickup)body.append(element('p','TXTUR will arrange pickup.'));else if(settings.receivingAddress)body.append(element('p','Ship to: '+settings.receivingAddress));
      mail.append(body);card.append(mail,element('p',isReview?'This test simulates the email response inside Thread. No vendor email is sent.':'The interactive Outlook delivery and response receiver require integration before testing live.','growth-muted'));
      root.append(card);return root;
    }
    function mount(target){
      const wrapper=element('div',null,'purchasing-workspace');target.append(wrapper);
      function render(){
        wrapper.replaceChildren();
        const header=element('div',null,'purchasing-page-header');header.append(element('p',isReview?'Purchasing rehearsal':'Purchasing controls','growth-muted'),
          element('span',isReview?'Test mode':'Live dispatch disabled','purchasing-badge pending'));wrapper.append(header,switcher(render));
        if(!settings){
          wrapper.append(element('p',loading?'Loading purchasing settings…':feedback||'Purchasing settings are unavailable.','growth-muted'));
          if(!loading){loading=true;load().then(()=>{loading=false;render();}).catch(error=>{loading=false;feedback=error.message;if(wrapper.isConnected){wrapper.replaceChildren(header,switcher(render),element('p',feedback,'delivery-error'));}});}
          return;
        }
        wrapper.append(pane==='Controls'?controls(render):pane==='Test message'?testMessage(render):queue(render));
      }
      render();
    }
    return {canOpen,mount};
  }
  window.TXTURPurchasing={create};
})();
