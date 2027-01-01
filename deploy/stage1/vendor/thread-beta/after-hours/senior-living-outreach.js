(function(){
  function create({element,button,refresh}){
    const call=(action,fields)=>window.TXTURSalesLink.request(action,fields);
    function panel(data,campaigns){
      const box=element('section',null,'growth-card postcard-section');
      box.append(element('h3','Recipient import and email batches'));
      const status=element('p',null,'growth-muted');status.setAttribute('role','status');
      async function run(action,fields){try{await call(action,fields);refresh();}catch(e){status.textContent=e.message;}}
      const campaign=campaigns.length===1?campaigns[0]:null;
      const importBox=element('details');importBox.append(element('summary','Import recipients'));
      const input=element('textarea'); input.rows=6;input.placeholder='Paste spreadsheet rows with headers: email, name, organization, state, region, sourceUrl, website. Any other column also becomes a variable.';input.setAttribute('aria-label','Paste spreadsheet rows');
      const name=element('input');name.placeholder='New campaign name';name.value='Senior-living digital outreach';name.hidden=Boolean(campaign);
      importBox.append(name,element('p','Copy the header row and recipients from Excel, using the indicated column names.','growth-muted'),input,button('Import recipients',async()=>{
        try{const lines=input.value.trim().split(/\r?\n/);const headers=lines.shift().split('\t').map(s=>s.trim());if(!headers.includes('email'))throw Error('Include the email column.');const rows=lines.filter(Boolean).map(line=>Object.fromEntries(line.split('\t').map((value,i)=>[headers[i],value.trim()])));await run('seniorLivingImport',{campaign:campaign?.id,name:name.value,rows});}catch(e){status.textContent=e.message;}
      }));box.append(importBox);
      for(const c of campaigns){
        const section=element('section',null,'postcard-section');section.append(element('h4',c.name));
        const reserved=new Set((c.batches||[]).flatMap(b=>b.messages.filter(m=>!m.is_test&&m.status!=='Canceled').map(m=>m.recipient_id)));
        const available=c.recipients.filter(r=>!r.suppressed&&!r.doNotContact&&!reserved.has(r.id));
        const editor=element('details',null,'senior-editor');editor.append(element('summary','Email template and new batch'));
        const batchName=element('input');batchName.placeholder='Batch name';const subject=element('input');subject.placeholder='Email subject';
        subject.value=c.template?.subject||'';const body=element('textarea');body.rows=10;body.value=c.template?.body||'';subject.setAttribute('aria-label','Email subject');body.setAttribute('aria-label','Email message');batchName.setAttribute('aria-label','Batch name');body.placeholder='{{greeting}}\n\nMessage to {{operator}}\n\n{{link}}';
        const choices=element('div',null,'senior-choices');const checked=[];for(const r of available){const label=element('label');const checkbox=element('input');checkbox.type='checkbox';checkbox.value=r.id;checked.push(checkbox);label.append(checkbox,document.createTextNode(' '+(r.name||r.email)+' · '+r.organization+' · '+r.geography));choices.append(label);}
        editor.append(batchName,subject,body,element('p','Variables: '+c.variables.map(v=>'{{'+v+'}}').join(', '),'growth-muted'),element('p','Added to every email automatically:','growth-muted'),element('pre',c.footer),button('Save template',()=>run('seniorLivingSaveTemplate',{campaign:c.id,subject:subject.value,body:body.value})),button('Select all available',()=>checked.forEach(c=>c.checked=true)),choices,button('Prepare and review',()=>run('seniorLivingPrepareBatch',{campaign:c.id,name:batchName.value,subject:subject.value,body:body.value,recipients:checked.filter(c=>c.checked).map(c=>c.value)})));section.append(editor);
        for(const batch of c.batches||[]){const details=element('details',null,'postcard-mailpiece');const real=batch.messages.filter(m=>!m.is_test);const draft=real.filter(m=>m.status==='Draft');details.append(element('summary',`${batch.name} · ${real.length} recipients · ${real.filter(m=>m.status==='Sent').length} sent`));
          for(const m of batch.messages){const message=element('details');message.append(element('summary',`${m.recipient} · ${m.status}${m.is_test?' · Test':''}`),element('p',m.subject),element('pre',m.body));if(m.detail)message.append(element('p',m.detail));if(m.status==='Delivery review'){message.append(button('Confirm found in Sent Items',()=>{if(window.confirm('I found this exact message in Sent Items.'))run('seniorLivingReconcileOutreach',{message:m.id,confirmed:true,result:'sent'});}),button('Confirm not sent and retry',()=>{if(window.confirm('I checked Sent Items and confirmed this message was not sent.'))run('seniorLivingReconcileOutreach',{message:m.id,confirmed:true,result:'not-sent'});}));}details.append(message);}
          if(draft.length){details.append(button('Send test to my mailbox',()=>run('seniorLivingTestEmail',{batch:batch.id})),button('Cancel draft batch',()=>{if(window.confirm('Cancel this draft batch?'))run('seniorLivingCancelBatch',{batch:batch.id});}),button(`Approve and send ${draft.length} emails`,()=>{if(window.confirm(`Release ${draft.length} personalized emails from your mailbox?`))run('seniorLivingReleaseBatch',{batch:batch.id,confirmed:true,count:draft.length});}));}section.append(details);}
        box.append(section);
      }
      box.append(status);return box;
    }
    return {panel};
  }
  window.TXTURSeniorLivingOutreach={create};
})();
