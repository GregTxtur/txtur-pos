function configuredProductTitle(title, deep) {
  return deep && typeof title === 'string' && !/\bdeep seat\b/i.test(title) ? title + ', Deep Seat' : title;
}
function normalizeConfiguredLine(line) {
  const deep = line.sectional
    ? line.sectional.system === 'sofa' && line.sectional.layout?.depth === 40
    : line.selections?.depth === 'deep' || line.deepSeat === true ||
      line.details?.some?.(([key,value]) => key === 'Seat depth' && value === 'Deep');
  const title = configuredProductTitle(line.title, deep);
  return title === line.title ? line : {...line,title};
}
const cartLineQuantity = line => line.quantity ?? 1;
const cartLineTotal = line => Math.round(line.amount * 100) * cartLineQuantity(line) / 100;
function saleTotals(lines, discounts = {}, deliveryFee = null) {
  const gross = lines.map(line => Math.round(cartLineTotal(line) * 100));
  const sum = values => values.reduce((total,value) => total + value,0);
  function reduction(rule, base) {
    if (!rule) return 0;
    const {kind,value} = rule;
    if (!['fixed','percent'].includes(kind) || !Number.isFinite(value) || value < 0 ||
        (kind === 'percent' && value > 100)) throw Error('Enter a valid discount. Percentages can be up to 100%.');
    return Math.min(base, Math.round(kind === 'percent' ? base * value / 100 : value * 100));
  }
  const afterLine = gross.map((base,index) => base - reduction(lines[index].discount,base));
  const delivery = Number.isFinite(deliveryFee) ? Math.round(deliveryFee*100) : 0;
  const afterDelivery = delivery - reduction(discounts.delivery,delivery);
  const bases = [...afterLine, discounts.includeDelivery ? afterDelivery : 0];
  const eligible = sum(bases);
  const cartDiscount = reduction(discounts.cart,eligible);
  let cumulative = 0;
  let allocated = 0;
  const net = bases.map(base => {
    cumulative += base;
    const next = eligible ? Math.round(cartDiscount * (cumulative / eligible)) : 0;
    const result = base - (next - allocated);
    allocated = next;
    return result;
  });
  const lineNets = net.slice(0,-1);
  const merchandise = sum(lineNets);
  const deliveryNet = discounts.includeDelivery ? net.at(-1) : afterDelivery;
  return {gross:sum(gross), merchandise, lineNets, deliveryNet,
    merchandiseDiscount:sum(gross)-merchandise, deliveryDiscount:delivery-deliveryNet};
}

function cartQuantityField(value, accessibleName = 'Quantity') {
  const label = document.createElement('label');
  label.className = 'txtur-quantity';
  label.textContent = 'Quantity';
  const input = document.createElement('input');
  input.type = 'number';
  input.inputMode = 'numeric';
  input.min = '1';
  input.max = '999';
  input.step = '1';
  input.required = true;
  input.value = value;
  input.setAttribute('aria-label', accessibleName);
  label.append(input);
  return {label,input};
}

function studyVirginiaTax(lines, sellingLocation, deliveryState, discounts, deliveryFee) {
  if (deliveryState && deliveryState !== 'VA') return {amount:0, rate:0, outOfState:true};
  const rate = {richmond:0.06, roanoke:0.053}[sellingLocation];
  if (!Number.isFinite(rate)) return null;
  return {amount:Math.round(saleTotals(lines,discounts,deliveryFee).merchandise * rate) / 100, rate};
}

function restoreShowroomTag(href) {
  const target = new URL(href);
  if (!/^\/collections\/[a-z0-9-]+\/$/.test(target.searchParams.get('product') || '')) return null;
  const configuration = target.searchParams.get('showroomConfig');
  if (!configuration || configuration.length > 4096 ||
      new URLSearchParams(configuration).get('showroom') !== '1') return null;
  target.hash = configuration;
  return target;
}

if (typeof module === 'object' && module.exports) module.exports = {studyVirginiaTax,saleTotals,configuredProductTitle,normalizeConfiguredLine,restoreShowroomTag};

