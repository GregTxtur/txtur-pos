window.TXTURIntroduction = function (categories, catalog) {
  const trigger = document.querySelector('[data-introduction]');
  if (!trigger || trigger.dataset.introductionReady) return;
  trigger.dataset.introductionReady='true';
  // Block is configured as a custom sectional; its public collection is listed under sofas.
  if(categories.has('sectionals')&&!catalog.some(item=>item.category==='sectionals'&&item.family==='Block'))catalog=[...catalog,{category:'sectionals',family:'Block',title:'',path:'',collectionLink:'/collections/#sofas-block'}];
  const dialog = document.createElement('dialog');
  dialog.className = 'staff-introduction';
  dialog.setAttribute('aria-labelledby','staff-introduction-title');
  dialog.innerHTML = `<header><h2 id="staff-introduction-title">Introduction</h2><button type="button" data-close>Close</button></header>
    <form class="staff-custom-form">
      <div class="intro-name"><label>Title (optional)<select name="honorific"><option value="">—</option><option>Mr.</option><option>Ms.</option><option>Mrs.</option><option>Miss</option><option>Dr.</option><option>Mx.</option></select></label>
      <label>First name (optional)<input name="firstName" autocomplete="given-name" maxlength="100"></label><label>Last name (optional)<input name="lastName" autocomplete="family-name" maxlength="100"></label></div>
      <label>Email<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
      <div class="staff-introduction-context"><fieldset><legend>Interests</legend><label>Category<select name="category"></select></label><label>Collection<select name="collection"></select></label><label>Product<select name="product"></select></label></fieldset></div>
      <fieldset class="intro-choice"><legend>Interested in an appointment? (optional)</legend><div data-choice="preference"></div></fieldset>
      <details data-appointment hidden><summary>Add day, time or address (optional)</summary><div class="intro-name"><label>Preferred day<input type="date" name="preferredDate"></label><label>Time window<select name="preferredWindow"><option value="">Flexible</option><option>Morning</option><option>Afternoon</option><option>Evening</option></select></label></div><label>Address<textarea name="address" maxlength="500" rows="2"></textarea></label></details>
      <fieldset class="intro-choice"><legend>Project scope (optional)</legend><div data-choice="scope"></div></fieldset>
      <details><summary>Add a short note (optional)</summary><label>Internal note<textarea name="note" rows="2" maxlength="1000"></textarea></label></details>
      <label>Subject<input name="subject" maxlength="150" required></label><label>Message<textarea name="body" rows="10" maxlength="6000" required></textarea></label>
      <button type="button" data-reset-message>Use suggested message</button>
      <div class="staff-introduction-actions"><button type="button" data-save>Save</button><button type="submit" class="txtur-add-cart">Send</button></div>
      <p class="intro-send-note">Save sends a working copy to your inbox. Send schedules the customer email for 30 minutes from now.</p>
    </form><p role="status"></p>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form'), fields = form.elements, status = dialog.querySelector('[role="status"]');
  const origin = 'https://www.txtur.com';
  let context, identity, suggested, busy = false, finished = false;
  const source = window.TXTURCart;
  function choices(name, options, defaultValue='') {
    const group=dialog.querySelector(`[data-choice="${name}"]`);
    for(const [value,label] of options){const wrap=document.createElement('label'),input=document.createElement('input');input.type='radio';input.name=name;input.value=value;input.defaultChecked=input.checked=value===defaultValue;wrap.append(input,document.createTextNode(label));group.append(wrap);}
  }
  choices('preference',[['','None yet'],['Showroom','Showroom'],['Remote','Remote'],['In-home','In-home']]);
  choices('scope',[['','Unspecified'],['single_piece','A single piece'],['one_room','One room'],['several_rooms','Several rooms'],['entire_home','Entire home'],['exploring','Still exploring']]);
  function setOptions(select, choices, placeholder, selected='') {
    select.replaceChildren(new Option(placeholder,''), ...choices.map(([key,label])=>new Option(label,key)));
    select.value = choices.some(([key])=>key===selected) ? selected : '';
    select.disabled=!choices.length;
  }
  function updateTree(collection='',product='') {
    const rows=catalog.filter(item=>item.category===fields.category.value);
    const families=[...new Set(rows.map(item=>item.family))];
    setOptions(fields.collection,families.map(name=>[name,name]),'All collections',collection);
    setOptions(fields.product,rows.filter(item=>item.family===fields.collection.value&&item.path&&item.title).map(item=>[item.path,item.title]),'All products',product);
  }
  const slug=value=>value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  function interest() {
    const category=categories.get(fields.category.value)||'',collection=fields.collection.value;
    const product=fields.product.value?catalog.find(item=>item.path===fields.product.value&&item.category===fields.category.value&&item.family===fields.collection.value):null;
    const match=catalog.find(item=>item.category===fields.category.value&&item.family===collection&&item.collectionLink);
    const link=product ? new URL(product.path,origin).href : collection ? (match?new URL(match.collectionLink,origin).href:`${origin}/collections/#${fields.category.value}-${slug(collection)}`) : category ? `${origin}/collections/#${fields.category.value}` : `${origin}/`;
    return {category,collection,product:product?.title||'',link};
  }
  function message() {
    const {category,collection,product,link}=interest();
    const first=fields.firstName.value.trim(),last=fields.lastName.value.trim(),title=fields.honorific.value;
    const greeting=last ? (title?`${title} ${last},`:[first,last].filter(Boolean).join(' ')+',') : 'Hello,';
    const paragraphs=['Thank you so much for stopping by TXTUR. It was a pleasure speaking with you.'];
    let subject='Thank you for visiting TXTUR';
    if(product){subject=`The ${product} we discussed`;paragraphs.push(`I've included a link to the ${product} we discussed, where you can explore the available configurations, materials and finishes.`,link);}
    else if(collection){subject=`The ${collection} collection at TXTUR`;paragraphs.push(`I've included a link to our ${collection} collection so you can explore the pieces and configurations we offer.`,link);}
    else if(category){subject=`Exploring ${category} at TXTUR`;paragraphs.push(`I've included a link to our ${category.toLowerCase()} for you to explore at your leisure.`,link);}
    else paragraphs.push('I have included a link to our website so you can explore our furniture at your leisure.',link);
    paragraphs.push('We take great pride in the furniture we make and always enjoy connecting with people who appreciate it.');
    const appointment={Showroom:'We would love to welcome you back to our showroom and spend some time exploring your ideas together. Our sales team will be in touch to coordinate a convenient time for your visit.',Remote:'We would be delighted to explore your ideas with you remotely. Our sales team will be in touch to coordinate a convenient time for your consultation.','In-home':'We would love the opportunity to learn more about your home and what you have in mind. Our sales team will be in touch to discuss your project and coordinate an in-home consultation.'}[fields.preference.value];
    if(appointment)paragraphs.push(appointment);
    return {subject,body:[greeting,...paragraphs,`Warm regards,\n${context?.rep?.name||'TXTUR'}\nTXTUR`].join('\n\n')};
  }
  function updateMessage(force=false) {
    const next=message();
    for(const key of ['subject','body'])if(force||!suggested||fields[key].value===suggested[key])fields[key].value=next[key];
    suggested=next;
  }
  trigger.onclick=()=>{
    context=source?.introductionContext?.();form.reset();status.textContent='';finished=false;identity='SALE-'+crypto.randomUUID();
    setOptions(fields.category,[...categories.entries()],'General');updateTree();
    const name=(context?.customer?.name||'').trim().split(/\s+/).filter(Boolean);
    fields.firstName.value=context?.customer?.firstName??name.slice(0,-1).join(' ');fields.lastName.value=context?.customer?.lastName??name.at(-1)??'';fields.email.value=context?.customer?.email||'';
    dialog.querySelector('[data-appointment]').hidden=true;updateMessage(true);
    // While introduction emails are held, the form only records the lead and gives out the Sales ID.
    const held=context?.emails===false;form.querySelector('[type=submit]').hidden=held;
    dialog.querySelector('.intro-send-note').textContent=held?'Save records the introduction and its Sales ID in Thread. No email is sent.':'Save sends a working copy to your inbox. Send schedules the customer email for 30 minutes from now.';
    setBusy(false);dialog.showModal();fields.email.focus();
  };
  function setBusy(value){busy=value;for(const b of form.querySelectorAll('button'))b.disabled=value||finished;}
  trigger.disabled=false;dialog.querySelector('[data-close]').onclick=()=>{if(!busy)dialog.close();};
  form.addEventListener('change',event=>{
    if(event.target===fields.category)updateTree();
    if(event.target===fields.collection)updateTree(fields.collection.value);
    if(event.target.name==='preference')dialog.querySelector('[data-appointment]').hidden=!fields.preference.value;
    if(!['subject','body'].includes(event.target.name))updateMessage();
  });
  form.addEventListener('input',event=>{if(['honorific','firstName','lastName','email'].includes(event.target.name))updateMessage();});
  dialog.querySelector('[data-reset-message]').onclick=()=>updateMessage(true);
  async function submit(mode){
    if(busy||finished||!form.reportValidity())return;
    if(!context?.rep?.email||!source?.recordSalesIntroduction){status.textContent='Sign in to the connected Spec register first.';return;}
    const pendingKey=`txtur-introduction-pending:${context.rep.email}:${fields.email.value.trim().toLowerCase()}`;
    try{identity=localStorage.getItem(pendingKey)||identity;localStorage.setItem(pendingKey,identity);}catch{}
    setBusy(true);status.textContent='Saving introduction…';
    try{
      const {opportunity}=await source.recordSalesIntroduction({...Object.fromEntries(new FormData(form)),...interest(),id:identity,mode});
      try{localStorage.removeItem(pendingKey);}catch{}
      finished=true;status.textContent=`Sales ID ${opportunity.salesId} · ${context.emails===false?'Introduction saved, no email sent':mode==='Save'?'Working copy queued for your inbox':'Introduction queued for delayed delivery'}.`;
    }catch(error){status.textContent=error.message;}
    finally{setBusy(false);}
  }
  form.addEventListener('submit',event=>{event.preventDefault();submit(context?.emails===false?'Save':'Send');});
  dialog.querySelector('[data-save]').onclick=()=>submit('Save');
};

