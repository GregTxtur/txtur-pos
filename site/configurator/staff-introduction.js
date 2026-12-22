window.TXTURIntroduction = function (categories, catalog) {
  const trigger = document.querySelector('[data-introduction]');
  if (!trigger) return;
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
    for(const [value,label] of options){const wrap=document.createElement('label'),input=document.createElement('input');input.type='radio';input.name=name;input.value=value;input.checked=value===defaultValue;wrap.append(input,document.createTextNode(label));group.append(wrap);}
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
    setOptions(fields.product,rows.filter(item=>item.family===fields.collection.value).map(item=>[item.path,item.title]),'All products',product);
  }
  const slug=value=>value.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
  function interest() {
    const category=categories.get(fields.category.value)||'',collection=fields.collection.value;
    const product=catalog.find(item=>item.path===fields.product.value);
    const link=product ? new URL(product.path,origin).href : collection ? `${origin}/collections/#${fields.category.value}-${slug(collection)}` : category ? `${origin}/collections/#${fields.category.value}` : `${origin}/`;
    return {category,collection,product:product?.title||'',link};
  }
  function message() {
    const {category,collection,product,link}=interest();
    const first=fields.firstName.value.trim(),last=fields.lastName.value.trim(),title=fields.honorific.value;
    const greeting=last ? (title?`${title} ${last},`:[first,last].filter(Boolean).join(' ')+',') : 'Hello,';
    let subject,paragraphs;
    if(product){subject=`The ${product} we discussed`;paragraphs=['Thank you so much for stopping by TXTUR. It was a pleasure speaking with you.',`I’ve included a link to the ${product} we discussed, where you can explore the available configurations, materials and finishes.`,link,'We take great pride in what we make and appreciate your interest in our furniture.'];}
    else if(collection){subject=`The ${collection} collection at TXTUR`;paragraphs=[`Thank you for visiting TXTUR. I enjoyed our conversation about the ${collection} collection.`,`I've included a link below so you can explore the different pieces and configurations we offer.`,link,'We would be delighted to help you find something that feels right for your home.'];}
    else if(category){subject=`Exploring our ${category} collection`;paragraphs=['Thank you so much for stopping by TXTUR. It was a pleasure speaking with you.',`As we discussed, I've included a link to our ${category} collection for you to explore at your leisure.`,link,'I hope you enjoy discovering a little more of what we make.'];}
    else {subject='Thank you for visiting TXTUR';paragraphs=['Thank you so much for stopping by TXTUR. It was a pleasure speaking with you and sharing a little about what we do.','We take great pride in the furniture we make and always enjoy connecting with people who appreciate it.',link];}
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
    fields.firstName.value=name.slice(0,-1).join(' ');fields.lastName.value=name.at(-1)||'';fields.email.value=context?.customer?.email||'';
    dialog.querySelector('[data-appointment]').hidden=true;updateMessage(true);setBusy(false);dialog.showModal();fields.email.focus();
  };
  function setBusy(value){busy=value;for(const b of form.querySelectorAll('button'))b.disabled=value||finished;}
  trigger.disabled=false;dialog.querySelector('[data-close]').onclick=()=>{if(!busy)dialog.close();};
  form.addEventListener('change',event=>{
    if(event.target===fields.category)updateTree();
    if(event.target===fields.collection)updateTree(fields.collection.value);
    if(event.target.name==='preference')dialog.querySelector('[data-appointment]').hidden=!fields.preference.value;
    if(!['subject','body'].includes(event.target.name))updateMessage();
  });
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
      finished=true;status.textContent=`Sales ID ${opportunity.salesId} · ${mode==='Save'?'Working copy queued for your inbox':'Introduction queued for delayed delivery'}.`;
    }catch(error){status.textContent=error.message;}
    finally{setBusy(false);}
  }
  form.addEventListener('submit',event=>{event.preventDefault();submit('Send');});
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