if (typeof document !== 'undefined') (() => {
  const header = document.querySelector('.header-row');
  if (!header) return;
  const staff = document.body.hasAttribute('data-staff-register');
  if (staff) {
    const restored = restoreShowroomTag(location.href);
    if (restored && restored.href !== location.href) history.replaceState(history.state, '', restored.href);
  }
  const hostedRegister = document.body.hasAttribute('data-staff-hosted');
  const previewOnly = document.body.hasAttribute('data-preview-only') && !hostedRegister;
  const study = document.body.hasAttribute('data-staff-study');
  const oldLanPreview = study && location.port === '60446';
  const lanDemo = oldLanPreview || (study && location.port === '60448');
  const connectedStudy = lanDemo || (study && (hostedRegister || location.protocol === 'https:' || ['127.0.0.1', 'localhost'].includes(location.hostname) && ['60445', '60456', '60526', '60623', '60727'].includes(location.port)));
  if (lanDemo) {
    const banner = document.querySelector('.staff-preview-note');
    if (banner) {
      banner.hidden=false;banner.textContent = 'Wi-Fi test register · Shopify payments unavailable';
      if (oldLanPreview) {
        const updated = new URL(location.href);
        updated.port = '60448';
        const link = document.createElement('a');
        link.href = updated.href;
        link.textContent = 'Open updated delivery preview';
        banner.append(' · ',link);
      }
    }
  }
  let localStaff;
  let persistQuote;
  let saveDraftButton;
  let savePdfButton;
  let payNowButton;
  let quoteRequirement;
  let showCustomerForm;
  let discountsButton;
  let clearCartButton;
  let refreshCustomerLabel, scheduleCartSync, applyPlannerProject, selectCustomerProject, newCustomerSale, resumeSavedQuote;
  let localStaffSession = sessionStorage.getItem('txtur-quote-staff') || '';
  let introductionEmails = true;
  let localQuote;
  try { localQuote = JSON.parse(sessionStorage.getItem('txtur-active-quote')); } catch {}
  function setLocalQuote(record) {
    localQuote = record ? {number:record.number,revision:record.revision,showroom:record.cart.sellingLocation} : null;
    if (record) {
      sessionStorage.setItem('txtur-active-quote', JSON.stringify(localQuote));
      if (['roanoke','richmond'].includes(localQuote.showroom)) {
        sellingLocation.value = localQuote.showroom;
        sessionStorage.setItem('txtur-study-selling-location',localQuote.showroom);
      }
    }
    else sessionStorage.removeItem('txtur-active-quote');
  }
  const customerKey = study ? 'txtur-study-customer' : 'txtur-staff-customer';
  const key = study ? 'txtur-study-cart' : staff ? 'txtur-staff-cart' : 'txtur-configured-cart';
  let customer;
  try { customer = JSON.parse(sessionStorage.getItem(customerKey)); } catch {}
  let lines = [];
  try { lines = JSON.parse(localStorage.getItem(key) || '[]').map(normalizeConfiguredLine); } catch {}
  const discountsKey = key + '-discounts';
  let discounts = {};
  if (connectedStudy) {
    try { discounts = JSON.parse(localStorage.getItem(discountsKey)) || {}; } catch {}
  }
  const currentTotals = () => saleTotals(lines,discounts,mode() === 'delivery' ? quote?.fee : null);
  const money = new Intl.NumberFormat('en-US', {style:'currency', currency:'USD'});
  const reviewSale = document.querySelector('[data-staff-review]');
  const trigger = reviewSale ? null : document.createElement('button');
  if (trigger) {
    trigger.className = 'txtur-cart-trigger';
    trigger.type = 'button';
    trigger.title = 'Cart';
    trigger.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 3h2.5l2.1 11.2h12.1l2-7.2H5.3"/><circle cx="8.3" cy="19.5" r="1.15"/><circle cx="17.4" cy="19.5" r="1.15"/></svg><span class="txtur-cart-count" aria-hidden="true" hidden></span>';
    header.querySelector('.search-toggle')?.before(trigger);
    if (!trigger.isConnected) header.append(trigger);
  }
  const count = trigger?.querySelector('.txtur-cart-count');
  const dialog = document.createElement('dialog');
  dialog.className = 'txtur-cart';
  dialog.setAttribute('aria-labelledby', 'txtur-cart-title');
  dialog.innerHTML = `<header><h2 id="txtur-cart-title">Your Cart</h2><button type="button" data-close>Close</button></header>
    <ul></ul><p data-total></p><fieldset class="txtur-fulfillment"><legend>Pickup or delivery</legend>
      <div class="txtur-fulfillment-options">
        <label><input type="radio" name="fulfillment" value="pickup" checked>Roanoke Warehouse Pickup</label>
        <label><input type="radio" name="fulfillment" value="delivery">Delivery &amp; Installation</label>
      </div>
      <form data-address hidden>
        <label>Street address<input name="street" autocomplete="shipping address-line1" required></label>
        <label>City<input name="city" autocomplete="shipping address-level2" required></label>
        <label>State<select name="state" autocomplete="shipping address-level1" required>
          <option value="">Select state</option>
        </select></label>
        <label>ZIP code<input name="zip" autocomplete="shipping postal-code" inputmode="numeric" pattern="[0-9]{5}" maxlength="5" required></label>
        <button type="submit">${study ? 'Confirm delivery address' : 'Check delivery fee'}</button>
      </form>
      <p data-fee aria-live="polite"></p>
      <label data-contact hidden>Email for your quote<input type="email" autocomplete="email"></label>
    </fieldset><div class="txtur-cart-actions"><small>Shopify calculates merchandise tax at checkout.</small>
    <p><button type="button" class="txtur-add-cart" data-checkout>Checkout with Shopify</button></p>
    <p class="txtur-checkout-status" role="status"></p></div>`;
  document.body.append(dialog);
  function clearCustomer() {
    customer = null;
    sessionStorage.removeItem(customerKey);
    addressForm.reset();
    resetDelivery();
    refreshCustomerLabel?.();
    scheduleCartSync?.();
  }
  if (staff) {
    const customerDialog = study ? document.createElement('dialog') : null;
    if (customerDialog) {customerDialog.className='txtur-cart staff-customer-dialog';customerDialog.setAttribute('aria-labelledby','staff-customer-title');customerDialog.innerHTML='<header><h2 id="staff-customer-title">Add customer</h2><button type="button" data-close>Close</button></header>';document.body.append(customerDialog);customerDialog.querySelector('[data-close]').onclick=()=>customerDialog.close();}
    const customerPanel = document.createElement('section');
    customerPanel.className = 'txtur-staff-customer';
    customerPanel.innerHTML = `<form>
      <input type="hidden" name="shopifyId"><label>First name<input name="firstName" autocomplete="section-staff given-name" maxlength="60"></label>
      <label>Last name<input name="lastName" autocomplete="section-staff family-name" maxlength="60"></label>
      <label>Email<input name="email" type="email" autocomplete="section-staff email" maxlength="254" required></label>
      <label>Phone<input name="phone" type="tel" autocomplete="section-staff tel" maxlength="40"></label>
      <details class="staff-address"><summary>Shipping address (optional)</summary>
        <label>Street address<input name="street" autocomplete="section-staff shipping address-line1"></label>
        <label>Apartment or suite<input name="unit" autocomplete="section-staff shipping address-line2"></label>
        <label>City<input name="city" autocomplete="section-staff shipping address-level2"></label>
        <label>State<select name="state" autocomplete="section-staff shipping address-level1"></select></label>
        <label>ZIP code<input name="zip" autocomplete="section-staff shipping postal-code" inputmode="numeric" pattern="[0-9]{5}"></label>
      </details>
      <button type="submit" class="txtur-add-cart">Save Customer</button>
      ${connectedStudy ? '<button type="button" data-remove-customer>Remove customer from sale</button>' : ''}
    </form>`;
    customerPanel.hidden = !customerDialog;
    if (customerDialog) customerDialog.append(customerPanel);
    else if (!connectedStudy) dialog.querySelector('header').after(customerPanel);
    const form = customerPanel.querySelector('form');
    const customerButton = document.createElement('button');
    customerButton.type = 'button';
    customerButton.className = 'txtur-staff-trigger';
    if (connectedStudy) {
      const actions = dialog.querySelector('.txtur-cart-actions');
      actions.classList.add('staff-review-footer');
      const tools = document.createElement('div');
      tools.className = 'staff-sale-tools';
      tools.append(customerButton);
      actions.prepend(tools);if(!customerDialog)actions.prepend(customerPanel);
    } else if(!customerDialog)dialog.querySelector('[data-close]').before(customerButton);
    showCustomerForm = () => {
      if (customerDialog) {if(!customerDialog.open)customerButton.click();return;}
      if (customerPanel.hidden) customerButton.click();
      customerPanel.scrollIntoView({block:'nearest'});
    };
    function customerLabel() {
      customerButton.textContent = customer ? (connectedStudy ? 'Edit Customer' : 'Customer · ' + (customer.name || customer.email)) : 'Add Customer';
      const shortcut = document.querySelector('[data-customer-tile] button');
      if (study && shortcut) shortcut.textContent = customer ? 'Edit customer' : 'Add customer';
    }
    refreshCustomerLabel = customerLabel;
    customerLabel();
    form.querySelector('[data-remove-customer]')?.addEventListener('click', () => {
      clearCustomer();selectedProject=null;selectedNewSale=false;
      for (const field of form.elements) if (field.name) field.value = connectedStudy && field.name === 'state' ? 'VA' : '';
      delete form.elements.email.dataset.shopifyEmail;
      form.elements.firstName.focus();
      render();
    });
    customerButton.setAttribute('aria-expanded', 'false');
    let selectedProject=null,selectedNewSale=false;
    customerButton.addEventListener('click', () => {
      if(customerDialog){selectedProject=null;selectedNewSale=false;customerDialog.querySelector('h2').textContent=customer?'Edit customer':'Add customer';for(const field of form.elements)if(field.name)field.value=customer?.[field.name]||(connectedStudy&&field.name==='state'?'VA':'');customerDialog.showModal();customerDialog.querySelector('input[type=search]')?.focus();return;}
      customerPanel.hidden = !customerPanel.hidden;
      customerButton.setAttribute('aria-expanded', String(!customerPanel.hidden));
      if (!customerPanel.hidden) {
        for (const field of form.elements) if (field.name) field.value = customer?.[field.name] || (connectedStudy && field.name === 'state' ? 'VA' : '');
        form.elements.email.focus();
      }
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      const previousCustomer = customer;
      if(selectedProject||selectedNewSale){try{if(selectedProject&&form.elements.email.value.trim().toLowerCase()!==selectedProject.email.toLowerCase())throw Error('The email must match the selected Sales ID.');
        if(selectedProject&&await selectCustomerProject?.(selectedProject)){customerDialog.close();open();return;}
        if(selectedNewSale||(!selectedProject&&previousCustomer?.email&&previousCustomer.email.toLowerCase()!==form.elements.email.value.trim().toLowerCase()))await newCustomerSale?.();
      }catch(error){customerPanel.querySelector('[data-customer-status]').textContent=error.message;return;}}
      const linkedCustomer=customer;
      customer = Object.fromEntries([...new FormData(form)].map(([key,value]) => [key, value.trim()]));
      customer.name = [customer.firstName, customer.lastName].filter(Boolean).join(' ');
      if(selectedProject&&linkedCustomer?.email===customer.email)customer={...linkedCustomer,...customer};
      if (customer.shopifyId && form.elements.email.dataset.shopifyEmail !== customer.email &&
          customer.email !== previousCustomer?.email) delete customer.shopifyId;
      sessionStorage.setItem(customerKey, JSON.stringify(customer));
      for (const field of addressForm.elements) {
        if (field.name && Object.hasOwn(customer, field.name)) field.value = customer[field.name];
      }
      quote = undefined;
      sessionStorage.removeItem(attemptKey);
      sessionStorage.removeItem(draftKey);
      customerLabel();
      if(customerDialog)customerDialog.close();else customerPanel.hidden = true;
      customerButton.setAttribute('aria-expanded', 'false');
      customerButton.focus();
      render();
      scheduleCartSync?.();
    });
    if (study && !lanDemo) {
      const customerSearch = document.createElement('section');
      customerSearch.className = 'staff-customer-search';
      customerSearch.innerHTML = '<h3>Find an existing customer</h3><form role="search"><label for="staff-shopify-search-input">Name, email, phone, project title or Sales ID</label><div class="staff-shopify-search-fields"><input id="staff-shopify-search-input" name="search" type="search" autocomplete="off" minlength="2" required><button type="submit" class="txtur-add-cart">Search</button></div></form><p role="status"></p><ul></ul>';
      customerPanel.prepend(customerSearch);
      const finder = customerSearch.querySelector('form');
      const searchStatus = customerSearch.querySelector('[role=status]');
      const results = customerSearch.querySelector('ul');
      const addressStatus = document.createElement('p');addressStatus.setAttribute('role','status');addressStatus.dataset.customerStatus='';
      const newHeading=document.createElement('h3');newHeading.textContent='Customer details';form.before(newHeading,addressStatus);
      let searchVersion=0;
      customerDialog?.addEventListener('close',()=>{++searchVersion;finder.reset();results.replaceChildren();searchStatus.textContent='';});
      let selectedCustomer;
      const saveAddress = document.createElement('button');
      saveAddress.type = 'button';
      saveAddress.textContent = 'Save as default address in Shopify';
      saveAddress.hidden = true;
      form.querySelector('.staff-address').append(saveAddress);
      saveAddress.addEventListener('click', async () => {
        if (!selectedCustomer || form.elements.email.value !== selectedCustomer.email) {
          addressStatus.textContent = 'Select the Shopify customer again before saving an address.';
          return;
        }
        const address = Object.fromEntries(['street','unit','city','state','zip'].map(name => [name, form.elements[name].value]));
        saveAddress.disabled = true;
        try {
          await post({posLookup:'saveCustomerAddress', session:localStaffSession, customerId:selectedCustomer.id, address});
          addressStatus.textContent = 'New default shipping address saved in Shopify.';
          form.requestSubmit();
        } catch (error) {
          addressStatus.textContent = error.message;
        } finally {
          saveAddress.disabled = false;
        }
      });
      finder.addEventListener('submit', async event => {
        event.preventDefault();
        const version = ++searchVersion;
        const button = finder.querySelector('button');
        button.disabled = true;
        results.replaceChildren();
        searchStatus.textContent = 'Searching customer records…';
        try {
          const query=finder.elements.search.value.trim();
          if(!connectedStudy||!localStaffSession)throw Error('Sign in to the connected register to search Thread and Shopify.');
          const outcomes=await Promise.allSettled([window.TXTURSalesLink.request('search',{query}),query.length>=3?post({posLookup:'customers',session:localStaffSession,search:query}):Promise.resolve({customers:[]}),post({posLookup:'quoteFind',session:localStaffSession,search:query})]);
          if(version!==searchVersion||!customerDialog?.open)return;
          const thread=outcomes[0].status==='fulfilled'?outcomes[0].value.customers||[]:[];
          const shopify=outcomes[1].status==='fulfilled'?outcomes[1].value.customers||[]:[];
          const quotes=outcomes[2].status==='fulfilled'?outcomes[2].value.quotes||[]:[];
          const quoteByProject=new Map();for(const record of quotes)if(record.cart.salesOpportunityId&&!quoteByProject.has(record.cart.salesOpportunityId))quoteByProject.set(record.cart.salesOpportunityId,record);
          const byEmail=new Map(shopify.filter(record=>record.email).map(record=>[record.email.toLowerCase(),record]));
          const merged=thread.map(record=>{const shop=byEmail.get((record.email||'').toLowerCase());if(shop)byEmail.delete(record.email.toLowerCase());const parts=(record.name||'').split(/\s+/);return {...shop,firstName:shop?.firstName||parts[0]||'',lastName:shop?.lastName||parts.slice(1).join(' '),email:record.email||shop?.email||'',phone:record.phone||shop?.phone||'',shopifyId:record.shopifyId||shop?.id,projects:record.projects||[],leads:record.leads||[],archived:record.archived||[],source:'Thread'+(shop?' · Shopify':'')};});
          for(const record of shopify)if(!record.email||byEmail.has(record.email.toLowerCase()))merged.push({...record,shopifyId:record.id,source:'Shopify'});
          const unavailable=outcomes.map((outcome,i)=>outcome.status==='rejected'?['Thread','Shopify','saved quotes'][i]:'').filter(Boolean);
          searchStatus.textContent=(merged.length||quotes.length?'Choose a new sale or continue an existing sales record.':'No matching customers or saved quotes.')+(unavailable.length?' '+unavailable.join(' and ')+' unavailable.':'');
          function selectRecord(record,project=null){
            selectedProject=project;selectedNewSale=!project;selectedCustomer=record.shopifyId?{...record,id:record.shopifyId}:null;
            form.elements.shopifyId.value=record.shopifyId||'';form.elements.email.dataset.shopifyEmail=record.email||'';
            for(const name of ['firstName','lastName','email','phone','street','unit','city','state','zip'])form.elements[name].value=record[name]||'';
            saveAddress.hidden=!selectedCustomer;addressStatus.textContent=project?'Continue '+window.TXTURSalesLink.label(project)+(project.archivedStatus?' · '+project.archivedStatus:''):'New sale for selected customer. Save to continue.';
            form.elements.email.focus();
          }
          for(const record of merged){
            const row=document.createElement('li');const identity=document.createElement('strong');identity.textContent=[record.firstName,record.lastName].filter(Boolean).join(' ')||record.email||'Customer';
            const meta=document.createElement('small');meta.textContent=[record.email,record.phone,record.source].filter(Boolean).join(' · ');row.append(identity,meta);
            const use=document.createElement('button');use.type='button';use.textContent='Start new sale';use.onclick=()=>selectRecord(record);row.append(use);
            for(const project of [...(record.projects||[]),...(record.archived||[]),...(record.leads||[])]){
              const choice=document.createElement('button');choice.type='button';
              const saved=quoteByProject.get(project.id);
              choice.textContent=(project.archivedStatus?'Reopen '+project.archivedStatus+' · ':project.projectId?'Continue · ':'Continue lead · ')+window.TXTURSalesLink.label(project)+(saved?' · Saved cart':'');
              choice.disabled=['Converted'].includes(project.archivedStatus);choice.onclick=()=>selectRecord(record,project);row.append(choice);
            }
            results.append(row);
          }
          const displayed=new Set(merged.flatMap(record=>[...(record.projects||[]),...(record.archived||[]),...(record.leads||[])].map(project=>project.id)));
          const shownQuotes=new Set();
          for(const saved of quotes){const identity=saved.cart.salesOpportunityId||saved.number;if(displayed.has(identity)||shownQuotes.has(identity))continue;shownQuotes.add(identity);const row=document.createElement('li');const choice=document.createElement('button');choice.type='button';choice.textContent='Open saved quote · '+(saved.cart.salesTitle||saved.cart.customer?.name||saved.cart.customer?.email||'Customer')+(saved.cart.salesProjectId?' · Sales ID '+saved.cart.salesProjectId:'');choice.onclick=async()=>{try{if(await resumeSavedQuote?.(saved))customerDialog.close();}catch(error){searchStatus.textContent=error.message;}};row.append(choice);results.append(row);}
        } catch (error) {if(version===searchVersion)searchStatus.textContent=error.message;}
        finally {if(version===searchVersion)button.disabled=false;}
      });
    }
    const staffButton = document.createElement('button');
    staffButton.type = 'button';
    staffButton.className = 'txtur-staff-trigger';
    staffButton.textContent = study ? (customer ? 'Edit customer' : 'Add customer') : 'Add or Edit Customer';
    (document.querySelector('[data-customer-tile]') || header).append(staffButton);
    staffButton.addEventListener('click', () => {if(customerDialog)showCustomerForm();else {open();if(customerPanel.hidden)customerButton.click();}});
  }
  const list = dialog.querySelector('ul');
  const total = dialog.querySelector('[data-total]');
  const checkout = dialog.querySelector('[data-checkout]');
  function quoteEmailField() {
    const label = document.createElement('label');
    label.className = 'staff-quote-email';
    label.textContent = 'Customer email';
    const input = document.createElement('input');
    input.type = 'email';
    input.autocomplete = 'email';
    input.value = customer?.email || '';
    input.addEventListener('input', () => {
      const email = input.validity.valid ? input.value.trim() : '';
      if ((customer?.email || '') !== email) {
        const {shopifyId, ...details} = customer || {};
        customer = {...details,email};
        sessionStorage.setItem(customerKey,JSON.stringify(customer));
        scheduleCartSync?.();
      }
      render();
    });
    label.append(input);
    return label;
  }

  const status = dialog.querySelector('.txtur-checkout-status');
  let busy = false;
  const attemptKey = study ? 'txtur-study-attempt' : staff ? 'txtur-staff-cart-attempt' : 'txtur-checkout-attempt';
  const recovery = new URLSearchParams(location.search).get('retryCheckout');
  const draftKey = study ? 'txtur-study-draft' : staff ? 'txtur-staff-cart-draft' : 'txtur-created-draft';
  const incomingDraft = new URLSearchParams(location.search).get('resumeDraft');
  if (!study && incomingDraft && /^TXTUR-Pilot-[0-9a-f-]{36}$/.test(incomingDraft)) {
    sessionStorage.setItem(draftKey, incomingDraft);
    const clean = new URL(location.href);
    clean.searchParams.delete('resumeDraft');
    history.replaceState(null, '', clean);
  }
  if (recovery === 'canceled') {
    sessionStorage.removeItem(attemptKey);
    const clean = new URL(location.href);
    clean.searchParams.delete('retryCheckout');
    history.replaceState(null, '', clean);
  }
  function attemptId() {
    let id = sessionStorage.getItem(attemptKey);
    if (!id) {
      id = crypto.randomUUID();
      sessionStorage.setItem(attemptKey, id);
    }
    return id;
  }

  const fulfillment = dialog.querySelector('fieldset');
  const addressForm = dialog.querySelector('[data-address]');
  let sellingLocation;
  let locationButtons;
  let sellingTax;
  let saleSummary;
  if (study) {
    const locationGroup = document.createElement('fieldset');
    locationGroup.className = 'txtur-fulfillment staff-showroom';
    locationGroup.innerHTML = '<legend>Selling location</legend><div class="txtur-fulfillment-options staff-showroom-switch"></div>';
    const options = locationGroup.querySelector('div');
    sellingLocation = document.createElement('select');
    sellingLocation.hidden = true;
    sellingLocation.add(new Option('', ''));
    locationButtons = new Map();
    for (const [id, name] of [['roanoke', 'Roanoke Showroom'], ['richmond', 'Richmond Showroom']]) {
      sellingLocation.add(new Option(name, id));
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = name;
      button.addEventListener('click', () => {
        sellingLocation.value = id;
        sellingLocation.dispatchEvent(new Event('change'));
      });
      locationButtons.set(id, button);
      options.append(button);
    }
    const savedShowroom = locationButtons.has(localQuote?.showroom) ? localQuote.showroom : '';
    sellingLocation.value = savedShowroom || sessionStorage.getItem('txtur-study-selling-location') || '';
    sellingLocation.addEventListener('change', () => {
      sessionStorage.setItem('txtur-study-selling-location', sellingLocation.value);
      render();
    });
    sellingTax = document.createElement('p');
    sellingTax.setAttribute('aria-live', 'polite');
    locationGroup.append(sellingLocation);
    fulfillment.before(locationGroup);
    total.after(sellingTax);
    if (connectedStudy) {
      total.hidden = true;
      sellingTax.hidden = true;
      saleSummary = document.createElement('dl');
      saleSummary.className = 'staff-sale-totals';
      saleSummary.setAttribute('aria-label','Sale totals');
      saleSummary.setAttribute('aria-live','polite');
      fulfillment.after(saleSummary);
    }
  }
  const stateNames = [
    ['AL','Alabama'],['AK','Alaska'],['AZ','Arizona'],['AR','Arkansas'],
    ['CA','California'],['CO','Colorado'],['CT','Connecticut'],['DE','Delaware'],
    ['DC','District of Columbia'],['FL','Florida'],['GA','Georgia'],['HI','Hawaii'],
    ['ID','Idaho'],['IL','Illinois'],['IN','Indiana'],['IA','Iowa'],['KS','Kansas'],
    ['KY','Kentucky'],['LA','Louisiana'],['ME','Maine'],['MD','Maryland'],
    ['MA','Massachusetts'],['MI','Michigan'],['MN','Minnesota'],['MS','Mississippi'],
    ['MO','Missouri'],['MT','Montana'],['NE','Nebraska'],['NV','Nevada'],
    ['NH','New Hampshire'],['NJ','New Jersey'],['NM','New Mexico'],['NY','New York'],
    ['NC','North Carolina'],['ND','North Dakota'],['OH','Ohio'],['OK','Oklahoma'],
    ['OR','Oregon'],['PA','Pennsylvania'],['RI','Rhode Island'],['SC','South Carolina'],
    ['SD','South Dakota'],['TN','Tennessee'],['TX','Texas'],['UT','Utah'],['VT','Vermont'],
    ['VA','Virginia'],['WA','Washington'],['WV','West Virginia'],['WI','Wisconsin'],
    ['WY','Wyoming'],
  ];
  addressForm.elements.state.append(...stateNames.map(([code, name]) =>
    new Option(name, code, connectedStudy && code === 'VA', connectedStudy && code === 'VA')));
  if (staff) {
    document.querySelector('.txtur-staff-customer .staff-address select').replaceChildren(
      ...Array.from(addressForm.elements.state.options, option => option.cloneNode(true)));
    for (const field of addressForm.elements) {
      if (field.name && customer?.[field.name]) field.value = customer[field.name];
    }
  }
  const feeText = dialog.querySelector('[data-fee]');
  const contact = dialog.querySelector('[data-contact]');
  const email = contact.querySelector('input');
  let quote;
  let quotePending = false;
  let quoteVersion = 0;
  const mode = () => dialog.querySelector('[name=fulfillment]:checked').value;
  const recalledFulfillment = localQuote?.fulfillment;
  if (connectedStudy && recalledFulfillment?.mode === 'delivery') {
    fulfillment.querySelector('[name=fulfillment][value=delivery]').checked = true;
    for (const [name,value] of Object.entries(recalledFulfillment.address || {})) {
      const field = addressForm.elements.namedItem(name);
      if (field) field.value = value;
    }
    quote = recalledFulfillment.quote;
  }
  function resetDelivery() {
    quoteVersion++;
    quote = undefined;
    quotePending = false;
    sessionStorage.removeItem(attemptKey);
    sessionStorage.removeItem(draftKey);
    status.textContent = '';
    render();
  }
  let customDelivery, customDeliveryAmount, clearCustomDelivery;
  if (connectedStudy) {
    customDelivery = document.createElement('details');
    customDelivery.className = 'staff-custom-delivery';
    customDelivery.innerHTML = `<summary>Custom delivery</summary><form>
      <label>Confirmed delivery charge ($)<input name="fee" type="number" min="0" step="0.01" inputmode="decimal" required></label>
      <div class="staff-sale-actions"><button type="submit">Apply delivery charge</button>
      <button type="button" data-clear-custom-delivery hidden>Remove custom charge</button></div>
    </form>`;
    feeText.after(customDelivery);
    const form = customDelivery.querySelector('form');
    customDeliveryAmount = form.elements.fee;
    clearCustomDelivery = form.querySelector('[data-clear-custom-delivery]');
    customDelivery.addEventListener('toggle', () => {
      if (customDelivery.open) customDeliveryAmount.value = quote?.manual ? quote.fee.toFixed(2) : '';
    });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (busy || mode() !== 'delivery' || !addressForm.reportValidity()) return;
      const fee = customDeliveryAmount.valueAsNumber;
      if (!Number.isFinite(fee) || fee < 0 || !Number.isSafeInteger(Math.round(fee * 100))) return;
      const address = Object.fromEntries(Array.from(new FormData(addressForm), ([key,value]) => [key,value.trim()]));
      const automaticFee = quote?.manual ? quote.automaticFee : quote?.fee;
      quoteVersion++;
      quotePending = false;
      quote = {address,fee,manual:true,automaticFee};
      sessionStorage.removeItem(attemptKey);
      sessionStorage.removeItem(draftKey);
      customDelivery.open = false;
      status.textContent = 'Custom delivery charge applied.';
      render();
    });
    clearCustomDelivery.addEventListener('click', () => {
      const previous = quote;
      if (!previous?.manual || busy) return;
      resetDelivery();
      quote = {address:previous.address,fee:previous.automaticFee ?? null};
      customDelivery.open = false;
      status.textContent = 'Custom delivery charge removed.';
      render();
    });
  }
  for (const option of fulfillment.querySelectorAll('[name=fulfillment]')) {
    option.addEventListener('change', resetDelivery);
  }
  addressForm.addEventListener('input', resetDelivery);
  email.addEventListener('input', render);
  async function post(body) {
    const response = await fetch('/api/checkout', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    });
    const result = await response.json();
    if (result.recoverDraft) sessionStorage.setItem(draftKey, result.recoverDraft);
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  addressForm.addEventListener('submit', async event => {
    event.preventDefault();
    resetDelivery();
    if (oldLanPreview) {
      status.textContent = 'Open the updated Wi-Fi preview to confirm delivery.';
      return;
    }
    if (study && !connectedStudy) {
      quote = {fee:0, address:Object.fromEntries(new FormData(addressForm))};
      render();
      return;
    }
    const version = quoteVersion;
    quotePending = true;
    render();
    try {
      const result = await post({deliveryQuote:Object.fromEntries(new FormData(addressForm)), lookupAttempt:crypto.randomUUID?.()});
      if (version === quoteVersion) quote = result;
    } catch (error) {
      if (version === quoteVersion) status.textContent = error.message;
    } finally {
      if (version === quoteVersion) {
        quotePending = false;
        render();
      }
    }
  });

  function productVisuals(line) {
    const preview = document.createElement('div');
    preview.className = 'txtur-cart-visuals';
    if (line.photo) {
      const url = new URL(line.photo, location.href);
      if (url.origin === location.origin && ['http:', 'https:'].includes(url.protocol)) {
        const photo = document.createElement('img');
        photo.src = url.href;
        photo.alt = '';
        photo.addEventListener('error', () => photo.remove());
        preview.append(photo);
      }
    }
    const diagram = line.diagram;
    if (diagram?.tiles?.length || diagram?.rows?.length) {
      const drawing = document.createElement('div');
      drawing.setAttribute('aria-hidden', 'true');
      if (diagram.tiles?.length) {
        drawing.className = 'txtur-cart-plan';
        drawing.style.aspectRatio = diagram.ratio;
        for (const {arm, bounds} of diagram.tiles) {
          const tile = document.createElement('span');
          tile.className = arm ? 'arm' : '';
          ['left', 'top', 'width', 'height'].forEach((side, index) => {
            tile.style[side] = `${bounds[index]}%`;
          });
          drawing.append(tile);
        }
      } else {
        drawing.className = 'txtur-cart-cushions';
        for (const count of diagram.rows) {
          const row = document.createElement('div');
          for (let index = 0; index < count; index++) row.append(document.createElement('span'));
          drawing.append(row);
        }
      }
      preview.append(drawing);
    }
    return preview;
  }

  function openShowroomTags() {
    const preview = document.createElement('dialog');
    preview.className = 'txtur-print-dialog staff-tag-dialog';
    preview.setAttribute('aria-label', 'Showroom tags');
    preview.innerHTML = `<div class="txtur-print-toolbar">
      <button type="button" data-print>Print / Save PDF</button>
      <button type="button" data-close-tags>Close</button>
    </div><div class="staff-tag-email staff-sale-tools">
      <label>Email PDF to <input type="email" name="recipient" autocomplete="off"></label>
      <button type="button" data-email-tags disabled>Send PDF</button>
      <small>Email delivery is pending the CRM mailbox connection.</small>
    </div><div class="staff-tag-sheets"></div>`;
    preview.querySelector('[name="recipient"]').value = localStaff?.email || '';
    const sheets = preview.querySelector('.staff-tag-sheets');
    const tags = [];
    const tagProducts = new Map();
    const append = (parent, type, value) => {
      const node = document.createElement(type);
      node.textContent = value;
      parent.append(node);
      return node;
    };

    const selectionKeys = {
      Orientation:'orientation', 'Cushion layout':'layout', 'Seat feel':'insert',
      Kickplate:'kickplate', 'Belt color':'belt', 'Seat depth':'depth', 'Chaise extension':'chaiseExtension',
      Tabletop:'top', 'Leg style':'tableLeg', 'Tabletop varnish':'tableVarnish', 'Finish':'finish',
      'Leg shape':'legShape', 'Wood species':'wood',
    };
    function tagDetails(line) {
      const selected = line.selections || {};
      const choices = new Set(line.tagChoices);
      if (!line.tagChoices) {
        for (const [label,key] of Object.entries(selectionKeys)) {
          if (selected[key] !== undefined) choices.add(label);
        }
        if (selected.legWood) choices.add('Wood species');
        if (selected.legFinish && selected.legWood !== 'Walnut') choices.add('Finish');
        if (line.swatch || selected.customUpholstery) {
          choices.add('Upholstery');
          choices.add('Custom upholstery');
        }
      }
      if (line.sectional) {
        for (const label of ['Layout','Run lengths','Seat feel','Upholstery','Swatch','Wood species']) choices.add(label);
        if (line.sectional.system !== 'block') {
          choices.add('Leg shape');
          choices.add('Body depth');
        }
        if (line.sectional.wood !== 'Walnut') choices.add('Finish');
      }
      const sizing = line.tagSizing ?? ({
        '8-foot-block-sofa':'Ask about sizing',
        'sleek-wide-lounge-chair':'Ask about width/depth',
        'block-ottoman-small':'Other sizes available',
        'block-ottoman-medium':'Other sizes available',
        'block-ottoman-large':'Other sizes available',
        'sofa-system-ottoman':'Other sizes available',
        'sofa-system-wide-ottoman':'Other sizes available',
      })[line.product];
      return line.details.map(([label,value]) =>
        [label,value,label === 'Overall dimensions' ? sizing || '' : choices.has(label) ? 'You choose' : '']);
    }
    for (const line of lines) {
      const tag = document.createElement('article');
      tag.className = 'txtur-print-page staff-tag';
      const frame = append(tag, 'div', '');
      frame.className = 'staff-tag-content';
      const content = append(frame, 'div', '');
      const header = append(content, 'header', '');
      append(header, 'h1', line.title);
      append(header, 'p', 'As shown');
      append(header, 'strong', money.format(line.amount));
      const visuals = () => {
        const icons = window.TXTURQuoteVisuals?.(line) ?? productVisuals(line);
        const media = document.createElement('div');
        const photo = icons.querySelector('.staff-quote-photo');
        if (photo) media.append(photo);
        media.append(icons);
        return media;
      };
      content.append(visuals());
      if (line.details.length) {
        append(content, 'h2', 'Configuration');
        const specs = append(content, 'dl', '');
        for (const [label, value, note] of tagDetails(line)) {
          const row = append(specs, 'div', '');
          append(row, 'dt', label);
          const selection = append(row, 'dd', value);
          if (note) {
            row.classList.add('staff-tag-choice-row');
            append(selection, 'small', note).className = 'staff-tag-choice-label';
          }
        }
        if (line.sectional || (line.product && line.details.some(([label]) =>
          ['Upholstery', 'Finish', 'Tabletop', 'Cushion layout'].includes(label)))) {
          append(content, 'p', 'Other configuration options available.').className = 'staff-tag-options-note';
        }
      }
      append(tag, 'footer', 'TXTUR.COM');
      tags.push(tag);
      tagProducts.set(tag,line);
      for (let unit = 1; unit < cartLineQuantity(line); unit++) {
        const copy = tag.cloneNode(true);
        copy.firstElementChild.firstElementChild.children[1].replaceWith(visuals());
        tags.push(copy);
        tagProducts.set(copy,line);
      }
    }

    function paginate() {
      for (let index = 0; index < tags.length; index += 3) {
        const sheet = append(sheets, 'section', '');
        sheet.className = 'staff-tag-sheet';
        for (const tag of tags.slice(index, index + 3)) {
          const slot = append(sheet, 'div', '');
          slot.className = 'staff-tag-slot';
          slot.append(tag);
        }
      }
    }

    preview.querySelector('[data-close-tags]').addEventListener('click', () => preview.close());
    function fitTags() {
      if (!preview.open) return;
      for (const tag of tags) {
        const frame = tag.firstElementChild;
        const content = frame.firstElementChild;
        content.style.zoom = '';
        const height = content.offsetHeight;
        if (height > frame.clientHeight) {
          content.style.zoom = (frame.clientHeight - 1) / height;
        }
      }
    }
    const fitObserver = new ResizeObserver(fitTags);
    for (const tag of tags) {
      fitObserver.observe(tag.firstElementChild);
      fitObserver.observe(tag.firstElementChild.firstElementChild);
    }
    const printButton = preview.querySelector('[data-print]');
    printButton.disabled = true;
    const tagPhotos = new Map();
    const photoPreparation = tags.map(async tag => {
      const image = tag.querySelector('.staff-quote-photo img');
      const prepared = await jpegFor(image,true);
      if (prepared) {
        tagPhotos.set(tag,prepared);
        image.src = prepared;
      }
    });
    const linkPreparation = Promise.all([
      fetch('/configurator/showroom-qr/index.json').then(response => {
        if (!response.ok) throw Error('Showroom tag index could not be loaded.');
        return response.json();
      }),
      import('./showroom-qr/configured-tag.mjs'),
    ]).then(([{paths,products},{tagLinks,qrImage}]) => {
      if (!preview.open) return;
      const posOrigin = document.querySelector('meta[name="txtur-pos-origin"]')?.content || location.origin;
      const websiteOrigin = document.querySelector('meta[name="txtur-website-origin"]')?.content || undefined;
      const missing = new Set();
      for (const [tag,line] of tagProducts) {
        const pathSlug = /^\/collections\/([a-z0-9-]+)\/?$/.exec(line.productPath || '')?.[1];
        const slug = paths[line.productPath] || pathSlug || products[line.product];
        if (!slug) {
          missing.add(line.title);
          continue;
        }
        const footer = tag.lastElementChild;
        const links = tagLinks(slug,line.productPath,line.selections,posOrigin,undefined,websiteOrigin);
        footer.replaceChildren();
        links.forEach((url,index) => {
          const title = index === 0 ? 'Open on Website' : 'Open in POS';
          const link = append(footer,'a','');
          link.href = url.href;
          link.target = '_blank';
          link.rel = 'noopener';
          link.className = 'staff-tag-qr';
          const image = append(link,'img','');
          image.src = qrImage(url);
          image.alt = title + ' · ' + line.title;
          append(link,'span',title);
        });
      }
      if (missing.size) preview.querySelector('.txtur-print-toolbar').append(
        ' Configured QR links unavailable for ' + Array.from(missing).join(', ') + '.',
      );
    }).catch(() => {
      if (preview.open) preview.querySelector('header').append(' Unable to generate the configured QR codes.');
    });
    Promise.all([linkPreparation,...photoPreparation]).finally(() => {
      printButton.disabled = false;
    });
    async function jpegFor(image, trimWhite = false) {
      if (!image) return null;
      try {
        await image.decode();
        const scale = Math.min(1, 650 / Math.max(image.naturalWidth,image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1,Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff';
        context.fillRect(0,0,canvas.width,canvas.height);
        context.drawImage(image,0,0,canvas.width,canvas.height);
        if (trimWhite) {
          const {width,height} = canvas;
          const {data} = context.getImageData(0,0,width,height);
          const isWhite = index => Math.min(data[index],data[index+1],data[index+2]) >= 242;
          if ([0,width-1,(height-1)*width,width*height-1].every(pixel => isWhite(pixel*4))) {
            let left = width, top = height, right = -1, bottom = -1;
            for (let y = 0; y < height; y++) {
              for (let x = 0; x < width; x++) {
                const pixel = (y*width+x)*4;
                if (Math.min(data[pixel],data[pixel+1],data[pixel+2]) >= 222) continue;
                left = Math.min(left,x); right = Math.max(right,x);
                top = Math.min(top,y); bottom = Math.max(bottom,y);
              }
            }
            if (right > left && bottom > top) {
              const pad = Math.ceil(Math.max(right-left,bottom-top)*.09);
              const x = Math.max(0,left-pad), y = Math.max(0,top-pad);
              const crop = document.createElement('canvas');
              crop.width = Math.min(width,right+pad+1)-x;
              crop.height = Math.min(height,bottom+pad+1)-y;
              crop.getContext('2d').drawImage(canvas,x,y,crop.width,crop.height,0,0,crop.width,crop.height);
              return crop.toDataURL('image/jpeg',.9);
            }
          }
        }
        return canvas.toDataURL('image/jpeg',.9);
      } catch {
        return null;
      }
    }
    printButton.addEventListener('click', async () => {
      const pdfWindow = window.open('about:blank','_blank');
      printButton.disabled = true;
      try {
        const {createTagPdf} = await import('./showroom-qr/tag-pdf.mjs');
        const printable = await Promise.all(tags.map(async tag => {
          const line = tagProducts.get(tag);
          const samples = await Promise.all(Array.from(
            tag.querySelectorAll('.staff-quote-visuals figure:not(.staff-quote-photo)'),
          ).map(async figure => ({caption:figure.querySelector('figcaption')?.textContent || '',
            image:await jpegFor(figure.querySelector('img'))})));
          return {
            title:line.title,price:money.format(line.amount),details:tagDetails(line),
            photo:tagPhotos.get(tag),
            samples:samples.filter(sample => sample.image),
            links:Array.from(tag.querySelectorAll('.staff-tag-qr'), link => ({
              url:link.href,name:link.querySelector('span').textContent,
            })),
          };
        }));
        const bytes = await createTagPdf(printable);
        const url = URL.createObjectURL(new Blob([bytes],{type:'application/pdf'}));
        if (pdfWindow) pdfWindow.location.replace(url);
        else {
          const link = document.createElement('a');
          link.href = url;
          link.download = 'TXTUR showroom tags.pdf';
          link.click();
        }
      } catch (error) {
        pdfWindow?.close();
        preview.querySelector('.txtur-print-toolbar').append(' Unable to generate the tag PDF.');
        console.error(error);
      } finally {
        printButton.disabled = false;
      }
    });
    preview.addEventListener('close', () => {
      fitObserver.disconnect();
      preview.remove();
      printTags.focus();
    }, {once:true});
    document.body.append(preview);
    paginate();
    preview.showModal();
    fitTags();
  }

  let printTags;

  function render() {
    if (connectedStudy && localQuote) {
      localQuote.fulfillment = {mode:mode(),address:Object.fromEntries(new FormData(addressForm)),quote};
      sessionStorage.setItem('txtur-active-quote',JSON.stringify(localQuote));
    }
    const pricing = currentTotals();
    const units = lines.reduce((sum,line) => sum + cartLineQuantity(line),0);
    if (trigger) {
      trigger.setAttribute('aria-label', `Cart, ${units} ${units === 1 ? 'item' : 'items'}`);
      count.textContent = units;
      count.hidden = !lines.length;
    }
    if (reviewSale) {
      const label=document.querySelector('[data-compare-open]')?'Cart':'Review sale';
      reviewSale.textContent=lines.length?`${label} · ${money.format(pricing.merchandise/100)}`:label;
    }
    if (printTags) printTags.disabled = !localStaff || !lines.length;
    list.replaceChildren();
    for (const [index, line] of lines.entries()) {
      const item = document.createElement('li');
      const title = document.createElement('strong');
      title.textContent = line.title;
      const specs = document.createElement('p');
      specs.textContent = line.details.map(([label, value]) => `${label}: ${value}`).join(' · ');
      const amount = document.createElement('span');
      amount.textContent = money.format(pricing.lineNets[index]/100);
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.textContent = 'Remove';
      remove.disabled = busy;
      remove.setAttribute('aria-label', `Remove ${line.title}`);
      remove.addEventListener('click', () => {
        lines.splice(index, 1);
        if (!lines.length) discounts = {};
        save();
      });
      const {label:quantityLabel,input:quantity} = cartQuantityField(cartLineQuantity(line), `Quantity for ${line.title}`);
      quantity.disabled = busy;
      quantity.addEventListener('change', () => {
        if (!quantity.checkValidity()) {
          quantity.value = cartLineQuantity(line);
          return;
        }
        lines[index] = {...line,quantity:quantity.valueAsNumber};
        save();
        list.querySelectorAll('.txtur-quantity input')[index]?.focus();
      });
      const actions = document.createElement('div');
      actions.className = 'txtur-cart-line-actions';
      actions.append(quantityLabel,remove);
      if (connectedStudy && window.TXTURQuoteLine) {
        list.classList.add('staff-quote-items');
        remove.className = 'staff-spec-remove';
        list.append(window.TXTURQuoteLine(line,amount.textContent,{staff:true,action:actions}));
        continue;
      }
      const copy = document.createElement('div');
      copy.append(title, specs, amount, actions);
      item.append(productVisuals(line), copy);
      list.append(item);
    }
    total.textContent = lines.length
      ? `Subtotal ${money.format(pricing.merchandise/100)}` + (pricing.merchandiseDiscount ? ` · Merchandise discounts −${money.format(pricing.merchandiseDiscount/100)}` : '')
      : 'Your cart is empty.';
    const delivery = mode() === 'delivery';
    const quoteRequired = delivery && quote?.fee === null;
    const savedDraft = sessionStorage.getItem(draftKey);
    fulfillment.hidden = !lines.length;
    fulfillment.disabled = busy;
    addressForm.hidden = (previewOnly && !study) || !delivery;
    if (customDelivery) {
      customDelivery.hidden = !delivery || !lines.length;
      customDelivery.querySelector('summary').textContent = quote?.manual ? 'Edit custom delivery' : 'Custom delivery';
      for (const field of customDelivery.querySelector('form').elements) field.disabled = busy;
      clearCustomDelivery.hidden = !quote?.manual;
    }
    if (previewOnly) feeText.hidden = true;
    contact.hidden = connectedStudy || !quoteRequired;
    feeText.textContent = delivery
      ? quotePending ? 'Checking your address…' : quoteRequired
        ? 'Delivery requires a quote. The subtotal excludes delivery. Our team aims to follow up within 48 hours.'
        : quote ? `Delivery & installation ${money.format(quote.fee)} · Before tax ${money.format(lines.reduce((sum, line) => sum + cartLineTotal(line), quote.fee))}`
          : 'Enter your address to see your delivery fee.'
      : '';
    feeText.hidden = (previewOnly && !study) || !delivery;
    if (study) {
      feeText.textContent = delivery ? (quotePending ? 'Checking delivery…' : quote
        ? Number.isFinite(quote.fee) && connectedStudy ? 'Delivery & installation ' + money.format(pricing.deliveryNet/100) + (pricing.deliveryDiscount ? ` · Discount −${money.format(pricing.deliveryDiscount/100)}` : '')
          : quote.fee === null ? 'Delivery requires a manual quote for this address.' : 'Delivery fee pending.'
        : 'Enter an address to quote delivery.') : '';
      for (const [id, button] of locationButtons) {
        button.setAttribute('aria-pressed', String(id === sellingLocation.value));
        button.disabled = Boolean(locationButtons.has(localQuote?.showroom) || (localStaff && localStaff.showroom !== 'both'));
      }
      const estimate = lines.length && (!delivery || quote) &&
        studyVirginiaTax(lines, sellingLocation.value, delivery ? quote.address.state : '', discounts, delivery ? quote.fee : null);
      sellingTax.textContent = !lines.length ? '' :
        estimate?.outOfState ? 'Out-of-state delivery tax: $0.00' :
        estimate ? `Estimated Virginia tax (${(estimate.rate * 100).toLocaleString('en-US')}%): ${money.format(estimate.amount)}` :
        'Select a showroom and confirm the delivery address, if applicable, to estimate tax.';
      if (saleSummary) {
        const deliveryKnown = !delivery || Number.isFinite(quote?.fee);
        const state = delivery ? (quote?.address.state || addressForm.elements.state.value) : 'VA';
        const reviewTax = state ? studyVirginiaTax(lines,sellingLocation.value,state,discounts,delivery ? quote?.fee : null) : null;
        const taxKnown = Boolean(reviewTax);
        const complete = deliveryKnown && taxKnown;
        const amount = (pricing.merchandise + pricing.deliveryNet)/100 + (taxKnown ? reviewTax.amount : 0);
        saleSummary.hidden = !lines.length;
        total.hidden = Boolean(lines.length);
        feeText.hidden = delivery && deliveryKnown;
        const taxLabel = reviewTax?.outOfState ? 'Out-of-state delivery tax' : reviewTax?.rate
          ? `Virginia tax (${(reviewTax.rate * 100).toLocaleString('en-US')}%)` : 'Tax';
        const totalLabel = complete ? 'Grand total' : !deliveryKnown && taxKnown
          ? 'Estimated total before delivery' : 'Total before tax' + (!deliveryKnown ? ' and delivery' : '');
        saleSummary.replaceChildren(...[
          ['Merchandise subtotal',money.format(pricing.gross/100)],
          ...(pricing.merchandiseDiscount ? [['Merchandise adjustments','−' + money.format(pricing.merchandiseDiscount/100)]] : []),
          [taxLabel,taxKnown ? money.format(reviewTax.amount) : 'TBD'],
          [quote?.manual ? 'Custom delivery' : 'Delivery & installation',deliveryKnown ? money.format(pricing.deliveryNet/100) : 'TBD'],
          [totalLabel,money.format(amount)],
        ].map(([label,value]) => {
          const row = document.createElement('div');
          const term = document.createElement('dt');
          term.textContent = label;
          const detail = document.createElement('dd');
          detail.textContent = value;
          row.append(term,detail);
          return row;
        }));
      }
      checkout.textContent = connectedStudy ? 'Send Quote' : 'Preview sample invoice';
      quoteRequirement = !lines.length ? 'Add an item to the cart.' :
        !customer?.email ? 'Add a customer with an email address.' :
        !sellingLocation.value ? 'Choose a selling showroom.' :
        delivery && !quote ? 'Confirm the delivery address.' : '';
      checkout.disabled = connectedStudy ? busy || !lines.length : Boolean(quoteRequirement);
      if (connectedStudy) {
        const help = dialog.querySelector('.txtur-cart-actions small');
        help.textContent = customer?.email && quoteRequirement ? quoteRequirement : '';
        help.hidden = !help.textContent;
      }
      if (saveDraftButton) {
        saveDraftButton.disabled = busy || !lines.length;
        saveDraftButton.textContent = 'Save Sale';
      }
      if (savePdfButton) savePdfButton.disabled = busy || !lines.length;
      if (payNowButton) payNowButton.disabled = lanDemo || busy || !lines.length;
      if (discountsButton) discountsButton.disabled = busy || !lines.length;
      if (clearCartButton) clearCartButton.disabled = busy || (!lines.length && !customer);
      return;
    }
    checkout.disabled = previewOnly || busy || !lines.length || (!savedDraft && delivery &&
      (!quote || quotePending || (quoteRequired && (!email.value.trim() || !email.validity.valid))));
    checkout.textContent = previewOnly ? 'Checkout unavailable in phone preview' : savedDraft ? 'Open Shopify Checkout' : quoteRequired
      ? 'Request a Delivery Quote' : 'Continue to Shopify Checkout';
  }
  function save() {
    try {
      localStorage.setItem(key, JSON.stringify(lines));
      if (connectedStudy) localStorage.setItem(discountsKey, JSON.stringify(discounts));
    } catch {}
    status.textContent = '';
    sessionStorage.removeItem(attemptKey);
    sessionStorage.removeItem(draftKey);
    render();
    scheduleCartSync?.();
  }
  function open() { if (!dialog.open) dialog.showModal(); }
  const customTrigger = document.querySelector('[data-staff-custom]');
  if (study && customTrigger) {
    const custom = document.createElement('dialog');
    custom.className = 'txtur-cart';
    custom.setAttribute('aria-labelledby', 'staff-custom-title');
    custom.innerHTML = `<header><h2 id="staff-custom-title">Add custom item</h2>
      <button type="button" data-close>Cancel</button></header>
      <form class="staff-custom-form">
        <label>Description<input name="description" required maxlength="200"></label>
        <label>Price (USD)<input name="price" type="number" min="0" step="0.01" required></label>
        <button type="submit" class="txtur-add-cart">Add to sale</button>
      </form>`;
    document.body.append(custom);
    const form = custom.querySelector('form');
    const description = form.elements.description;
    customTrigger.addEventListener('click', () => custom.showModal());
    custom.querySelector('[data-close]').addEventListener('click', () => custom.close());
    custom.addEventListener('close', () => form.reset());
    description.addEventListener('input', () => description.setCustomValidity(''));
    form.addEventListener('submit', event => {
      event.preventDefault();
      const title = description.value.trim();
      if (!title) {
        description.setCustomValidity('Enter a description.');
        description.reportValidity();
        return;
      }
      const amount = form.elements.price.valueAsNumber;
      if (!Number.isSafeInteger(Math.round(amount * 100))) return;
      custom.close();
      window.TXTURCart.add({title, amount, details:[]});
    });
  }

  trigger?.addEventListener('click', open);
  reviewSale?.addEventListener('click', open);
  if (study) {
    dialog.querySelector('#txtur-cart-title').textContent = 'Review sale';
    dialog.querySelector('.txtur-cart-actions small').textContent = connectedStudy
      ? 'Save and print quotes in TXTUR. Saving a quote does not create a Shopify order.'
      : 'Add a customer, selling location, and item to preview an invoice.';
  }
  if (connectedStudy) {
    const tools = document.createElement('div');
    tools.className = 'staff-location-options';
    tools.innerHTML = '<span data-staff-name></span><button type="button" data-staff-account hidden>Staff</button><button type="button" data-switch>Log out</button><button type="button" data-print-tags>Tag</button><button type="button" data-clear-cart>Clear</button>';
    const staffButton = tools.querySelector('[data-staff-account]');
    const staffName=tools.querySelector('[data-staff-name]');staffName.className='staff-identity';header.append(staffName);
    printTags = tools.querySelector('[data-print-tags]');
    const clearAction=tools.querySelector('[data-clear-cart]');
    const registerActions=document.querySelector('.staff-register-actions');
    if(registerActions){
      const divider=()=>{const node=document.createElement('span');node.className='staff-action-separator';node.setAttribute('aria-hidden','true');return node;};
      clearAction.className='staff-header-action';printTags.className='staff-header-action';
      registerActions.prepend(clearAction,divider(),printTags,divider());
    }
    printTags.addEventListener('click', openShowroomTags);
    const gate = document.createElement('dialog');
    gate.className = 'txtur-cart pos-pin-gate';
    gate.setAttribute('aria-labelledby','pos-pin-title');
    gate.innerHTML = '<form><div class="pos-pin-brand"><img class="pos-pin-wordmark" src="/configurator/spec-wordmark.svg" width="274" height="101" alt="Spec"><p>Furniture Configurator</p></div><h2 id="pos-pin-title">Sign in</h2><div data-bootstrap hidden><label>First name<input name="firstName" maxlength="80"></label><label>Last name<input name="lastName" maxlength="80"></label><label>Company email<input name="email" type="email"></label><label>Showroom<select name="showroom"><option value="roanoke">Roanoke</option><option value="richmond">Richmond</option></select></label></div><label class="pos-pin-field">PIN<input name="pin" type="password" required inputmode="numeric" autocomplete="off" maxlength="12"></label><button class="txtur-add-cart">Sign in</button><p role="status"></p></form>';
    gate.addEventListener('cancel', event => event.preventDefault());
    const staffDialog = document.createElement('dialog');
    staffDialog.className = 'txtur-cart pos-staff-dialog';
    staffDialog.setAttribute('aria-labelledby','pos-staff-title');
    staffDialog.innerHTML = '<header><h2 id="pos-staff-title">Staff</h2><button type="button" data-close>Done</button></header><div class="pos-staff-list"></div><button type="button" data-add-staff>Add staff account</button><form hidden><input type="hidden" name="id"><h3></h3><label>First name<input name="firstName" required maxlength="80"></label><label>Last name<input name="lastName" required maxlength="80"></label><label>Company email<input name="email" required type="email"></label><label>Role<select name="role"><option value="associate">Sales Associate</option><option value="admin">Administrator</option></select></label><label>Showroom Access<select name="showroom"><option value="roanoke">Roanoke</option><option value="richmond">Richmond</option><option value="both">Both Showrooms</option></select></label><label>Four-digit PIN<input name="pin" type="password" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" autocomplete="off"></label><div class="staff-location-options"><button>Save staff account</button><button type="button" data-cancel-edit>Cancel</button></div></form><p role="status"></p>';
    document.body.append(gate,staffDialog);
    const quoteStatus = document.createElement('p');
    quoteStatus.setAttribute('role','status');
    const dashboard = document.createElement('section');
    dashboard.className = 'staff-quote-dashboard';
    dashboard.setAttribute('aria-label','Staff and saved quotes');
    dashboard.append(tools,quoteStatus);
    const registerContext = document.querySelector('.staff-register-context');
    if (registerContext) registerContext.append(dashboard);
    else document.querySelector('.staff-tools').before(dashboard);
    saveDraftButton = document.createElement('button');
    saveDraftButton.type = 'button';
    saveDraftButton.className = 'staff-save-sale';
    savePdfButton = document.createElement('button');
    savePdfButton.type = 'button';
    savePdfButton.className = 'staff-save-pdf';
    savePdfButton.textContent = 'Save PDF';
    savePdfButton.addEventListener('click', () => openQuoteOrCheckout('pdf'));
    const saleActions = document.createElement('div');
    saleActions.className = 'staff-sale-actions staff-review-actions';
    checkout.parentElement.replaceWith(saleActions);
    checkout.classList.add('staff-send-quote');
    payNowButton = document.createElement('button');
    payNowButton.type = 'button';
    payNowButton.className = 'txtur-add-cart staff-pay-now';
    payNowButton.textContent = 'Collect Payment';
    saleActions.append(saveDraftButton,savePdfButton,checkout,payNowButton);
    discountsButton = document.createElement('button');
    discountsButton.type = 'button';
    discountsButton.className = 'staff-discounts-trigger';
    discountsButton.textContent = 'Adjustments';
    const saleTools = dialog.querySelector('.staff-sale-tools');
    saleTools.append(discountsButton);
    saleActions.before(saleTools);
    const discountPanel = document.createElement('dialog');
    discountPanel.className = 'txtur-cart staff-discounts';
    discountPanel.setAttribute('aria-labelledby','staff-discounts-title');
    discountPanel.innerHTML = '<h2 id="staff-discounts-title">Adjustments</h2><form><div data-discount-rows></div><label class="staff-include-delivery"><input type="checkbox" name="includeDelivery"> Include delivery in cart adjustment</label><p role="status"></p><div class="staff-sale-actions"><button type="button" data-cancel>Cancel</button><button class="txtur-add-cart">Apply adjustments</button></div></form>';
    document.body.append(discountPanel);
    const discountForm = discountPanel.querySelector('form');
    function discountRow(title, amount, rule, allowPendingAmount = false) {
      const row = document.createElement('fieldset');
      const legend = document.createElement('legend');
      legend.textContent = title + ' · ' + (Number.isFinite(amount) ? money.format(amount) : 'Fee pending');
      row.innerHTML = '<label>Adjustment type<select><option value="fixed">Dollars</option><option value="percent">Percent</option></select></label><label>Amount<input type="number" min="0" step="0.01" inputmode="decimal" placeholder="0"></label>';
      const kind = row.querySelector('select');
      const value = row.querySelector('input');
      kind.value = rule?.kind || 'fixed';
      value.value = rule?.value ?? '';
      function limit() {
        if (kind.value === 'percent') value.max = '100';
        else if (!allowPendingAmount && Number.isFinite(amount)) value.max = String(amount);
        else value.removeAttribute('max');
      }
      kind.addEventListener('change',limit);
      limit();
      row.prepend(legend);
      discountForm.querySelector('[data-discount-rows]').append(row);
      return () => value.valueAsNumber > 0 ? {kind:kind.value,value:value.valueAsNumber} : undefined;
    }
    let discountInputs;
    let cartInput;
    let deliveryInput;
    discountsButton.addEventListener('click', () => {
      discountForm.querySelector('[data-discount-rows]').replaceChildren();
      discountForm.querySelector('[role=status]').textContent = '';
      discountInputs = lines.map(line => discountRow(line.title,cartLineTotal(line),line.discount));
      const deliveryAvailable = mode() === 'delivery' && Number.isFinite(quote?.fee);
      const merchandise = lines.reduce((sum,line) => sum + cartLineTotal(line),0);
      cartInput = discountRow('Cart adjustment', merchandise, discounts.cart);
      const include = discountForm.elements.includeDelivery;
      include.checked = Boolean(discounts.includeDelivery);
      const updateCartLimit = () => {
        const cartAmount = discountForm.querySelectorAll('fieldset')[lines.length];
        const kind = cartAmount.querySelector('select');
        const value = cartAmount.querySelector('input');
        if (kind.value === 'percent') value.max = '100';
        else if (include.checked && !deliveryAvailable) value.removeAttribute('max');
        else value.max = ((Math.round(merchandise*100) +
          (include.checked ? Math.round(quote.fee*100) : 0))/100).toFixed(2);
      };
      include.onchange = updateCartLimit;
      discountForm.querySelectorAll('fieldset')[lines.length].querySelector('select').addEventListener('change',updateCartLimit);
      updateCartLimit();
      deliveryInput = discountRow('Delivery & installation',deliveryAvailable ? quote.fee : null,discounts.delivery,true);
      discountPanel.showModal();
    });
    discountPanel.querySelector('[data-cancel]').addEventListener('click',()=>discountPanel.close());
    discountForm.addEventListener('submit',event=>{
      event.preventDefault();
      const nextLines = lines.map((line,index)=>({...line,discount:discountInputs[index]()}));
      const nextDiscounts = {cart:cartInput(),delivery:deliveryInput?.(),includeDelivery:discountForm.elements.includeDelivery.checked};
      try {
        saleTotals(nextLines,nextDiscounts,mode() === 'delivery' ? quote?.fee : null);
        lines = nextLines;
        discounts = nextDiscounts;
        save();
        discountPanel.close();
      } catch (error) { discountForm.querySelector('[role=status]').textContent = error.message; }
    });
    const paymentKey = 'txtur-register-payment';
    const ownerKey = 'txtur-register-cart-owner';
    const versionKey = 'txtur-register-cart-version';
    let workVersion=null, cartReady=false, syncTimer;
    let pendingSync=Promise.resolve();
    function workspace() {
      return {cart:quoteCart(),quoteNumber:localQuote?.number,quoteRevision:localQuote?.revision,
        addressInput:Object.fromEntries(new FormData(addressForm))};
    }
    function pushWorkspace(work) {
      clearTimeout(syncTimer);
      const session=localStaffSession;
      const snapshot=JSON.parse(JSON.stringify(work));
      const operation=pendingSync.then(async()=>{
        if(!cartReady||session!==localStaffSession)throw Error('Sign in before saving your cart.');
        const result=await post({posLookup:'quoteWorkSet',session,version:workVersion,work:snapshot});
        workVersion=result.version;
        sessionStorage.setItem(versionKey,workVersion);
      });
      pendingSync=operation.catch(()=>{});
      return operation;
    }
    function activeWorkspace(){return lines.length||customer ? workspace() : null;}
    scheduleCartSync=()=>{
      if(!cartReady||!localStaff)return;
      clearTimeout(syncTimer);
      syncTimer=setTimeout(()=>pushWorkspace(activeWorkspace()).catch(error=>{status.textContent=error.message;}),350);
    };
    dialog.addEventListener('change',()=>scheduleCartSync());
    async function secureRegisterCart() {
      cartReady=false;
      const previous=localStorage.getItem(ownerKey);
      if(previous&&previous!==localStaff.id){
        if(lines.length||customer)localStorage.setItem(ownerKey+'-recovery-'+previous,JSON.stringify(workspace()));
        resetCart(true);
        sessionStorage.removeItem(versionKey);
      }
      const {work,version}=await post({posLookup:'quoteWorkCurrent',session:localStaffSession});
      const localVersion=sessionStorage.getItem(versionKey);
      const recoveryKey=ownerKey+'-recovery-'+localStaff.id;
      const recovery=JSON.parse(localStorage.getItem(recoveryKey)||'null');
      const held=work||(!version&&!lines.length&&!customer ? recovery : null);
      if(!held&&version&&localVersion!==version&&(lines.length||customer)){
        resetCart(true);
      }
      if(held&&(!lines.length&&!customer||localVersion!==version)){
        if(lines.length||customer)localStorage.setItem(recoveryKey,JSON.stringify(workspace()));
        const reference=held.quoteNumber ? {number:held.quoteNumber,revision:held.quoteRevision,
          cart:{sellingLocation:held.cart.sellingLocation}} : null;
        restoreCart(held.cart,reference,held.addressInput);
      }
      if (held?.cart.salesOpportunityId && customer?.email === held.cart.customer?.email) {
        salesId=held.cart.salesOpportunityId;
        sharedCustomerId=held.cart.salesCustomerId||'';sharedProjectId=held.cart.salesProjectId||'';
        linkedEmail=customer.email.toLowerCase();
      }
      workVersion=version;
      if(version)sessionStorage.setItem(versionKey,version);
      else sessionStorage.removeItem(versionKey);
      localStorage.setItem(ownerKey,localStaff.id);
      cartReady=true;
      if(held===recovery&&recovery){
        await pushWorkspace(activeWorkspace());
        localStorage.removeItem(recoveryKey);
      }
    }
    const salesBridge=window.TXTURSalesLink;
    let salesId='',linkedEmail='',sharedCustomerId='',sharedProjectId='',pendingSalesId=salesBridge?.incoming||'';
    let linkedProject=null;
    if(salesBridge)salesBridge.proxy=request=>post({posLookup:'quoteSalesBridge',session:localStaffSession,request});
    function attachProject(opportunity) {
      window.TXTURCompare?.assertProject(opportunity);
      if(!opportunity.projectId)throw Error('Move this lead to Drafting in Thread before creating project work.');
      const sameCustomer=sharedCustomerId===opportunity.customerId||
        Boolean(customer?.email&&customer.email.toLowerCase()===opportunity.email);
      const previous=sameCustomer?customer:null;
      const parts=(opportunity.customer||'').trim().split(/\s+/);
      linkedProject=opportunity;salesId=opportunity.id;linkedEmail=opportunity.email;
      sharedCustomerId=opportunity.customerId;sharedProjectId=opportunity.salesId;pendingSalesId='';
      customer={...previous,...salesBridge.displayCustomer(opportunity),
        ...(previous?.name===opportunity.customer?{}:{firstName:parts[0]||'',lastName:parts.slice(1).join(' ')})};
      if(!sameCustomer){addressForm.reset();resetDelivery();}
      sessionStorage.setItem(customerKey,JSON.stringify(customer));
      refreshCustomerLabel?.();
      projectLabel.textContent=salesBridge.label(opportunity);
      editShared.hidden=false;
    }
    applyPlannerProject=async id=>{pendingSalesId=id;await refreshProject();};
    newCustomerSale=async()=>{
      if(!salesId&&!pendingSalesId&&!localQuote)return;
      if(!confirm('Start a new sale? The current saved project remains in Thread, but unsaved cart changes will be discarded.'))throw Error('Current sale kept.');
      resetCart(true);pendingSalesId='';
    };
    selectCustomerProject=async selected=>{
      const {opportunity:current}=await salesBridge.request('get',{id:selected.id});
      if(current.archivedStatus==='Converted')throw Error('This project has converted to an order. Start a new sale to serve the customer again.');
      const {quote:latest}=await post({posLookup:'quoteLatestForProject',session:localStaffSession,salesOpportunityId:current.id});
      window.TXTURCompare?.assertProject(current);
      if((latest&&lines.length||localQuote||salesId&&salesId!==current.id)&&!confirm('Replace the current cart with this project? Unsaved changes will be discarded.'))throw Error('Current sale kept.');
      let opportunity=current;
      if(current.archivedStatus){if(!confirm('Reopen this '+current.archivedStatus.toLowerCase()+' Sales ID and continue the sale?'))throw Error('Archived project kept.');
        ({opportunity}=await salesBridge.request('reopen',{id:current.id,version:current.version}));}
      if(!opportunity.projectId){if(!confirm('Move this lead to Drafting and continue the sale?'))throw Error('Lead kept.');({opportunity}=await salesBridge.request('promote',{id:opportunity.id,customerId:opportunity.customerId}));}
      if(latest){restoreCart(latest.cart,latest);attachProject(opportunity);save();quoteStatus.textContent='Resumed '+salesBridge.label(opportunity)+' · revision '+latest.revision;return true;}
      if(salesId||localQuote)resetCart(true);
      attachProject(opportunity);save();return false;
    };
    async function refreshProject() {
      const id=pendingSalesId||salesId;
      if(!id)return;
      const {opportunity}=await salesBridge.request('get',{id});
      if(customer?.email && customer.email.toLowerCase()!==opportunity.email &&
          (salesId!==id || customer.email.toLowerCase()!==linkedEmail))
        throw Error('The selected customer belongs to another project.');
      attachProject(opportunity);
    }
    async function emailQuoteCustomer(id) {
      if (!cartReady || !salesBridge) throw Error('Sign in to Spec to open this quote.');
      const staffSession=localStaffSession;
      const {opportunity}=await salesBridge.request('get',{id});
      if (!cartReady || staffSession!==localStaffSession) throw Error('Sign in to Spec to open this quote.');
      const alreadyLinked=salesId===id && customer?.email?.toLowerCase()===opportunity.email;
      const sameCustomer=customer?.email?.toLowerCase()===opportunity.email;
      if (!alreadyLinked && (lines.length || localQuote || (customer && !sameCustomer))) {
        throw Error('Save or clear your current sale, then reopen this email quote.');
      }
      if (!alreadyLinked) {
        if (!customer) {
          customer={name:opportunity.customer || opportunity.email,email:opportunity.email};
          sessionStorage.setItem(customerKey,JSON.stringify(customer));
          refreshCustomerLabel?.();
        }
        attachProject(opportunity);
        save();
        await pushWorkspace(workspace());
      }
      return opportunity;
    }
    dialog.comparisonContext=()=>({id:salesId||pendingSalesId,customer,hasCart:Boolean(lines.length||localQuote),staff:localStaff,ready:cartReady});
    dialog.chooseComparison=async()=>{
      if(!cartReady||!salesBridge)throw Error('Sign in to Spec first.');
      if(salesId||pendingSalesId)return (await salesBridge.request('get',{id:salesId||pendingSalesId})).opportunity;
      const opportunity=await salesBridge.choose({email:customer?.email,customer:customer?.name,existingOnly:true,deferPromotion:true});
      if(customer?.email&&customer.email.toLowerCase()!==opportunity.email)throw Error('Select the sales record belonging to the current customer.');
      if(customer?.phone&&!customer.email&&customer.phone!==opportunity.phone)throw Error('Select the sales record belonging to the current customer.');
      return opportunity;
    };
    dialog.attachComparison=opportunity=>{
      if((salesId||pendingSalesId)&&(salesId||pendingSalesId)!==opportunity.id)throw Error('Save or clear the current sale before changing Sales ID.');
      if(customer?.email&&customer.email.toLowerCase()!==opportunity.email)throw Error('Save or clear the current customer before opening another comparison.');
      if(customer&&!customer.email&&customer.phone!==opportunity.phone)throw Error('Save or clear the current customer before opening another comparison.');
      attachProject(opportunity);save();
    };
    dialog.comparisonRequest=(action,data)=>post({posLookup:'quoteCompare'+action,session:localStaffSession,...data});
    dialog.emailQuoteCustomer=emailQuoteCustomer;
    dialog.syncEmailQuoteCart=()=>pushWorkspace(workspace());
    const projectLabel=document.createElement('span');
    projectLabel.className='shared-project-label';
    const editShared=document.createElement('button');
    editShared.type='button';editShared.textContent='Edit shared customer';editShared.hidden=true;
    const projectControls = document.createElement('div');
    projectControls.className = 'staff-project-controls';
    projectControls.append(projectLabel,editShared);
    saleActions.after(projectControls);
    editShared.onclick=async()=>{
      try{await refreshProject();attachProject(await salesBridge.editCustomer(linkedProject));save();}
      catch(error){status.textContent=error.message;}
    };
    async function selectIncomingSales(){if(pendingSalesId||salesId)await refreshProject();}
    function quoteCart() {
      return {customer,fulfillment:mode(),lines,discounts,sellingLocation:sellingLocation.value,
        ...(salesId&&customer?.email?.toLowerCase()===linkedEmail&&{salesOpportunityId:salesId,salesProjectId:sharedProjectId,salesTitle:linkedProject?.title||'',salesCustomerId:sharedCustomerId}),
        ...(mode() === 'delivery' && {address:quote?.address,deliveryFee:quote?.fee,
          ...(quote?.manual && {manualDelivery:true,automaticDeliveryFee:quote.automaticFee})})};
    }
    persistQuote = async function(requireProject=false) {
      if (!localStaff) throw new Error('Sign in on the register dashboard before saving.');
      if (quoteRequirement) throw new Error(quoteRequirement);
      if (busy) throw new Error('The current draft is still saving.');
      busy = true;
      render();
      try {
        if(requireProject&&salesBridge&&!salesId&&!pendingSalesId){
          const opportunity=await salesBridge.choose({email:customer?.email,customer:customer?.name,
            phone:customer?.phone,shopifyId:customer?.shopifyId,title:customer?.name?'Furniture · '+customer.name:''});
          if(customer?.email&&customer.email.toLowerCase()!==opportunity.email)
            throw Error('Select the project belonging to the customer in this sale.');
          attachProject(opportunity);
        }
        await selectIncomingSales();
        const cart = quoteCart();
        const {quote:record,link,projectSyncError} = await post({posLookup:'quoteSave',session:localStaffSession,
          id:localQuote?.number,revision:localQuote?.revision,cart});
        setLocalQuote(record);
        if(projectSyncError)throw Error('Draft saved. '+projectSyncError+' Save again to retry the project link.');
        return {number:record.cart.salesProjectId ? 'Sales ID '+record.cart.salesProjectId+' · '+(record.cart.salesTitle||'Quote') : record.number.slice(0,11),link};
      } finally {
        busy = false;
        render();
      }
    };
    saveDraftButton.addEventListener('click', async () => {
      if (!customer?.email) { showCustomerForm?.(); return; }
      try { status.textContent = 'Saved in TXTUR · ' + (await persistQuote(true)).number; }
      catch (error) { status.textContent = error.message; }
    });
    const paymentPrompt = document.createElement('dialog');
    paymentPrompt.className = 'txtur-cart staff-payment-prompt';
    paymentPrompt.setAttribute('aria-labelledby','staff-payment-title');
    paymentPrompt.innerHTML = '<h2 id="staff-payment-title">Take payment</h2><p data-payment-total></p><p>Shopify can email a secure checkout link so the customer can pay on their own device.</p><div class="staff-sale-actions"><button type="button" data-cancel>Cancel</button><button type="button" data-continue>Open checkout here</button><button type="button" class="txtur-add-cart" data-send-payment>Send payment link</button></div><p role="status"></p>';
    document.body.append(paymentPrompt);
    const continuePayment = paymentPrompt.querySelector('[data-continue]');
    const cancelPayment = paymentPrompt.querySelector('[data-cancel]');
    const sendPayment = paymentPrompt.querySelector('[data-send-payment]');
    const paymentStatus = paymentPrompt.querySelector('[role=status]');
    paymentPrompt.addEventListener('cancel',event=>{if (continuePayment.disabled) event.preventDefault();});
    cancelPayment.addEventListener('click',()=>paymentPrompt.close());
    payNowButton.addEventListener('click',()=>{
      if (!customer?.email) { showCustomerForm?.(); return; }
      if (quoteRequirement) { status.textContent = quoteRequirement; return; }
      if (!localStaff) { status.textContent = 'Sign in before taking payment.'; return; }
      const delivery = mode() === 'delivery';
      const pricing = currentTotals();
      const tax = studyVirginiaTax(lines,sellingLocation.value,delivery ? quote.address.state : '',discounts,delivery ? quote.fee : null);
      if (!tax || (delivery && !Number.isFinite(quote.fee))) {
        status.textContent = 'Confirm delivery and tax before taking payment.';
        return;
      }
      paymentPrompt.querySelector('[data-payment-total]').textContent =
        'Total due ' + money.format((pricing.merchandise + pricing.deliveryNet)/100 + tax.amount) + ' · ' + customer.email;
      paymentStatus.textContent = '';
      paymentPrompt.showModal();
    });
    async function collectPayment(emailLink) {
      sendPayment.disabled = continuePayment.disabled = cancelPayment.disabled = true;
      paymentStatus.textContent = emailLink ? 'Sending the Shopify payment link…' : 'Opening Shopify payment…';
      try {
        const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(quoteCart())));
        const fingerprint = Array.from(new Uint8Array(bytes),byte=>byte.toString(16).padStart(2,'0')).join('');
        const previous = JSON.parse(sessionStorage.getItem(paymentKey) || 'null');
        let link;
        if (previous && previous.number === localQuote?.number && previous.revision === localQuote.revision &&
            previous.fingerprint === fingerprint) {
          link = previous.link;
        } else {
          ({link} = await persistQuote());
          sessionStorage.setItem(paymentKey,JSON.stringify({...localQuote,link,fingerprint}));
        }
        const payment = await post({posLookup:emailLink ? 'quoteSendPaymentLink' : 'quotePay',link,session:localStaffSession});
        if (emailLink) {
          paymentPrompt.close();
          status.textContent = 'Shopify invoice sent to ' + payment.email + ' · ' + payment.order;
        } else location.assign(payment.url);
      } catch (error) {
        paymentStatus.textContent = error.message;
      } finally {
        sendPayment.disabled = continuePayment.disabled = cancelPayment.disabled = false;
      }
    }
    continuePayment.addEventListener('click',() => collectPayment(false));
    sendPayment.addEventListener('click',() => collectPayment(true));
    function paintStaff() {
      staffName.textContent = localStaff ? `${localStaff.name} · ${localStaff.showroom === 'both' ? 'Both Showrooms' : localStaff.showroom === 'richmond' ? 'Richmond' : 'Roanoke'}` : '';
      staffButton.hidden = centrallyManaged || !localStaff?.admin;
      const savedShowroom = locationButtons.has(localQuote?.showroom) ? localQuote.showroom : '';
      if (savedShowroom) sellingLocation.value = savedShowroom;
      else if (localStaff && localStaff.showroom !== 'both')
        sellingLocation.value = localStaff.showroom;
      if (sellingLocation.value) sessionStorage.setItem('txtur-study-selling-location',sellingLocation.value);
      render();
    }
    const login = gate.querySelector('form');
    const showroomTag = new URLSearchParams(location.search).has('product') &&
      location.hash.startsWith('#showroom=');
    function unlockShowroom() {
      window.TXTURStaffAuthenticated = true;
      document.dispatchEvent(new Event('txtur:staff-authenticated'));
    }
    document.addEventListener('txtur:staff-authenticated',async()=>{
      try{if(pendingSalesId||salesId){await refreshProject();save();status.textContent=salesBridge.label(linkedProject);}}
      catch(error){status.textContent=error.message;}
    });
    let setup = false, centrallyManaged = false;
    async function loadStaff() {
      if (!localStaffSession && !gate.open) gate.showModal();
      try {
        const result = await post({posLookup:'quoteStaffStatus',session:localStaffSession});
        setup = result.setup;centrallyManaged=Boolean(result.managed);introductionEmails=result.introductionEmails!==false;
        localStaff = result.staff;
        if (showroomTag && setup) {
          if (!gate.open) gate.showModal();
          login.querySelector('[role=status]').textContent = 'Staff register setup is required before this link can open.';
          login.querySelector('button').disabled = true;
          return;
        }
        gate.querySelector('[data-bootstrap]').hidden = !setup;
        for (const field of ['firstName','lastName','email']) login.elements[field].required = setup;
        login.elements.pin.pattern = setup ? '[0-9]{4}' : '[0-9]{4}|[0-9]{6,12}';
        login.querySelector('h2').textContent = setup ? 'Create register administrator' : 'Sign in';
        login.querySelector('button').textContent = setup ? 'Create administrator' : 'Sign in';
        if (localStaff) {
          await secureRegisterCart();
          gate.close();
          unlockShowroom();
        } else {
          if (!gate.open) gate.showModal();
          login.elements[setup ? 'firstName' : 'pin'].focus();
        }
        paintStaff();
      } catch (error) {
        if (!gate.open) gate.showModal();
        login.querySelector('[role=status]').textContent = error.message;
      }
    }
    login.addEventListener('submit', async event => {
      event.preventDefault();
      if (showroomTag && setup) return;
      const data = Object.fromEntries(new FormData(login));
      login.elements.pin.value = '';
      try {
        const result = await post({...data,posLookup:setup ? 'quoteStaffAdd' : 'quoteStaffSignIn'});
        localStaff = result.staff;centrallyManaged=Boolean(result.managed);introductionEmails=result.introductionEmails!==false;
        localStaffSession = result.session;
        sessionStorage.setItem('txtur-quote-staff',localStaffSession);
        await secureRegisterCart();
        login.reset();
        login.querySelector('[role=status]').textContent = '';
        gate.close();
        unlockShowroom();
        paintStaff();
      } catch (error) { login.querySelector('[role=status]').textContent = error.message; }
    });
    const staffForm = staffDialog.querySelector('form');
    let staffUsers = [];
    const roster = staffDialog.querySelector('.pos-staff-list');
    const staffStatus = staffDialog.querySelector('[role=status]');
    async function listStaff() {
      const result = await post({posLookup:'quoteStaffList',session:localStaffSession});
      staffUsers = result.users;
      roster.replaceChildren(...staffUsers.map(person => {
        const row = document.createElement('div');
        const summary = document.createElement('div');
        const name = document.createElement('strong');
        name.textContent = person.name;
        const details = document.createElement('small');
        details.textContent = [person.admin ? 'Administrator' : 'Sales Associate',
          person.showroom === 'both' ? 'Both Showrooms' : person.showroom === 'richmond' ? 'Richmond' : 'Roanoke',person.email].filter(Boolean).join(' · ');
        const edit = document.createElement('button');
        edit.type = 'button';
        edit.textContent = 'Edit';
        edit.setAttribute('aria-label','Edit ' + person.name);
        edit.addEventListener('click',() => fillStaff(person.id));
        summary.append(name,details);
        row.append(summary,edit);
        return row;
      }));
    }
    function fillStaff(id = '') {
      const person = staffUsers.find(entry => entry.id === id);
      staffForm.hidden = false;
      staffForm.elements.id.value = id;
      staffStatus.textContent = '';
      staffForm.querySelector('h3').textContent = person ? 'Edit ' + person.name : 'New staff account';
      const [legacyFirst = '', ...legacyLast] = (person?.name || '').split(' ');
      staffForm.elements.firstName.value = person?.firstName || legacyFirst;
      staffForm.elements.lastName.value = person?.lastName || legacyLast.join(' ');
      staffForm.elements.email.value = person?.email || '';
      staffForm.elements.showroom.value = person?.showroom || 'roanoke';
      staffForm.elements.role.value = person?.admin ? 'admin' : 'associate';
      staffForm.elements.pin.value = '';
      staffForm.elements.pin.required = !person;
      staffForm.elements.pin.placeholder = person ? 'Leave blank to keep current PIN' : '';
    }
    staffButton.addEventListener('click', async () => {
      staffDialog.showModal();
      staffForm.hidden = true;
      staffStatus.textContent = '';
      try { await listStaff(); }
      catch (error) { staffStatus.textContent = error.message; }
    });
    staffDialog.querySelector('[data-add-staff]').addEventListener('click',() => fillStaff());
    staffDialog.querySelector('[data-close]').addEventListener('click',() => staffDialog.close());
    staffForm.querySelector('[data-cancel-edit]').addEventListener('click',() => {staffForm.hidden = true;});
    staffForm.addEventListener('submit',async event => {
      event.preventDefault();
      const data = Object.fromEntries(new FormData(staffForm));
      staffForm.elements.pin.value = '';
      try {
        const {staff} = await post({...data,posLookup:'quoteStaffAdd',session:localStaffSession});
        if (staff.id === localStaff.id) {localStaff = staff;paintStaff();}
        await listStaff();
        staffForm.hidden = true;
        staffStatus.textContent = 'Saved ' + staff.name + '.';
      } catch (error) { staffStatus.textContent = error.message; }
    });
    async function switchStaff() {
      if(centrallyManaged&&localStaffSession)await post({posLookup:'quoteStaffSignOut',session:localStaffSession});
      cartReady=false;
      clearTimeout(syncTimer);
      sessionStorage.removeItem(versionKey);
      localStaffSession = '';
      window.TXTURStaffAuthenticated = false;
      window.TXTURCompare?.staffChanged();
      localStaff = null;
      sessionStorage.removeItem('txtur-quote-staff');
      sessionStorage.removeItem(paymentKey);
      loadStaff();
    }
    tools.querySelector('[data-switch]').addEventListener('click',async event=>{
      if(!cartReady||busy)return;
      const button=event.currentTarget;
      button.disabled=true;
      try {
        await pushWorkspace(activeWorkspace());
        cartReady=false;
        resetCart(true);
        await switchStaff();
      }catch(error){quoteStatus.textContent=error.message;}
      finally{button.disabled=false;}
    });
    loadStaff();
    clearCartButton = clearAction;
    const clearCart = document.createElement('dialog');
    clearCart.className = 'txtur-cart';
    clearCart.setAttribute('aria-labelledby','staff-clear-title');
    clearCart.innerHTML = '<h2 id="staff-clear-title">Clear cart?</h2><p>Choose whether to clear the cart and keep the customer, or start over with no customer or cart.</p><div class="staff-location-options"><button type="button" data-save-clear>Save draft and clear</button><button type="button" data-discard>Clear cart only</button><button type="button" data-discard-all>Clear cart and customer</button><button type="button" data-cancel>Cancel</button></div><p role="status"></p>';
    document.body.append(clearCart);
    let clearing=false;
    clearCart.addEventListener('cancel',event=>{if(clearing)event.preventDefault();});
    clearCartButton.addEventListener('click',()=>{
      clearCart.querySelector('[role=status]').textContent='';
      clearCart.querySelector('[data-save-clear]').disabled=Boolean(quoteRequirement)||!localStaff;
      clearCart.querySelector('[data-discard]').hidden=!lines.length;
      clearCart.querySelector('[data-discard-all]').hidden=!customer;
      clearCart.showModal();
    });
    function resetCart(removeCustomer) {
      lines=[];discounts={};salesId='';pendingSalesId='';linkedEmail='';sharedCustomerId='';sharedProjectId='';linkedProject=null;projectLabel.textContent='';editShared.hidden=true;
      if(removeCustomer){
        clearCustomer();
        fulfillment.querySelector('[value=pickup]').checked=true;
      }
      setLocalQuote(null);
      resetDelivery();
      save();
      clearCart.close();
    }
    async function clearWorkspace(removeCustomer,saveDraft=false){
      if(clearing||busy)return;
      clearing=true;
      const buttons=[...clearCart.querySelectorAll('button')];
      buttons.forEach(button=>button.disabled=true);
      try{
        const draft=saveDraft?await persistQuote():null;
        const remaining=!removeCustomer&&customer ? {cart:{customer,fulfillment:mode(),
          sellingLocation:sellingLocation.value,lines:[],discounts:{}},
          addressInput:Object.fromEntries(new FormData(addressForm))} : null;
        await pushWorkspace(remaining);
        cartReady=false;
        resetCart(removeCustomer);
        cartReady=true;
        if(draft)quoteStatus.textContent='Saved in TXTUR · '+draft.number;
      }catch(error){clearCart.querySelector('[role=status]').textContent=error.message;}
      finally{clearing=false;buttons.forEach(button=>button.disabled=false);}
    }
    clearCart.querySelector('[data-discard]').onclick=()=>clearWorkspace(false);
    clearCart.querySelector('[data-discard-all]').onclick=()=>clearWorkspace(true);
    clearCart.querySelector('[data-cancel]').onclick=()=>clearCart.close();
    clearCart.querySelector('[data-save-clear]').onclick=()=>clearWorkspace(true,true);
    function restoreCart(saved,reference,addressInput) {
      lines = saved.lines.map(normalizeConfiguredLine);
      discounts = saved.discounts || {};
      customer = saved.customer;
      if(salesBridge){salesId=saved.salesOpportunityId||'';linkedEmail=customer?.email?.toLowerCase()||'';sharedCustomerId=saved.salesCustomerId||'';sharedProjectId=saved.salesProjectId||'';projectLabel.textContent=sharedProjectId;editShared.hidden=!salesId;if(salesId)refreshProject().catch(error=>status.textContent=error.message);}
      refreshCustomerLabel?.();
      sessionStorage.setItem(customerKey,JSON.stringify(customer));
      sellingLocation.value = saved.sellingLocation;
      sessionStorage.setItem('txtur-study-selling-location', sellingLocation.value);
      fulfillment.querySelector(`[name=fulfillment][value="${saved.fulfillment === 'delivery' ? 'delivery' : 'pickup'}"]`).checked = true;
      addressForm.reset();
      resetDelivery();
      if (saved.address && saved.fulfillment === 'delivery') {
        for (const [name,value] of Object.entries(saved.address)) {
          const field = addressForm.elements.namedItem(name);
          if (field) field.value = value;
        }
        quote = {address:saved.address,fee:saved.deliveryFee,manual:saved.manualDelivery === true,automaticFee:saved.automaticDeliveryFee};
      }
      if(addressInput && saved.fulfillment==='delivery'){
        for(const [name,value] of Object.entries(addressInput)){
          const field=addressForm.elements.namedItem(name);
          if(field)field.value=value;
        }
      }
      setLocalQuote(reference);
      save();
    }
    async function reopenQuote(record) {
      if(record.cart.salesOpportunityId&&salesBridge){const {opportunity}=await salesBridge.request('get',{id:record.cart.salesOpportunityId});const restored=await selectCustomerProject(opportunity);if(restored)open();return restored;}
      if((lines.length||customer)&&!confirm('Replace the current sale with this saved quote?'))return false;
      restoreCart(record.cart,record);quoteStatus.textContent='Opened saved quote.';open();return true;
    }
    resumeSavedQuote=reopenQuote;
    const incomingSalesQuote=new URLSearchParams(location.search).get('salesQuote');
    if(incomingSalesQuote&&/^QT-[0-9a-f-]{36}$/.test(incomingSalesQuote)){
      document.addEventListener('txtur:staff-authenticated',async()=>{
        try{
          const {quotes}=await post({posLookup:'quoteFind',session:localStaffSession,search:incomingSalesQuote});
          const record=quotes.find(item=>item.number===incomingSalesQuote);
          if(!record)throw Error('This linked Spec draft could not be opened.');
          await reopenQuote(record);
        }catch(error){quoteStatus.textContent=error.message;}
      },{once:true});
    }
  }
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  checkout.addEventListener('click', () => openQuoteOrCheckout());
  async function openQuoteOrCheckout(action = 'quote') {
    if (study) {
      if (checkout.disabled) return;
      if (connectedStudy && action !== 'pdf' && !customer?.email) { showCustomerForm?.(); return; }
      const invoice = document.createElement('dialog');
      invoice.className = 'txtur-cart';
      const title = document.createElement('h2');
      title.textContent = 'Sample invoice';
      const contactLine = document.createElement('p');
      contactLine.textContent = [customer?.name, customer?.email, customer?.phone].filter(Boolean).join(' · ');
      const shipping = document.createElement('p');
      shipping.textContent = mode() === 'delivery'
        ? quote ? ['Delivery & installation', quote.address.street, customer?.unit, quote.address.city, quote.address.state, quote.address.zip].filter(Boolean).join(' · ') : 'Delivery address pending'
        : 'Roanoke warehouse pickup';
      const items = document.createElement('ul');
      for (const line of lines) {
        const item = document.createElement('li');
        item.textContent = `${line.title} · Qty ${cartLineQuantity(line)} · ${money.format(cartLineTotal(line))}`;
        const options = document.createElement('small');
        options.textContent = (line.details || []).filter(([name]) => !connectedStudy || name !== 'Item note').map(([name, value]) => `${name}: ${value}`).join(' · ');
        item.append(document.createElement('br'), options);
        items.append(item);
      }
      const summary = document.createElement('p');
      const tax = mode() === 'delivery' && !quote ? null :
        studyVirginiaTax(lines, sellingLocation.value, mode() === 'delivery' ? quote.address.state : '', discounts, mode() === 'delivery' ? quote.fee : null);
      const locationName = sellingLocation.selectedOptions[0]?.textContent || 'Selling showroom pending';
      summary.textContent = !tax ? `${locationName} · ${total.textContent} · Tax pending` : tax.outOfState
        ? `${locationName} · ${total.textContent} · Virginia tax ${money.format(tax.amount)} · Out-of-state delivery tax $0.00`
        : `${locationName} · ${total.textContent} · Estimated Virginia tax (${(tax.rate * 100).toLocaleString('en-US')}%) ${money.format(tax.amount)}${mode() === 'delivery' ? ' · Delivery pending' : ''}`;
      const close = document.createElement('button');
      close.type = 'button';
      close.textContent = 'Back to sale';
      close.addEventListener('click', () => invoice.close());
      invoice.addEventListener('close', () => invoice.remove(), {once:true});
      invoice.append(title, contactLine, shipping, items, summary, close);
      if (connectedStudy) {
        title.textContent = 'Furniture quote';
        title.id = 'staff-quote-title';
        invoice.setAttribute('aria-labelledby', title.id);
        const pricing = currentTotals();
        const subtotal = pricing.merchandise/100;
        const deliveryFee = mode() === 'delivery' && !Number.isFinite(quote?.fee) ? null : pricing.deliveryNet/100;
        const printTotal = document.createElement('p');
        summary.textContent = [
          locationName, `Merchandise ${money.format(subtotal)}`,
          Number.isFinite(deliveryFee) ? `Delivery ${money.format(deliveryFee)}` : 'Delivery quote pending',
          !tax ? 'Tax pending' : tax.outOfState ? 'Out-of-state delivery tax $0.00' :
            `Virginia tax (${(tax.rate * 100).toLocaleString('en-US')}%) ${money.format(tax.amount)}`,
        ].join(' · ');
        printTotal.textContent = Number.isFinite(deliveryFee) && tax
          ? `Quote total ${money.format(subtotal + deliveryFee + tax.amount)}`
          : 'Quote total pending confirmation';
        const print = document.createElement('button');
        print.type = 'button';
        print.textContent = 'Print / Save PDF';
        print.addEventListener('click', () => window.print());
        print.className = 'txtur-add-cart';
        const emailField = quoteEmailField();
        const quoteEmail = emailField.querySelector('input');
        const ccField = document.createElement('label');
        ccField.textContent = 'Cc (optional)';
        const cc = document.createElement('select');
        cc.append(new Option('No one',''));
        ccField.append(cc);
        ccField.hidden = true;
        salesEmailRecipients(customer?.email).then(recipients => {
          for (const {name,email} of recipients) cc.add(new Option(name || email,email));
          ccField.hidden = recipients.length === 0;
        }).catch(() => {});
        const attachHelp = document.createElement('p');
        attachHelp.className = 'staff-quote-print-help';
        attachHelp.textContent = 'The customer receives the TXTUR quote and a secure payment link.';
        const heading = document.createElement('header');
        heading.className = 'staff-quote-heading';
        const brand = document.createElement('p');
        brand.className = 'staff-quote-brand';
        brand.textContent = 'TXTUR';
        const headingCopy = document.createElement('div');
        headingCopy.append(brand,title);
        if (localQuote) {
          const reference = document.createElement('p');
          reference.textContent = localQuote.number.slice(0,11);
          headingCopy.append(reference);
        }
        heading.append(headingCopy,close);
        const information = document.createElement('div');
        information.className = 'staff-quote-information';
        for (const [label,value] of [['Customer',contactLine],['Fulfillment',shipping],['Selling showroom',document.createTextNode(locationName)]]) {
          const group = document.createElement('div');
          const caption = document.createElement('strong');
          caption.textContent = label;
          group.append(caption,value);
          information.append(group);
        }
        items.className = 'staff-quote-items';
        items.replaceChildren();
        for (const [index,line] of lines.entries()) {
          items.append(window.TXTURQuoteLine(line,money.format(pricing.lineNets[index]/100)));
        }
        const totals = document.createElement('dl');
        totals.className = 'staff-quote-totals';
        const rate = tax?.rate ? ` (${(tax.rate * 100).toLocaleString('en-US')}%)` : '';
        const totalReady = Number.isFinite(deliveryFee) && tax;
        for (const [label,value] of [
          ['Merchandise',money.format(pricing.gross/100)],
          ...(pricing.merchandiseDiscount ? [['Merchandise discounts','−' + money.format(pricing.merchandiseDiscount/100)]] : []),
          ['Delivery & installation',Number.isFinite(deliveryFee) ? money.format(deliveryFee) : 'Pending'],
          ...(pricing.deliveryDiscount ? [['Delivery discount applied',money.format(pricing.deliveryDiscount/100)]] : []),
          ['Virginia tax' + rate,tax ? money.format(tax.amount) : 'Pending'],
          ['Quote total',totalReady ? money.format(subtotal + deliveryFee + tax.amount) : 'Pending'],
        ]) {
          const row = document.createElement('div');
          const key = document.createElement('dt');
          const amount = document.createElement('dd');
          key.textContent = label;
          amount.textContent = value;
          row.append(key,amount);
          totals.append(row);
        }
        const footer = document.createElement('footer');
        footer.className = 'staff-quote-controls';
        const actions = document.createElement('div');
        actions.className = 'staff-quote-actions';
        const customerCopy = document.createElement('a');
        customerCopy.textContent = 'Open customer copy';
        customerCopy.target = '_blank';
        customerCopy.rel = 'noopener noreferrer';
        customerCopy.hidden = true;
        const prepare = document.createElement('button');
        prepare.type = 'button';
        prepare.className = 'txtur-add-cart';
        prepare.textContent = 'Send Quote';
        const shareStatus = document.createElement('p');
        shareStatus.setAttribute('role','status');
        prepare.addEventListener('click',async()=>{
          prepare.disabled = true;
          try {
            if (!quoteEmail.value.trim() || !quoteEmail.validity.valid) throw Error('Enter a valid customer email before preparing the quote.');
            const {link} = await persistQuote(true);
            const review = new URL('/configurator/quote-review.html',location.origin);
            review.hash = new URLSearchParams({quote:link}).toString();
            customerCopy.href = review.href;
            customerCopy.hidden = false;
            const result = await post({posLookup:'quoteSendEmail',session:localStaffSession,link,cc:cc.value});
            if (result.status === 'Sent') shareStatus.textContent = 'Quote sent to ' + result.recipient + '.';
            else if (result.status === 'Queued' || result.status === 'Sending') shareStatus.textContent = 'Quote queued for delivery to ' + result.recipient + '.';
            else shareStatus.textContent = 'Quote delivery requires review in Thread before retrying.';
          } catch (error) { shareStatus.textContent = error.message; }
          finally { prepare.disabled = false; }
        });
        quoteEmail.addEventListener('input',()=>{
          contactLine.textContent = [customer?.name,customer?.email,customer?.phone].filter(Boolean).join(' · ');
          customerCopy.hidden = true;
          shareStatus.textContent = '';
        });
        actions.append(print,prepare,customerCopy);
        for(const [index,line] of lines.entries()) {
          if(!line.customDrawing) continue;
          const download=document.createElement('button');
          download.type='button';
          download.textContent='Download drawing · '+line.title;
          download.addEventListener('click',async()=>{
            try { await window.TXTURDownloadDrawing(line,index); }
            catch (error) { shareStatus.textContent=error.message; }
          });
          actions.append(download);
        }
        footer.append(emailField,ccField,actions,attachHelp,shareStatus);
        invoice.classList.add('txtur-print-quote');
        invoice.replaceChildren(heading,information,items,totals,footer);
        dialog.close();
        invoice.addEventListener('close',open,{once:true});
      }
      document.body.append(invoice);
      invoice.showModal();
      if (action === 'pdf') requestAnimationFrame(() => window.print());
      return;
    }
    if (previewOnly || busy) return;
    const savedDraft = sessionStorage.getItem(draftKey);
    const requestingQuote = !savedDraft && mode() === 'delivery' && quote?.fee === null;
    busy = true;
    render();
    if (requestingQuote) {
      status.textContent = 'We’re saving your delivery quote request.';
    } else {
      const first = document.createElement('strong');
      const second = document.createElement('span');
      first.textContent = 'We’re getting your checkout ready.';
      second.textContent = 'This may take a moment.';
      status.replaceChildren(first, ' ', second);
    }
    try {
      const result = await post(savedDraft ? {recoverDraft:savedDraft, lookupAttempt:crypto.randomUUID()} : {
        lines, attemptId:attemptId(), fulfillment:mode(),
        ...(staff && customer && {customer}),
        ...(mode() === 'delivery' && {address:quote.address, deliveryFee:quote.fee,
          ...(quote.fee === null && {quoteEmail:email.value.trim()})}),
      });
      if (result.url) location.assign(result.url);
      else if (mode() === 'delivery' && quote?.fee === null) {
        lines = [];
        save();
        status.textContent = 'Delivery quote request saved for TXTUR review.';
      } else throw new Error('Shopify did not return a checkout link.');
    } catch (error) {
      status.textContent = error instanceof SyntaxError ? 'Open the checkout-enabled local preview to connect Shopify.' :
        error.message || 'Could not open checkout.';
      if (status.textContent.includes('Connect Matrixify')) {
        const link = document.createElement('a');
        link.href = '/configurator/connect-matrixify.html';
        link.target = '_blank';
        link.rel = 'noopener';
        link.textContent = 'Connect Matrixify';
        status.replaceChildren('Shopify checkout needs a connection. ', link, ' and then retry here.');
      }
    } finally {
      busy = false;
      render();
    }
  }
  const planParams = new URLSearchParams(location.search);
  const plannerId = connectedStudy && !lanDemo ? planParams.get('plan') : null;
  let plannerRecord, plannerLine;
  const plannerUrl = line => {
    const url = new URL(location.pathname,location.origin);
    url.searchParams.set('plan',plannerId);
    if (line) {
      url.searchParams.set('planLine',line.id);
      url.searchParams.set('product',line.route);
    }
    return url.href;
  };
  const planLineAdded = id => lines.some(line => line.plannerId === plannerId && line.plannerLine === id);
  function availablePlannerCart() {
    const activePlannerCart=lines.length>0 && lines.every(line=>line.plannerId===plannerId);
    const email=plannerRecord.customer.email.toLowerCase();
    return (!localQuote||activePlannerCart) && (!lines.length||activePlannerCart) &&
      (!customer || (customer.email||'').toLowerCase()===email || (activePlannerCart&&!email));
  }
  async function openPlannerSale() {
    if(!plannerId)return;
    const section=document.createElement('section');
    section.className='staff-plan-handoff';
    const heading=document.createElement('h2');
    heading.textContent='Planner Sale';
    const message=document.createElement('p');
    message.setAttribute('role','status');
    section.append(heading,message);
    document.querySelector('.staff-tools').after(section);
    try {
      ({plan:plannerRecord}=await post({posLookup:'quotePlanOpen',session:localStaffSession,id:plannerId}));
      if(!availablePlannerCart()){
        const originalId=lines[0]?.plannerId;
        if(originalId&&originalId!==plannerId&&lines.every(line=>line.plannerId===originalId)){
          const {plan:original}=await post({posLookup:'quotePlanOpen',session:localStaffSession,id:originalId});
          const sameItems=plan=>plan.lines.map(({route,size,width,depth,quantity,orientation,deepSeat,chaiseExtension})=>
            JSON.stringify([route,size,width,depth,quantity,orientation,deepSeat,chaiseExtension])).sort().join('\n');
          if(original.title===plannerRecord.title && original.customer.email===plannerRecord.customer.email &&
             original.customer.name===plannerRecord.customer.name && sameItems(original)===sameItems(plannerRecord)){
            const resume=new URL(plannerUrl());resume.searchParams.set('plan',originalId);
            location.replace(resume.href);return;
          }
        }
        throw Error('Finish or clear the current sale before opening this plan.');
      }
      if(!customer&&lines.length&&plannerRecord.customer.email){
        customer={...plannerRecord.customer};
        sessionStorage.setItem(customerKey,JSON.stringify(customer));
        refreshCustomerLabel?.();
        render();
      }
      if(plannerRecord.salesOpportunityId&&applyPlannerProject)await applyPlannerProject(plannerRecord.salesOpportunityId);
      const requested=planParams.get('planLine');
      if(requested!==null){
        plannerLine=plannerRecord.lines.find(line=>String(line.id)===requested);
        if(!plannerLine||planParams.get('product')!==plannerLine.route||planLineAdded(plannerLine.id)){
          location.replace(plannerUrl());return;
        }
        const back=document.createElement('a');
        back.href=plannerUrl();
        back.textContent='Back to planned products';
        section.append(back);
        message.textContent=`Choose options for ${configuredProductTitle(plannerLine.name,plannerLine.deepSeat)}${plannerLine.orientation?' · '+plannerLine.orientation:''} · ${plannerLine.width}″ × ${plannerLine.depth}″ · Qty ${plannerLine.quantity}`;
        return;
      }
      message.textContent=[plannerRecord.title,plannerRecord.customer.name].filter(Boolean).join(' · ');
      const list=document.createElement('ul');
      for(const line of plannerRecord.lines){
        const item=document.createElement('li');
        const description=`${configuredProductTitle(line.name,line.deepSeat)}${line.orientation?' · '+line.orientation:''} · ${line.width}″ × ${line.depth}″ · Qty ${line.quantity}`;
        if(planLineAdded(line.id))item.textContent=description+' · In sale';
        else {
          const link=document.createElement('a');
          link.href=plannerUrl(line);link.textContent=description+' · Choose options';
          item.append(link);
        }
        list.append(item);
      }
      section.append(list);
      const catalog=document.querySelector('[data-catalog]');
      catalog.hidden=true;
      if(lines.length){
        const review=document.createElement('button');
        review.type='button';review.textContent='Review Sale';
        review.onclick=()=>reviewSale.click();
        section.append(review);
      }
    } catch(error){message.textContent=error.message;}
  }
  const plannerReady = plannerId
    ? new Promise(resolve=>{
        if(window.TXTURStaffAuthenticated)resolve();
        else document.addEventListener('txtur:staff-authenticated',resolve,{once:true});
      }).then(openPlannerSale)
    : Promise.resolve();
  async function salesEmailRecipients(customerEmail) {
    if (!connectedStudy || !localStaffSession) return [];
    const {recipients} = await post({posLookup:'quoteStaffEmailRecipients',session:localStaffSession});
    return recipients.filter(({email}) => email.toLowerCase() !== customerEmail?.trim().toLowerCase());
  }
  window.TXTURCart = {
    comparisonContext:()=>dialog.comparisonContext?.(),
    chooseComparison:()=>dialog.chooseComparison?.(),
    attachComparison:opportunity=>dialog.attachComparison?.(opportunity),
    comparisonRequest:(action,data)=>dialog.comparisonRequest?.(action,data),
    inventoryLines:()=>lines.map(({product,selections,sectional,quantity,inventoryRequirement})=>({product,selections,sectional,quantity,inventoryRequirement})),
    emailQuoteCustomer: id => {
      if (!dialog.emailQuoteCustomer) throw Error('Open the connected Spec beta to start an email quote.');
      return dialog.emailQuoteCustomer(id);
    },
    syncEmailQuoteCart: () => dialog.syncEmailQuoteCart(),
    plannerReady,
    plannerLine:()=>plannerLine,
    ...(connectedStudy&&!lanDemo&&window.TXTURSalesLink&&{
      recordSalesIntroduction: context=>post({posLookup:'quoteSalesBridge',session:localStaffSession,request:{
        ...context,action:'introductionSubmit',store:sellingLocation?.value||''
      }})
    }),
    ...(study && {salesEmailRecipients,introductionContext: () => ({
      customer: customer && {name:customer.name,firstName:customer.firstName,lastName:customer.lastName,email:customer.email,phone:customer.phone,shopifyId:customer.shopifyId},
      rep: localStaff && {name:localStaff.name,email:localStaff.email},
      emails: introductionEmails,
    })}),
    quantity(before) {
    const {label,input} = cartQuantityField(1);
    before.before(label);
    return input;
  }, staffNote(before) {
    if (!study) return null;
    const label = document.createElement('label');
    label.className = 'staff-item-note';
    label.textContent = 'Item notes (optional)';
    const input = document.createElement('textarea');
    input.rows = 2;
    input.maxLength = 500;
    label.append(input);
    before.before(label);
    return input;
  }, add(line, note) {
    if (busy || !line || !Number.isFinite(line.amount)) return;
    if(plannerId){
      if(!plannerLine || line.productPath!==plannerLine.route ||
         (plannerLine.orientation&&line.selections?.orientation!==plannerLine.orientation) ||
         (plannerLine.deepSeat!=null&&(line.selections?.depth==='deep')!==plannerLine.deepSeat) ||
         (plannerLine.chaiseExtension!=null&&Number(line.selections?.chaiseExtension)!==plannerLine.chaiseExtension) ||
         planLineAdded(plannerLine.id) || !availablePlannerCart())return;
      line={...line,plannerId,plannerLine:plannerLine.id};
      if(!customer&&plannerRecord.customer.email){
        customer={...plannerRecord.customer};
        sessionStorage.setItem(customerKey,JSON.stringify(customer));
        refreshCustomerLabel?.();
      }
    }
    line=normalizeConfiguredLine(line);
    const value = study ? note?.value.trim() : '';
    lines.push(value ? {...line, details:[...line.details, ['Item note', value]]} : line);
    save();
    if(plannerLine)location.assign(plannerUrl());
    else if (!reviewSale) open();
    return true;
  }};
  render();
  if ((recovery === 'canceled' || incomingDraft) && lines.length) open();
})();
