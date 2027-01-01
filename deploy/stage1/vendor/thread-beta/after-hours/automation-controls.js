(() => {
  // Administrator switches for automation that changes live records. The server decides what may be turned on.
  async function mount(root,{element,button}){
    function orderStatus(main,orders){
      if(orders.missing===null)main.append(element('small','The live Airtable key is not installed yet.'));
      else if(orders.missing.length){
        main.append(element('small','Airtable still needs:'));
        const needs=element('ul');for(const item of orders.missing)needs.append(element('li',item));main.append(needs);
      }else main.append(element('small',`Airtable is ready. ${orders.entered} entered, ${orders.skipped} skipped.`));
      if(orders.attention.length)main.append(element('p','Needs attention: '+orders.attention.join(', ')));
    }
    const card=element('section',null,'growth-card admin-card');
    card.append(element('h3','Live automation'),element('p','Turn a feature on only after its testing is complete. Locked features need an approved server installation first.','growth-muted'));
    const list=element('div'),notice=element('p',null,'growth-muted');notice.setAttribute('role','status');
    card.append(list,notice);root.append(card);
    async function draw(action='automationControls',fields={}){
      notice.textContent='Loading…';
      try{
        const {controls,orders,vendorRequests=[]}=await window.TXTURSalesLink.request(action,fields);
        list.replaceChildren();notice.textContent='';
        for(const control of controls){
          const row=element('article',null,'purchasing-entry'),main=element('div'),side=element('div',null,'purchasing-entry-meta');
          main.append(element('strong',control.title),element('p',control.detail));
          if(control.changedBy)main.append(element('small',`Last changed by ${control.changedBy} on ${new Date(control.changedAt).toLocaleString()}`));
          if(control.name==='airtableOrders'&&orders)orderStatus(main,orders);
          if(control.name==='vendorEmails')for(const item of vendorRequests)main.append(element('small',`${item.vendor} · ${item.tus.join(', ')} · ${item.status}${item.reason?' · '+item.reason:''}`));
          side.append(element('span',control.enabled?'On':control.permitted?'Off':'Locked','purchasing-badge '+(control.enabled?'accepted':'pending')));
          if(control.enabled)side.append(button('Turn off',()=>draw('automationControlSave',{name:control.name,enabled:false})));
          else if(control.permitted)side.append(button('Turn on',()=>{
            if(window.confirm(`${control.title}?\n\n${control.detail}\n\nConfirm that testing is complete. This affects live records.`))draw('automationControlSave',{name:control.name,enabled:true,confirmed:true});
          }));
          row.append(main,side);list.append(row);
        }
      }catch(error){notice.textContent=error.message;}
    }
    await draw();
  }
  window.TXTURAutomationControls={mount};
})();
