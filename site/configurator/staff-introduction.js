window.TXTURIntroduction = function (categories, catalog) {
  const trigger = document.querySelector('[data-introduction]');
  if (!trigger) return;
  const dialog = document.createElement('dialog');
  dialog.className = 'staff-introduction';
  dialog.setAttribute('aria-labelledby','staff-introduction-title');
  dialog.innerHTML = `<header><h2 id="staff-introduction-title">Introduction Email</h2><button type="button" data-close>Close</button></header>
    <p data-recipient></p>
    <form class="staff-custom-form">
      <div class="staff-introduction-context">
      <fieldset><legend>Interests</legend>
        <label>Category<select name="category"></select></label>
        <label>Family<select name="family"></select></label>
        <label>Product<select name="product"></select></label>
      </fieldset>
      <label>Next Step<select name="next">
        <option value="browse">Browse options</option>
        <option value="dimensions">Share room dimensions</option>
        <option value="showroom">Visit the showroom</option>
        <option value="reply">Reply with questions</option>
      </select></label>
      </div>
      <label>Cc (optional)<select name="cc"><option value="">No one</option></select></label>
      <label>Sales title<input name="salesTitle" maxlength="160" required></label>
      <label>Subject<input name="subject" maxlength="150" required></label>
      <label>Message<textarea name="message" rows="8" maxlength="3000" required></textarea></label>
      <button type="button" data-reset-message>Use Suggested Message</button>
      <details><summary>Staff Notes</summary><label>Internal notes<textarea name="notes" rows="3" maxlength="3000"></textarea></label></details>
      <div class="staff-introduction-actions">
        <button type="button" data-save>Save Draft</button>
        <button type="submit" class="txtur-add-cart">Preview Email</button>
      </div>
    </form>
    <section data-preview hidden aria-labelledby="staff-introduction-preview-title">
      <article class="staff-introduction-email"><h3 id="staff-introduction-preview-title" data-subject></h3><p data-addresses></p><p data-message></p></article>
      <div class="staff-introduction-actions"><button type="button" data-edit>Edit</button><a data-email>Open Email Draft</a></div>
    </section>
    <p role="status"></p>`;
  document.body.append(dialog);
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const preview = dialog.querySelector('[data-preview]');
  const status = dialog.querySelector('[role="status"]');
  const origin = 'https://www.txtur.com';
  const defaultSubject = 'Great meeting you at TXTUR';
  let context, draftKey, suggested;
  const nextStep = {
    browse:'If anything catches your eye, reply and I can help you narrow it down.',
    dimensions:'If you have room dimensions handy, reply with them and I can help you work through the fit.',
    showroom:'If you’d like to see the materials in person, reply and we can plan a showroom visit.',
    reply:'If you have any questions, just reply here and I’ll be happy to help.',
  };
  function setOptions(select, choices, placeholder, value) {
    select.replaceChildren(new Option(placeholder,''),...choices.map(([key,label])=>new Option(label,key)));
    select.value = choices.some(([key])=>key===value) ? value : '';
    select.closest('label').hidden = choices.length === 0;
  }
  function updateTree(family = fields.family.value, product = fields.product.value) {
    const category = catalog.filter(item=>item.category===fields.category.value);
    const families = [...new Set(category.map(item=>item.family))];
    setOptions(fields.family,families.map(name=>[name,name]),'Keep it broad',family);
    const products = category.filter(item=>item.family===fields.family.value);
    setOptions(fields.product,products.map(item=>[item.path,item.title]),'All products in this family',product);
  }
  function proposedMessage() {
    const person = context.customer?.name?.trim().split(/\s+/)[0];
    const category = categories.get(fields.category.value);
    const family = fields.family.value;
    const product = catalog.find(item=>item.path===fields.product.value);
    const links = product ? [product] : family
      ? catalog.filter(item=>item.category===fields.category.value && item.family===family).slice(0,3) : [];
    const browsing = links.length ? links.map(({title,path})=>`${title}: ${new URL(path,origin)}`).join('\n')
      : category ? `Browse ${category}: ${origin}/collections/#${encodeURIComponent(fields.category.value)}`
      : `Browse the collection: ${origin}/collections/`;
    return [person ? `Hi ${person},` : 'Hi there,',
      'It was great meeting you at TXTUR. Here are a few places to pick up where we left off.',
      browsing,nextStep[fields.next.value],`Best,\n${context.rep?.name || 'TXTUR'}`].join('\n\n');
  }
  function updateMessage() {
    const canReplace = fields.message.value === suggested;
    suggested = proposedMessage();
    if (canReplace) fields.message.value = suggested;
  }
  const showPreview = show => { form.hidden = show; preview.hidden = !show; };
  trigger.addEventListener('click', async () => {
    context = window.TXTURCart.introductionContext();
    status.textContent = '';
    const email = context.customer?.email;
    dialog.querySelector('[data-recipient]').textContent = email
      ? `To ${context.customer.name || email}${context.customer.name ? ' · '+email : ''}`
      : 'Add a customer with an email address to prepare an introduction.';
    form.hidden = !email;
    preview.hidden = true;
    if (email) {
      draftKey = 'txtur-introduction:' + (context.rep?.email || 'local') + ':' + email.toLowerCase();
      let saved;
      try { saved = JSON.parse(localStorage.getItem(draftKey)); } catch {}
      form.reset();
      setOptions(fields.category,[...categories],'Choose a category',saved?.category);
      updateTree(saved?.family ?? '',saved?.product ?? '');
      if (Object.hasOwn(nextStep,saved?.next)) fields.next.value = saved.next;
      suggested = proposedMessage();
      fields.salesTitle.value = saved?.salesTitle || (context.customer.name ? context.customer.name+' · Introduction' : 'Furniture introduction');
      fields.subject.value = saved?.subject ?? defaultSubject;
      fields.message.value = saved?.message ?? suggested;
      fields.notes.value = saved?.notes ?? '';
      fields.cc.replaceChildren(new Option('No one',''));
      fields.cc.disabled = true;
      const openedContext = context;
      window.TXTURCart.salesEmailRecipients(email).then(recipients => {
        if (context !== openedContext) return;
        for (const {name,email:address} of recipients) fields.cc.add(new Option(name || address,address));
        fields.cc.value = recipients.some(({email:address}) => address === saved?.cc) ? saved.cc : '';
        fields.cc.disabled = false;
      }).catch(() => {
        if (context === openedContext) status.textContent = 'Sales contacts are unavailable. You can still prepare the email.';
      });
    }
    dialog.showModal();
  });
  trigger.disabled = !window.TXTURCart?.introductionContext;
  dialog.querySelector('[data-close]').addEventListener('click',() => dialog.close());
  fields.category.addEventListener('change',()=>{updateTree('','');updateMessage();});
  fields.family.addEventListener('change',()=>{updateTree(fields.family.value,'');updateMessage();});
  fields.product.addEventListener('change',updateMessage);
  fields.next.addEventListener('change',updateMessage);
  dialog.querySelector('[data-reset-message]').addEventListener('click',()=>{fields.message.value=suggested;});
  dialog.querySelector('[data-save]').addEventListener('click',()=>{
    try {
      localStorage.setItem(draftKey,JSON.stringify(Object.fromEntries(new FormData(form))));
      status.textContent = 'Draft saved on this device.';
    } catch {
      status.textContent = 'The draft could not be saved on this device.';
    }
  });
  form.addEventListener('submit',event=>{
    event.preventDefault();
    const {customer} = context;
    const cc = fields.cc.disabled ? '' : fields.cc.value;
    dialog.querySelector('[data-addresses]').textContent = `To ${customer.email}${cc ? ' · Cc '+cc : ''}`;
    dialog.querySelector('[data-subject]').textContent = fields.subject.value;
    dialog.querySelector('[data-message]').textContent = fields.message.value;
    const query = [cc && `cc=${encodeURIComponent(cc)}`,
      `subject=${encodeURIComponent(fields.subject.value)}`,`body=${encodeURIComponent(fields.message.value)}`].filter(Boolean);
    dialog.querySelector('[data-email]').href = `mailto:${encodeURIComponent(customer.email).replaceAll('%40','@')}?${query.join('&')}`;
    status.textContent = '';
    showPreview(true);
    dialog.querySelector('[data-edit]').focus();
  });
  const recordIntroduction=window.TXTURCart?.recordSalesIntroduction;
  if(recordIntroduction){
    const action=document.createElement('button');
    action.type='button';action.textContent='Record sent introduction in Sales';
    const result=document.createElement('p');result.setAttribute('role','status');
    dialog.querySelector('[data-preview]').append(action,result);
    const attempts=new Map();
    action.onclick=async()=>{
      const customer=context?.customer;
      if(!customer?.email)return;
      const title=fields.salesTitle.value.trim();
      if(!title){result.textContent='Enter a Sales title.';return;}
      const key=draftKey+':sales-record:'+title.toLowerCase();
      let id=attempts.get(key);
      try{id=id||localStorage.getItem(key);}catch{}
      if(!id){
        id='SALE-'+crypto.randomUUID();
        attempts.set(key,id);
        try{localStorage.setItem(key,id);}catch{}
      }
      action.disabled=true;
      try{
        const {opportunity}=await recordIntroduction({id,email:customer.email,customer:customer.name||'',
          phone:customer.phone||'',shopifyId:customer.shopifyId||'',title});
        result.textContent='Recorded Sales ID '+opportunity.salesId+' · '+opportunity.title;
      }catch(error){result.textContent=error.message;}
      finally{action.disabled=false;}
    };
  }
  dialog.querySelector('[data-edit]').addEventListener('click',()=>{showPreview(false);fields.message.focus();});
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
