(() => {
  function create({element,button}){
    function canOpen(){
      const address=window.TXTUROutlookMail?.accountAddress?.trim().toLowerCase();
      return Boolean(address&&window.threadCampaignAdmins?.includes(address));
    }
    const scenarios=[['reschedule','Reschedule 9001'],['partial','Partial delivery 9001'],['complete','Complete 9001'],
      ['correction','Correct delivery date 9001'],['cancel','Cancel 9001'],['missingDate','Complete 9005 without date'],
      ['duplicate','Duplicate webhook'],['late','Late webhook'],['missed','Missed webhook · complete 9003']];
    function mount(root){
      const section=element('section',null,'growth-card postcard-section delivery-sandbox');
      const notice=element('p','Loading delivery sandbox…','growth-muted');notice.setAttribute('role','status');
      const body=element('div',null,'delivery-sandbox-body');
      section.append(element('h3','Airtable delivery sandbox'),notice,body);root.append(section);
      if(!canOpen()){notice.textContent='Connect as a Campaigns administrator to review the sandbox.';return;}
      let data;
      async function run(action,scenario,control){
        if(control)control.disabled=true;
        notice.textContent=action==='preview'?'Reading the sandbox snapshot…':'Checking sandbox delivery state…';
        try{
          const result=await window.TXTUROutlookMail.campaignRequest('deliverySandbox',{delivery_action:action,delivery_scenario:scenario});
          if(!section.isConnected)return;
          data=result;
          notice.textContent=action==='preview'?'Read-only snapshot. Review the proposed orders before applying.':
            scenario==='missed'?'Source updated without a notification. Run catch-up or wait for the scheduled check.':'Sandbox state loaded.';
          render();
        }catch(error){notice.textContent=error.message;}
        finally{if(control)control.disabled=false;}
      }
      function action(label,name,scenario){return button(label,event=>run(name,scenario,event.currentTarget));}
      function ordersTable(rows){
        const wrap=element('div',null,'delivery-table-wrap');const table=element('table',null,'delivery-table');
        const head=element('thead');const headers=element('tr');
        for(const label of ['Order','Delivery status','Scheduled','Actual delivery','Reconnect','Due'])headers.append(element('th',label));
        head.append(headers);table.append(head);
        const tbody=element('tbody');
        for(const row of rows){
          const tr=element('tr');
          for(const value of ['#'+row.order,row.status||'—',row.scheduled_at?new Date(row.scheduled_at).toLocaleString():row.scheduled_date||'—',row.actual_date||'—',row.reconnect_state||'—',row.reconnect_due||'—'])tr.append(element('td',value));
          tbody.append(tr);
        }
        table.append(tbody);wrap.append(table);return wrap;
      }
      function render(){
        body.replaceChildren();
        const scope=element('p',data.environment+' · '+(data.applied?'Baseline applied':'Awaiting baseline approval'),'growth-muted');
        const sync=element('p','Last successful sync: '+(data.lastSuccessfulSync?new Date(data.lastSuccessfulSync.endsWith('Z')||/[+-]\d\d:\d\d$/.test(data.lastSuccessfulSync)?data.lastSuccessfulSync:data.lastSuccessfulSync+'Z').toLocaleString():'None'));
        body.append(scope,sync,element('p','Reconnect timing: '+data.reconnectMonths+' month(s) after confirmed delivery.','growth-muted'));
        if(data.lastError){const error=element('p',data.lastError,'delivery-error');error.setAttribute('role','alert');body.append(error);}
        const controls=element('div',null,'workspace-actions');controls.append(action('Preview source records','preview'),action('Refresh status','status'));
        if(data.applied)controls.append(action('Run catch-up sync','catchup'));
        body.append(controls);
        if(data.preview){
          const proposal=element('section',null,'growth-card postcard-section');
          proposal.append(element('h3','Read-only proposed changes'),ordersTable(data.preview.orders));
          for(const issue of data.preview.review)proposal.append(element('p',(issue.order?'#'+issue.order+' · ':'')+issue.reason,'growth-muted'));
          proposal.append(action('Apply sandbox snapshot','apply'));body.append(proposal);
        }
        body.append(element('h3','Existing fictional orders'),ordersTable(data.orders));
        if(data.applied&&data.environment==='Fictional sandbox'){
          const test=element('section',null,'growth-card postcard-section');test.append(element('h3','Test a delivery event'));
          const choices=element('div',null,'workspace-actions delivery-test-actions');
          for(const [key,label] of scenarios)choices.append(action(label,'scenario',key));
          test.append(choices);body.append(test);
        }
        const review=element('details',null,'growth-card postcard-section');review.append(element('summary','Delivery exceptions · '+data.review.length));
        for(const issue of data.review)review.append(element('p',(issue.order?'#'+issue.order+' · ':'')+issue.reason));body.append(review);
        const activity=element('details',null,'growth-card postcard-section');activity.append(element('summary','Delivery activity · '+data.audit.length));
        for(const item of data.audit){
          const row=element('div',null,'postcard-activity');
          row.append(element('strong','#'+item.order+' · '+item.source),element('p',
            [item.before.status||'Unchanged','→',item.after.status,item.after.scheduled_at?'Scheduled '+new Date(item.after.scheduled_at).toLocaleString():item.after.scheduled_date?'Scheduled '+item.after.scheduled_date:'',item.after.actual_date?'Delivered '+item.after.actual_date:'',item.after.reconnect_due?'Reconnect '+item.after.reconnect_due:''].filter(Boolean).join(' ')));
          for(const key of ['scheduled_date','scheduled_at','actual_date','reconnect_due'])if(item.before[key]&&item.before[key]!==item.after[key])row.append(element('small',key.replaceAll('_',' ')+' changed from '+item.before[key]));
          if(item.after.review_reason)row.append(element('p',item.after.review_reason,'growth-muted'));
          activity.append(row);
        }
        body.append(activity);
      }
      run('status');
    }
    return {canOpen,mount};
  }
  window.TXTURDeliverySandbox={create};
})();
