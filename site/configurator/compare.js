(() => {
  const trigger=document.querySelector('[data-compare-open]');
  if(!trigger)return;
  const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
  const button=(text,action,className)=>{const node=el('button',text,className);node.type='button';node.onclick=action;return node;};
  const cart=()=>window.TXTURCart;
  const context=()=>cart().comparisonContext();
  const initial=()=>({items:[],id:'CP-'+crypto.randomUUID(),salesId:null,customer:null});
  let state=initial(),owner=null,materialIds,materialCatalog,documentData=null,busy=false;
  const dialog=el('dialog',undefined,'compare-dialog');dialog.setAttribute('aria-label','Product comparisons');
  const header=el('header');header.append(el('h2','Compare'),button('Close',()=>dialog.close()));
  const identity=el('div',undefined,'compare-context'),items=el('div'),status=el('p',undefined,'compare-state');status.setAttribute('role','status');
  const preview=el('div',undefined,'comparison-preview');preview.hidden=true;
  const actions=el('div',undefined,'compare-actions');
  const clear=button('New comparison',()=>{
    if(state.items.length&&!state.saved&&!confirm('Discard this unsaved comparison?'))return;
    state=initial();documentData=null;emailForm.hidden=true;emailAddress.value='';persist();render();
  });
  const previewButton=button('Preview document',()=>run(async()=>{await loadPreview();showPreview();}));
  const save=button('Save to Sales ID',()=>run(saveComparison),'txtur-add-cart');
  const print=button('Print / Save PDF',()=>run(async()=>{await loadPreview();await printDocument();}));
  const emailButton=button('Email PDF',()=>run(openEmail));
  const emailForm=el('form',undefined,'compare-email');emailForm.hidden=true;
  const emailLabel=el('label','Recipient email');
  const emailAddress=el('input');emailAddress.type='email';emailAddress.required=true;emailAddress.autocomplete='email';
  emailLabel.append(emailAddress);
  const draft=el('button','Open email draft');draft.type='submit';
  emailForm.append(emailLabel,draft,el('p','Save the PDF using Print / Save PDF, then attach it to your email draft.'));
  emailForm.addEventListener('submit',event=>{
    event.preventDefault();
    run(async()=>{
      checkContext();
      const recipient=emailAddress.value.trim();
      if(!emailAddress.reportValidity())return;
      const subject='Your TXTUR product and pricing comparison';
      const body='Hello,\n\nPlease find your TXTUR product and pricing comparison attached. Let us know if you have any questions or would like to explore your options further.\n\nThank you,\nTXTUR';
      location.href='mailto:'+encodeURIComponent(recipient).replaceAll('%40','@')+'?subject='+encodeURIComponent(subject)+'&body='+encodeURIComponent(body);
      status.textContent='Attach the saved Compare PDF to your email draft before sending.';
    });
  });
  actions.append(clear,previewButton,print,emailButton,save);
  dialog.append(header,identity,items,actions,emailForm,status,preview);document.body.append(dialog);
  const printRoot=el('div');printRoot.id='comparison-print-root';document.body.append(printRoot);
  const key=()=>`txtur-compare-${owner}`;
  function persist(){if(owner)sessionStorage.setItem(key(),JSON.stringify(state));}
  const customerKey=customer=>customer?.email?.toLowerCase()||customer?.phone||null;
  function assertProject(opportunity){
    if(!state.items.length)return;
    if(state.salesId===opportunity.id)return;
    if(state.salesId&&state.salesId!==opportunity.id)throw Error('Save or start a new comparison before switching Sales IDs.');
    if(state.customer&&state.customer!==customerKey(opportunity))throw Error('Save or clear the current comparison before switching customers.');
  }
  function checkContext(){
    const active=context();if(!active?.ready||!active.staff)throw Error('Sign in to Spec first.');
    if(state.salesId&&active.id&&state.salesId!==active.id)throw Error('The active cart belongs to a different Sales ID. Save or clear it first.');
    if(state.salesId&&active.hasCart&&!active.id&&!active.customer)throw Error('The cart has unassigned items. Save or clear it before reopening this comparison.');
    if(!(active.id&&state.salesId===active.id)&&state.customer&&active.customer&&state.customer!==customerKey(active.customer))throw Error('The active cart belongs to another customer. Save or clear it first.');
    return active;
  }
  function bind(active){
    if(active.id)state.salesId=active.id;
    if(active.customer)state.customer=customerKey(active.customer);
  }
  function modified(){
    // Once saved (or attempted), edits use a new immutable document identity.
    if(state.saved||state.attempted){state.id='CP-'+crypto.randomUUID();delete state.saved;delete state.attempted;}
    documentData=null;persist();preview.hidden=true;paintContext();
  }
  async function request(action,data={}){
    const result=await cart().comparisonRequest(action,data);
    if(!result)throw Error('Sign in to the connected Spec beta first.');
    return result;
  }
  async function run(work){
    if(busy)return;
    busy=true;status.textContent='';setButtons();
    try{await work();}catch(error){status.textContent=error.message;}
    finally{busy=false;setButtons();}
  }
  function setButtons(){
    save.textContent=state.saved?'Saved':'Save to Sales ID';
    for(const node of actions.querySelectorAll('button'))node.disabled=busy;
    for(const node of items.querySelectorAll('button'))node.disabled=busy;
    previewButton.disabled=print.disabled=emailButton.disabled=save.disabled=busy||!state.items.length;
    draft.disabled=busy||!state.items.length;
    if(!state.items.length)emailForm.hidden=true;
    save.disabled=save.disabled||Boolean(state.saved);
  }
  function badge(){
    trigger.querySelector('[data-compare-count]').textContent=state.items.length?`(${state.items.length})`:'';
    trigger.classList.toggle('populated',Boolean(state.items.length));
    trigger.disabled=!owner;
  }
  async function warmCatalog(){
    if(!materialIds){
      const [ids,{materials}]=await Promise.all([fetch('/configurator/material-ids.json').then(response=>response.json()),request('Materials')]);
      materialIds=ids;materialCatalog=new Map(materials.map(swatch=>[swatch.id,swatch]));
    }
  }
  function productName(item){return item.title||documentData?.pages.find(page=>page.product===item.product)?.title||item.product;}
  function paintContext(){
    identity.textContent=state.saved?`Sales ID ${state.saved.salesId} · ${state.saved.title} · Saved comparison`:state.salesId?'Connected to the current Sales record': 'Choose an existing Sales ID when you save.';
  }
  function render(){
    badge();items.replaceChildren();paintContext();
    if(!state.items.length)items.append(el('p','Browse products and choose Add to Compare to begin.'));
    for(const item of state.items){
      const card=el('section',undefined,'compare-item');const text=el('div');const h=el('h3',productName(item));
      const names=el('div',undefined,'compare-material-list');
      const update=()=>{
        names.replaceChildren();
        if(!item.materials.length)names.append(el('p','No materials marked for consideration'));
        for(const [index,id] of item.materials.entries()){
          const material=materialCatalog?.get(id);
          const name=material?`${material.pattern} ${material.color}`:'Considering material';
          const chip=el('span',undefined,'compare-material-chip');
          const remove=button('×',()=>{
            item.materials=item.materials.filter(value=>value!==id);
            modified();update();setButtons();
            const remaining=names.querySelectorAll('button');
            (remaining[Math.min(index,remaining.length-1)]||browse).focus();
          },'compare-material-remove');
          remove.setAttribute('aria-label','Remove '+name+' from '+productName(item));
          remove.title='Remove '+name;
          chip.append(el('span',name),remove);
          names.append(chip);
        }
        browse.textContent=`Materials${item.materials.length?` (${item.materials.length})`:''}`;
      };
      const browse=button('Materials',()=>{});browse.onclick=null;
      if(materialIds)window.TXTURSwatchPicker(browse,()=> 'fabric',(library,swatch)=>{
        const id=materialIds[library]?.[swatch.file];if(!id)return;
        if(item.materials.includes(id))item.materials=item.materials.filter(value=>value!==id);
        else{if(item.materials.length>=40)return;item.materials.push(id);}
        modified();update();setButtons();
      },{multiple:{selected:(library,swatch)=>item.materials.includes(materialIds[library]?.[swatch.file]),count:()=>item.materials.length}});
      update();text.append(h,names);
      const controls=el('div',undefined,'compare-item-actions');controls.append(browse);
      if(item.route)controls.append(button('Configure',()=>{location.assign('/configurator/staff-study.html?product='+encodeURIComponent(item.route));}));
      controls.append(button('Remove',()=>{state.items=state.items.filter(value=>value!==item);modified();render();}));
      card.append(text,controls);items.append(card);
    }
    if(!documentData)preview.hidden=true;setButtons();
  }
  function serverItems(){return state.items.map(({product,route,materials})=>({product,route,materials}));}
  async function loadPreview(){
    checkContext();
    if(!documentData){
      if(state.saved){const response=await request('Open',{id:state.id});documentData=response.comparison.document;}
      else {const response=await request('Preview',{items:serverItems()});documentData=response.document;}
    }
  }
  function showPreview(){window.TXTURComparisonDocument.render(documentData,preview);preview.hidden=false;preview.scrollIntoView({block:'nearest'});}
  async function openEmail(){
    const active=checkContext();
    if(!state.items.length)return;
    let recipient=active.customer?.email||'';
    if(state.salesId){
      const result=await window.TXTURSalesLink.request('get',{id:state.salesId});
      recipient=result.opportunity.email||'';
    }
    emailAddress.value=recipient;
    emailForm.hidden=false;
    emailAddress.focus();
  }
  async function printDocument(){
    await window.TXTURComparisonDocument.print(documentData,printRoot);
  }
  async function saveComparison(){
    const active=checkContext();
    let opportunity;
    if(state.salesId)opportunity=(await window.TXTURSalesLink.request('get',{id:state.salesId})).opportunity;
    else opportunity=await cart().chooseComparison();
    if(!opportunity)throw Error('Choose an existing sales record.');
    assertProject(opportunity);
    if(active.id&&active.id!==opportunity.id||active.customer&&customerKey(active.customer)!==customerKey(opportunity))throw Error('Select the Sales ID associated with the current customer and cart.');
    state.salesId=opportunity.id;state.customer=customerKey(opportunity);state.attempted=true;persist();
    const result=await request('Save',{id:state.id,salesOpportunityId:opportunity.id,items:serverItems()});
    documentData=result.comparison.document;state.saved={salesId:result.opportunity.salesId,title:result.opportunity.title};persist();
    cart().attachComparison(result.opportunity);render();showPreview();status.textContent='Saved to Thread · '+result.opportunity.salesId;
  }
  async function loadSaved(id){
    const result=await request('Open',{id});
    if(state.items.length&&state.id!==id&&!state.saved)throw Error('Start a new comparison before opening another saved comparison.');
    const active=checkContext();
    if(active.id&&active.id!==result.opportunity.id||active.customer&&customerKey(active.customer)!==customerKey(result.opportunity)||active.hasCart&&!active.id&&!active.customer)throw Error('Save or clear your current cart before opening this comparison.');
    state={id,items:result.comparison.items.map((item,index)=>({...item,title:result.comparison.document.pages[index].title})),salesId:result.opportunity.id,customer:customerKey(result.opportunity),saved:{salesId:result.opportunity.salesId,title:result.opportunity.title}};
    documentData=result.comparison.document;emailForm.hidden=true;emailAddress.value='';persist();
    if(!result.opportunity.archivedStatus)cart().attachComparison(result.opportunity);
    render();showPreview();
  }
  async function staffReady(){
    const active=context();if(!active?.staff)return;
    if(owner!==active.staff.id){
      emailForm.hidden=true;emailAddress.value='';
      owner=active.staff.id;state=initial();documentData=null;
      try{state=JSON.parse(sessionStorage.getItem(key()))||state;}catch{}
      // Reopened saved documents always use their persisted price snapshot.
      if(state.saved){try{const result=await request('Open',{id:state.id});documentData=result.comparison.document;}catch(error){status.textContent=error.message;}}
    }
    try{await warmCatalog();}catch(error){status.textContent=error.message;}
    render();
    const incoming=new URLSearchParams(location.search).get('comparison');
    if(incoming){dialog.showModal();await run(()=>loadSaved(incoming));}
  }
  function staffChanged(){persist();emailForm.hidden=true;emailAddress.value='';owner=null;state=initial();documentData=null;dialog.close();render();}
  trigger.onclick=()=>{render();if(!dialog.open)dialog.showModal();};
  window.TXTURCompare={
    supports:product=>Boolean(product.fabric&&!product.shopHidden&&!product.tableVariants&&!product.tableSizes&&!product.seatStyles&&!product.chaiseExtensions&&!product.skuHold),
    assertProject,staffChanged,
    add(product,route){
      if(!dialog.open)dialog.showModal();
      run(async()=>{
        const active=checkContext();bind(active);await warmCatalog();
        if(state.items.some(item=>item.product===product)){status.textContent='This product is already in Compare.';return;}
        const item={product,route,materials:[]};
        const {document}=await request('Preview',{items:[item]});
        item.title=document.pages[0].title;item.route=document.pages[0].route||route;
        state.items.push(item);modified();render();status.textContent='Added to Compare';
      });
    },
  };
  document.addEventListener('txtur:staff-authenticated',staffReady);
  if(window.TXTURStaffAuthenticated)staffReady();
  else render();
})();
