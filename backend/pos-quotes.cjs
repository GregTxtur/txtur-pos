const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {saleTotals} = require('./cart.js');
const {join, resolve} = require('node:path');
const {randomUUID, randomBytes, scryptSync, timingSafeEqual, createHmac} = require('node:crypto');

async function servePosQuotes(configPath, request, draftInput, createOrder, sendInvoice) {
  const root = resolve(configPath, '..', '..', 'pos-quotes');
  fs.mkdirSync(root, {recursive:true, mode:0o700});
  const read = file => JSON.parse(fs.readFileSync(join(root, file), 'utf8'));
  const save = (file, value) => {
    const temp = join(root, randomUUID() + '.tmp');
    fs.writeFileSync(temp, JSON.stringify(value), {mode:0o600});
    fs.renameSync(temp, join(root, file));
  };
  const staffFile = 'staff.json';
  const hasStaff = fs.existsSync(join(root, staffFile));
  const staff = hasStaff ? read(staffFile) : {key:randomBytes(32).toString('hex'), users:[]};
  const profile = ({id, name, firstName, lastName, email, showroom, admin}) => ({id, name, firstName, lastName, email, showroom, admin});
  const signature = value => createHmac('sha256', staff.key).update(value).digest('hex');
  const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const signIn = user => {
    const value = user.id + '.' + (Date.now() + 8 * 3600000);
    return {staff:profile(user), session:value + '.' + signature(value)};
  };
  const [id, expires, sig] = String(request.session || '').split('.');
  const user = Number(expires) > Date.now() && equal(sig, signature(id + '.' + expires)) &&
    staff.users.find(entry => entry.id === id && !entry.disabled);
  const quoteFile = number => /^QT-[a-f0-9-]{36}$/.test(number || '') ? number + '.json' : '';
  const activity = (action, person, revision) => ({
    action, staff:person ? {id:person.id,name:person.name} : null,
    at:new Date().toISOString(), revision,
  });
  function draftActivity(record) {
    return record.activity || (record.staff ? [{
      action:record.revision===1 ? 'Draft created' : 'Earlier draft activity',
      staff:{id:record.staff.id,name:record.staff.name},
      at:record.revision===1 ? record.updatedAt : null, revision:record.revision===1 ? 1 : null,
    }] : []);
  }
  function withActivity(record) {
    const events = draftActivity(record);
    for (const suffix of ['payment','invoice']) {
      const file = record.number+'.'+suffix;
      if (fs.existsSync(join(root,file))) {
        const event = read(file).activity;
        if (event) events.push(event);
      }
    }
    return {...record,activity:events};
  }
  const linkFor = record => {
    const value = record.number + '.' + record.revision;
    return value + '.' + signature('review:' + value);
  };
  if (['quoteReview','quotePay','quoteSendPaymentLink'].includes(request.posLookup)) {
    const emailPayment = request.posLookup === 'quoteSendPaymentLink';
    if (emailPayment && !user) throw Error('Sign in before sending a payment link.');
    const [number,revision,proof] = String(request.link || '').split('.');
    const file = quoteFile(number);
    if (!file || !equal(proof,signature('review:' + number + '.' + revision)) || !fs.existsSync(join(root,file))) {
      throw Error('This quote link is invalid.');
    }
    const record = read(file);
    if (String(record.revision) !== revision) throw Error('This quote was revised. Ask TXTUR for the latest copy.');
    const outOfState = record.cart.fulfillment === 'delivery' &&
      /^[A-Z]{2}$/.test(record.cart.address?.state || '') && record.cart.address.state !== 'VA';
    // Previously saved interstate quotes carried null tax. Apply the same
    // register policy when opening or paying one without rewriting the quote.
    if (outOfState && record.tax === null) record.tax = 0;
    const ready = record.tax !== null &&
      (record.cart.fulfillment === 'pickup' || Number.isFinite(record.cart.deliveryFee));
    const payFile = number + '.payment';
    const existing = fs.existsSync(join(root,payFile)) ? read(payFile) : null;
    if (request.posLookup === 'quoteReview') {
      const {customer,lines,fulfillment,sellingLocation,deliveryFee,address} = record.cart;
      const pricing = saleTotals(lines,record.cart.discounts,fulfillment === 'delivery' ? deliveryFee : null);
      return {quote:{number,revision:record.revision,subtotal:record.subtotal,tax:record.tax,
        gross:pricing.gross/100,merchandiseDiscount:pricing.merchandiseDiscount/100,deliveryDiscount:pricing.deliveryDiscount/100,
        customer:customer?.name || customer?.email,fulfillment,sellingLocation,
        deliveryFee:Number.isFinite(deliveryFee) ? pricing.deliveryNet/100 : deliveryFee,address,
        lines:lines.map(({title,amount,quantity,photo,diagram,thumbnails,sectional,consoleBuild,customDrawing,details},index)=>({
          total:pricing.lineNets[index]/100,
          title,amount,quantity,photo,diagram,thumbnails,sectional,consoleBuild,customDrawing,details:(details || []).filter(([key])=>key !== 'Item note'),
        })),
        canPay:ready, outOfState,
      }};
    }
    const email = record.cart.customer?.email;
    if (emailPayment && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) {
      throw Error('Add a customer email before sending a payment link.');
    }
    let payment = existing;
    if (!payment?.url) {
      if (payment) throw Error('Payment setup needs a staff check before retrying this quote.');
      if (!ready) throw Error('TXTUR needs to confirm delivery and tax before this quote can be paid.');
      try {
        fs.writeFileSync(join(root,payFile),JSON.stringify({pending:true}),{mode:0o600,flag:'wx'});
      } catch (error) {
        if (error.code === 'EEXIST') throw Error('Payment setup is already in progress for this quote.');
        throw error;
      }
      if (fs.existsSync(join(root,number + '.edit')) || String(read(file).revision) !== revision) {
        fs.unlinkSync(join(root,payFile));
        throw Error('This quote was revised. Ask TXTUR for the latest copy.');
      }
      try {
        const checkout = await createOrder(record);
        payment = {...checkout,
          activity:{...activity('Shopify checkout created',user,record.revision),order:checkout.order}};
        save(payFile,payment);
      } catch (error) {
        if (error.safeToRetry) fs.unlinkSync(join(root,payFile));
        throw error;
      }
    }
    if (!emailPayment) {const {activity:internal,...checkout} = payment; return checkout;}
    const invoiceFile = number + '.invoice';
    try {
      fs.writeFileSync(join(root,invoiceFile),JSON.stringify({pending:true}),{mode:0o600,flag:'wx'});
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const invoice = read(invoiceFile);
      if (invoice.sent) return invoice;
      throw Error('Invoice delivery is pending or needs a check in the Shopify order timeline.');
    }
    try {
      await sendInvoice(payment.orderId,email);
      const result = {sent:true,email,order:payment.order,activity:activity('Payment link sent',user,record.revision)};
      save(invoiceFile,result);
      return result;
    } catch (error) {
      if (error.safeToRetry) fs.unlinkSync(join(root,invoiceFile));
      throw error;
    }
  }

  if (request.posLookup === 'quoteShare') {
    if (!user) throw Error('Sign in to share a quote.');
    const file = quoteFile(request.id);
    if (!file || !fs.existsSync(join(root,file))) throw Error('Save the quote before sharing it.');
    return {link:linkFor(read(file))};
  }
  if (request.posLookup === 'quoteStaffStatus') return {setup:!hasStaff, staff:user ? profile(user) : null};
  if (request.posLookup === 'quoteStaffEmailRecipients') {
    if (!user) throw Error('Sign in to view sales email recipients.');
    const sender = user.email?.toLowerCase();
    return {recipients:staff.users.filter(person => !person.disabled && person.email && person.email.toLowerCase() !== sender)
      .map(({name,email}) => ({name,email}))};
  }
  if (request.posLookup === 'quoteStaffList') {
    if (!user?.admin) throw Error('Sign in as a register administrator.');
    return {users:staff.users.map(profile)};
  }
  if (request.posLookup === 'quoteStaffAdd') {
    if (hasStaff && !user?.admin) throw Error('Sign in as a register administrator.');
    const firstName = String(request.firstName || '').trim();
    const lastName = String(request.lastName || '').trim();
    const name = firstName + ' ' + lastName;
    const email = String(request.email || '').trim();
    const pin = String(request.pin || '');
    const showroom = request.showroom;
    const existing = request.id && staff.users.find(entry => entry.id === request.id);
    if (request.id && !existing) throw Error('Staff account was not found.');
    if (!firstName || !lastName || firstName.length > 80 || lastName.length > 80 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || (!existing || pin) && !/^\d{4}$/.test(pin) || !['richmond','roanoke','both'].includes(showroom)) {
      throw Error('Enter a first and last name, company email, showroom, and a four-digit PIN.');
    }
    const pinKey = pin && signature('staff-pin:' + pin);
    if (pinKey && staff.users.some(person => person !== existing && person.pinKey === pinKey)) {
      throw Error('That PIN is already assigned.');
    }
    if (request.role !== undefined && !['associate','admin'].includes(request.role)) throw Error('Choose a valid staff role.');
    const admin = !hasStaff || (request.role === undefined ? Boolean(existing?.admin) : request.role === 'admin');
    if (existing?.id === user?.id && user?.admin && !admin) throw Error('Ask another administrator to change your role.');
    const record = existing || {id:randomUUID()};
    Object.assign(record,{name,firstName,lastName,email,showroom,admin});
    if (pinKey) {
      record.pinKey = pinKey;
      delete record.hash;
      delete record.salt;
    }
    if (!existing) staff.users.push(record);
    if (!hasStaff) fs.writeFileSync(join(root,staffFile),JSON.stringify(staff),{mode:0o600,flag:'wx'});
    else save(staffFile,staff);
    return hasStaff ? {staff:profile(record)} : signIn(record);
  }
  if (request.posLookup === 'quoteStaffSignIn') {
    const pin = String(request.pin || '');
    const pinKey = signature('staff-pin:' + pin);
    const person = staff.users.find(entry => !entry.disabled && (
      /^\d{4}$/.test(pin) && equal(entry.pinKey,pinKey) ||
      !entry.pinKey && entry.salt && /^\d{6,12}$/.test(pin) && equal(entry.hash,scryptSync(pin,entry.salt,32).toString('hex'))
    ));
    if (!person) throw Error('PIN is incorrect.');
    return signIn(person);
  }
  if (!user) throw Error('Sign in to save or retrieve a TXTUR quote.');
  if (request.posLookup === 'quoteWorkCurrent' || request.posLookup === 'quoteWorkSet') {
    const file = 'ACTIVE-'+user.id+'.json';
    function currentWork() {
      if (fs.existsSync(join(root,file))) return read(file);
      const prefix = 'WORK-'+user.id+'-';
      const migrated = fs.readdirSync(root).filter(name=>name.startsWith(prefix)&&name.endsWith('.json'))
        .map(read).sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt))[0];
      return {version:null,work:migrated || null};
    }
    const current = currentWork();
    if (request.posLookup === 'quoteWorkCurrent') return current;
    if (current.version!==(request.version ?? null)) {
      throw Error('Your cart changed on another device. Your work on this device is still open.');
    }
    const work = request.work;
    if (work!==null) {
      const {cart,quoteNumber,quoteRevision}=work || {};
      if (!Array.isArray(cart?.lines) || !['pickup','delivery'].includes(cart.fulfillment) ||
          (!cart.lines.length&&!cart.customer)) throw Error('Invalid register cart.');
      if (quoteNumber && (!quoteFile(quoteNumber)||!Number.isInteger(quoteRevision))) throw Error('Invalid draft reference.');
    }
    const next={version:randomUUID(),work};
    save(file,next);
    return {version:next.version};
  }
  if (request.posLookup === 'quotePlanSave') {
    const {lines} = request;
    if (!Array.isArray(lines) || !lines.length || lines.length > 100 || lines.some(line =>
      !/^\/collections\/[a-z0-9-]+\/$/.test(line.route) || typeof line.name !== 'string' ||
      !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 99 ||
      ![line.width,line.depth].every(value => Number.isFinite(value) && value > 0)
    )) throw Error('Choose valid products and quantities before opening the POS.');
    const email = String(request.email || '').trim().slice(0,254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Enter a valid customer email.');
    const id = randomUUID();
    save('PLAN-'+id+'.json',{
      id, owner:user.id, title:String(request.title || '').slice(0,150),
      customer:{name:String(request.client || '').trim().slice(0,120), email},
      lines:lines.map(({route,name,size,width,depth,quantity,orientation,layout,chaiseExtension},index)=>({
        id:index,route,name,size,width,depth,quantity,orientation,layout,chaiseExtension,
      })),
    });
    return {id};
  }
  if (request.posLookup === 'quotePlanOpen') {
    if (!/^[a-f0-9-]{36}$/.test(request.id || '')) throw Error('Invalid planner handoff.');
    const file = 'PLAN-'+request.id+'.json';
    const record = fs.existsSync(join(root,file)) && read(file);
    if (!record || record.owner !== user.id) throw Error('Sign in as the rep who prepared this plan.');
    const {owner,...plan} = record;
    return {plan};
  }
  if (request.posLookup === 'quoteFind') {
    const term = String(request.search || '').trim().toLowerCase();
    return {quotes:fs.readdirSync(root)
      .filter(file => /^QT-[a-f0-9-]{36}\.json$/.test(file))
      .map(read).filter(record => [record.number,record.cart.customer?.name,record.cart.customer?.email]
        .some(value => String(value ?? '').toLowerCase().includes(term)))
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0,20).map(withActivity)};
  }
  if (request.posLookup !== 'quoteSave') throw Error('Unknown TXTUR quote action.');
  const cart = request.cart;
  if (!cart?.customer?.email || !['pickup','delivery'].includes(cart.fulfillment)) throw Error('Add a customer and fulfillment method.');
  if (cart.manualDelivery === true) {
    if (cart.fulfillment !== 'delivery' || !cart.address?.street?.trim() ||
        !cart.address?.city?.trim() || !/^[A-Z]{2}$/.test(cart.address?.state || '') ||
        !/^\d{5}$/.test(cart.address?.zip || '')) throw Error('Enter a complete delivery address.');
    const cents = Math.round(cart.deliveryFee * 100);
    if (!Number.isFinite(cart.deliveryFee) || cart.deliveryFee < 0 || !Number.isSafeInteger(cents) ||
        Math.abs(cents / 100 - cart.deliveryFee) > 1e-9) throw Error('Enter a valid delivery charge.');
  }
  if (request.id && !quoteFile(request.id)) throw Error('Invalid quote number.');
  const lock = request.id && join(root,request.id + '.edit');
  if (lock) {
    try { fs.writeFileSync(lock,'',{flag:'wx',mode:0o600}); }
    catch (error) {
      if (error.code === 'EEXIST') throw Error('This quote is already being edited. Try again.');
      throw error;
    }
  }
  try {
    const previous = request.id ? read(quoteFile(request.id)) : null;
    if (cart.salesOpportunityId && !/^SALE-[a-zA-Z0-9_-]{1,90}$/.test(cart.salesOpportunityId)) throw Error('Invalid Sales opportunity.');
    if (previous?.cart.salesOpportunityId && previous.cart.salesOpportunityId !== cart.salesOpportunityId)
      throw Error('This draft is linked to another Sales opportunity. Start a new draft to change projects.');
    if (previous && previous.revision !== request.revision) throw Error('This quote changed. Reopen it before saving.');
    const location = previous?.cart.sellingLocation || (user.showroom === 'both' ? cart.sellingLocation : user.showroom);
    if (!['roanoke','richmond'].includes(location)) throw Error('Choose a selling showroom.');
    if (previous && isDeepStrictEqual(previous.cart,{...cart,sellingLocation:location})) {
      return {quote:withActivity(previous),link:linkFor(previous)};
    }
    if (previous && fs.existsSync(join(root,previous.number + '.payment'))) throw Error('Payment was started for this quote. Ask a manager before revising it.');
    draftInput(configPath,{...cart,staffDraft:true,sellingLocation:location});
    const pricing = saleTotals(cart.lines,cart.discounts,cart.fulfillment === 'delivery' ? cart.deliveryFee : null);
    const subtotal = pricing.merchandise;
    const state = cart.fulfillment === 'delivery' ? cart.address?.state : 'VA';
    const tax = state === 'VA' ? Math.round(subtotal * (location === 'richmond' ? .06 : .053))
      : /^[A-Z]{2}$/.test(state || '') ? 0 : null;
    const number = previous?.number || 'QT-' + randomUUID();
    const revision = (previous?.revision || 0)+1;
    const event = activity(previous ? 'Draft updated' : 'Draft created',user,revision);
    const record = {number,revision,updatedAt:event.at,
      activity:[...(previous ? draftActivity(previous) : []),event],
      staff:previous?.staff || profile(user),pricing,subtotal:subtotal/100,tax:tax === null ? null : tax/100,
      cart:{...cart,sellingLocation:location}};
    save(number+'.json',record);
    return {quote:record, link:linkFor(record)};
  } finally {
    if (lock) fs.unlinkSync(lock);
  }
}

module.exports = {servePosQuotes};