if (document.currentScript?.hasAttribute('data-load-catalog')) {
  const trigger = document.querySelector('[data-introduction]');
  async function loadIntroduction() {
    trigger.disabled = true;
    try {
      const response = await fetch('/collections/');
      if (!response.ok) throw Error('Catalog unavailable');
      const page = new DOMParser().parseFromString(await response.text(),'text/html');
      const categories = new Map();
      const catalog = [];
      for (const section of page.querySelectorAll('.shop-category')) {
        const category = section.id;
        categories.set(category,section.querySelector('h2').textContent.trim());
        let family = categories.get(category);
        for (const item of section.querySelectorAll('.shop-group-title, a.product-card')) {
          if (item.matches('.shop-group-title')) family = item.textContent.trim();
          else catalog.push({category,family,path:item.getAttribute('href'),title:item.querySelector('h4').textContent.trim()});
        }
      }
      if (!catalog.length) throw Error('Catalog unavailable');
      const staffResponse=await fetch('/configurator/staff-only-products.json');
      if(staffResponse.ok){const staff=await staffResponse.json();catalog.push(...staff.products);}
      window.TXTURIntroduction(categories,catalog);
      trigger.click();
    } catch {
      trigger.textContent = 'Retry Introduction';
      trigger.disabled = false;
      trigger.addEventListener('click',loadIntroduction,{once:true});
    }
  }
  trigger.disabled = false;
  trigger.addEventListener('click',loadIntroduction,{once:true});
}
