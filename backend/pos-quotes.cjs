const fs = require('node:fs');
const {isDeepStrictEqual} = require('node:util');
const {saleTotals} = require('./cart.js');
const {join, resolve} = require('node:path');
const {randomUUID, randomBytes, scryptSync, timingSafeEqual, createHmac} = require('node:crypto');

async function servePosQuotes(configPath, request, draftInput, createOrder, sendInvoice, projectBridge) {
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
  const central = process.env.TXTUR_CENTRAL_STAFF_ENABLED === '1';
  let staff = hasStaff ? read(staffFile) : {key:randomBytes(32).toString('hex'), users:[]};
  if (central && !hasStaff) {
    const keyFile='quote-signing-key.json';
    if (!fs.existsSync(join(root,keyFile))) {
      try {fs.writeFileSync(join(root,keyFile),JSON.stringify({key:staff.key}),{mode:0o600,flag:'wx'});}
      catch(error){if(error.code!=='EEXIST')throw error;}
    }
    staff={key:read(keyFile).key,users:[]};
  }
  const requestStaff = central ? require('./staff-link.cjs').requestStaff : null;
  const profile = ({id, name, firstName, lastName, email, showroom, admin,role}) => ({id, name, firstName, lastName, email, showroom, admin,role});
  const signature = value => createHmac('sha256', staff.key).update(value).digest('hex');
  const equal = (a,b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length &&
    timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const signIn = user => {
    const value = user.id + '.' + (Date.now() + 8 * 3600000);
    return {staff:profile(user), session:value + '.' + signature(value)};
  };
  const [id, expires, sig] = String(request.session || '').split('.');
  const user = central ? (request.session ? (await requestStaff('status',{session:request.session})).staff : null) :
    Number(expires) > Date.now() && equal(sig, signature(id + '.' + expires)) &&
    staff.users.find(entry => entry.id === id && !entry.disabled);
  if(central){
    const introductionEmails=process.env.TXTUR_INTRO_MAIL_HOLD!=='1';
    if(request.posLookup==='quoteStaffStatus')return {setup:false,staff:user||null,managed:true,introductionEmails};
    if(request.posLookup==='quoteStaffSignIn'){
      if(process.env.TXTUR_STAFF_PIN_ENABLED!=='1')throw Error('Open the authorized staff register to sign in.');
      return {...await requestStaff('signIn',{pin:String(request.pin||'')}),introductionEmails};
    }
    if(request.posLookup==='quoteStaffSignOut')return requestStaff('signOut',{session:request.session});
    if(request.posLookup==='quoteStaffEmailRecipients')return requestStaff('recipients',{session:request.session});
    if(['quoteStaffList','quoteStaffAdd'].includes(request.posLookup))throw Error('Staff identities are managed in Thread.');
  }
  const quoteFile = number => /^QT-[a-f0-9-]{36}$/.test(number || '') ? number + '.json' : '';
  const activity = (action, person, revision) => ({
    action, staff:person ? {id:person.id,name:person.name,email:person.email} : null,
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
  function quoteRevisionDetail(previous,cart) {
    if(!previous)return `${cart.lines.length} configuration lines created`;
    const old=previous.cart, changes=[];
    if(!isDeepStrictEqual(old.lines,cart.lines))changes.push(`product configuration / quantity changes (${old.lines.length} → ${cart.lines.length} lines)`);
    if(!isDeepStrictEqual(old.discounts,cart.discounts))changes.push('discounts');
    if(old.fulfillment!==cart.fulfillment||!isDeepStrictEqual(old.address,cart.address)||old.deliveryFee!==cart.deliveryFee)changes.push('fulfillment details');
    if(!isDeepStrictEqual(old.customer,cart.customer))changes.push('customer details');
    return changes.join(', ')||'quote details updated';
  }
  async function syncQuoteProject(record, actor) {
    if (!record.cart.salesOpportunityId || !projectBridge) return null;
    try {
      const actual=record.activity?.find(event=>event.revision===record.revision&&event.staff?.email)?.staff||actor;
      await projectBridge(actual, {
        action:'link',id:record.cart.salesOpportunityId,record:record.number,title:`Quote · $${Number(record.subtotal).toLocaleString('en-US',{maximumFractionDigits:2})} · Rev ${record.revision}`,
        revision:String(record.revision),description:record.activity?.find(event=>event.revision===record.revision)?.detail||`Quote revision ${record.revision} · ${record.cart.lines.length} configuration lines`,
      });
      return null;
    } catch (error) { return error.message; }
  }
  async function syncCheckoutProject(record,payment,actor) {
    if (!record.cart.salesOpportunityId || !projectBridge || !payment?.orderId) return null;
    try {
      await projectBridge(actor || {name:'Customer checkout',email:'checkout@txtur.invalid'},{
        action:'attachOrder',id:record.cart.salesOpportunityId,record:payment.orderId,
        title:payment.order,revision:'checkout',description:'Shopify checkout created; payment status is tracked in Shopify.',
      });
      return null;
    } catch(error) { return error.message; }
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
        payment = {...checkout, reviewLink:linkFor(record),
          activity:{...activity('Shopify checkout created',user,record.revision),order:checkout.order}};
        save(payFile,payment);
      } catch (error) {
        if (error.safeToRetry) fs.unlinkSync(join(root,payFile));
        throw error;
      }
    }
    const projectSyncError = await syncCheckoutProject(record,payment,user ? profile(user) : null);
    if (!emailPayment) {const {activity:internal,...checkout} = payment; return {...checkout,...(projectSyncError&&{projectSyncError})};}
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
      if(record.cart.salesOpportunityId&&projectBridge){
        try{await projectBridge(profile(user),{action:'activity',id:record.cart.salesOpportunityId,label:'Payment link sent',
          eventKey:record.number+':invoice',record:record.number,description:'Payment link sent through Shopify.'});}
        catch(error){result.projectSyncError=error.message;}
      }
      return {...result,...(projectSyncError&&{projectSyncError})};
    } catch (error) {
      if (error.safeToRetry) fs.unlinkSync(join(root,invoiceFile));
      throw error;
    }
  }

  if (request.posLookup === 'quoteSendEmail') {
    if (!user) throw Error('Sign in to send a quote.');
    const origin = process.env.TXTUR_POS_ORIGIN;
    if (!origin || !/^https:\/\/[a-zA-Z0-9.-]+$/.test(origin)) throw Error('Branded quote delivery is available on the configured hosted register.');
    const [number,revision,proof] = String(request.link || '').split('.');
    const file = quoteFile(number);
    if (!file || !equal(proof,signature('review:' + number + '.' + revision)) || !fs.existsSync(join(root,file))) throw Error('This quote link is invalid.');
    const record = read(file);
    if (String(record.revision) !== revision) throw Error('Save the latest quote before sending.');
    if (!record.cart.salesOpportunityId || !projectBridge) throw Error('Save this sale to its Thread project before sending.');
    const email = record.cart.customer?.email;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || '')) throw Error('Enter a valid customer email.');
    const cc = String(request.cc || '').trim().toLowerCase();
    if (cc) {
      const recipients = central ? (await requestStaff('recipients',{session:request.session})).recipients : staff.users.filter(person=>!person.disabled && person.email);
      if (!recipients.some(person=>person.email.toLowerCase()===cc) || cc===email.toLowerCase()) throw Error('Select an eligible staff copy recipient.');
    }
    const {quoteEmail} = require('./quote-email.cjs');
    const message = quoteEmail(record,request.link,origin);
    return projectBridge(profile(user),{action:'quoteMailQueue',id:record.cart.salesOpportunityId,number,revision:record.revision,
      recipient:email,cc,subject:message.subject,body:message.body});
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
  // Comparison documents are independent of carts, invoices and payment actions.
  if (request.posLookup?.startsWith('quoteCompare')) {
    const {comparison,comparisonMaterials,comparisonItems} = require('./compare.cjs');
    if (request.posLookup === 'quoteCompareMaterials') return {materials:comparisonMaterials(configPath)};
    if (request.posLookup === 'quoteComparePreview') return {document:comparison(configPath,request.items)};
    const id=String(request.id||'');
    if (!/^CP-[a-f0-9-]{36}$/.test(id)) throw Error('Invalid comparison reference.');
    const file=id+'.compare.json';
    if (!projectBridge) throw Error('Connect the shared sales service before saving a comparison.');
    if (request.posLookup === 'quoteCompareOpen') {
      if (!fs.existsSync(join(root,file))) throw Error('Comparison could not be found.');
      const record=read(file);
      const current=await projectBridge(profile(user),{action:'get',id:record.salesOpportunityId});
      if (!current.artifacts.some(item=>item.app==='Spec Compare'&&item.record===id)) throw Error('Comparison has not finished saving. Ask the originating associate to retry.');
      return {comparison:record,opportunity:current.opportunity};
    }
    if (request.posLookup !== 'quoteCompareSave') throw Error('Unknown comparison action.');
    const current=await projectBridge(profile(user),{action:'get',id:String(request.salesOpportunityId||'')});
    const opportunity=current.opportunity;
    if (opportunity.archivedStatus) throw Error('Reopen the sales record before saving a comparison.');
    const items=comparisonItems(request.items);
    let record;
    if (fs.existsSync(join(root,file))) record=read(file);
    else {
      record={id,salesOpportunityId:opportunity.id,salesId:opportunity.salesId,title:opportunity.title,
        createdAt:new Date().toISOString(),staff:profile(user),items,document:comparison(configPath,items)};
      // Publish a complete file exclusively, so simultaneous retries resolve to the same snapshot.
      const temp=join(root,randomUUID()+'.tmp');
      fs.writeFileSync(temp,JSON.stringify(record),{mode:0o600});
      try { fs.linkSync(temp,join(root,file)); }
      catch(error){if(error.code!=='EEXIST')throw error;record=read(file);}
      finally {fs.unlinkSync(temp);}
    }
    if(record.salesOpportunityId!==opportunity.id||!isDeepStrictEqual(record.items,items))
      throw Error('This comparison was already saved with different content. Start a new comparison revision.');
    // Registry promotion and artifact linking happen in one transaction. A failed link can be retried.
    const count=new Set(record.items.flatMap(item=>item.materials)).size;
    const materialLabel=count?`${count} material${count===1?'':'s'}`:'No materials';
    const linked=await projectBridge(profile(user),{action:'linkCompare',id:opportunity.id,record:id,
      title:'Compare · '+record.document.pages.map(page=>page.title).join(', ').slice(0,145)+' · '+materialLabel,revision:'1',
      description:record.document.pages.length+' product comparison saved'});
    return {comparison:record,opportunity:linked.opportunity};
  }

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
      ![line.width,line.depth].every(value => Number.isFinite(value) && value > 0) ||
      (line.deepSeat != null && typeof line.deepSeat !== 'boolean') ||
      (line.chaiseExtension != null && ![24,28].includes(line.chaiseExtension))
    )) throw Error('Choose valid products and quantities before opening the POS.');
    let planProject;
    if(request.salesOpportunityId && projectBridge){
      const {opportunity}=await projectBridge(profile(user),{action:'get',id:request.salesOpportunityId});
      if(!opportunity.projectId||opportunity.archivedStatus)throw Error('Select an active drafting project before preparing a sale.');
      planProject=opportunity;
    }
    const email = String(planProject?.email || request.email || '').trim().slice(0,254);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw Error('Enter a valid customer email.');
    const id = randomUUID();
    save('PLAN-'+id+'.json',{
      id, owner:user.id, title:String(request.title || '').slice(0,150),
      customer:{name:String(planProject?.customer || request.client || '').trim().slice(0,120), email},
      ...(request.salesOpportunityId&&{salesOpportunityId:request.salesOpportunityId}),
      lines:lines.map(({route,name,size,width,depth,quantity,orientation,layout,chaiseExtension,deepSeat},index)=>({
        id:index,route,name,size,width,depth,quantity,orientation,layout,chaiseExtension,deepSeat,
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
  if (request.posLookup === 'quoteLatestForProject') {
    const id=String(request.salesOpportunityId||'');
    if(!/^SALE-[a-zA-Z0-9_-]{1,90}$/.test(id)||!projectBridge)throw Error('Select a valid shared Sales ID.');
    const {opportunity}=await projectBridge(profile(user),{action:'get',id});
    if(!opportunity||opportunity.id!==id)throw Error('This sales record is unavailable.');
    const latest=fs.readdirSync(root).filter(file=>/^QT-[a-f0-9-]{36}\.json$/.test(file)).map(read)
      .filter(record=>record.cart.salesOpportunityId===id)
      .sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||b.revision-a.revision)[0];
    return {quote:latest?withActivity(latest):null};
  }
  if (request.posLookup === 'quoteFind') {
    const term = String(request.search || '').trim().toLowerCase();
    const sales = new Map();
    if (projectBridge && term.length >= 2) {
      try {
        const {customers}=await projectBridge(profile(user),{action:'search',query:term});
        for(const customer of customers)for(const record of [...customer.projects,...customer.archived,...customer.leads]){
          if ([customer.name,customer.email,customer.phone,record.salesId,record.title,...record.titleAliases]
            .some(value=>String(value||'').toLowerCase().includes(term.replace(/^#/,'').trim())))sales.set(record.id,record);
        }
      } catch {}
    }
    return {quotes:fs.readdirSync(root)
      .filter(file => /^QT-[a-f0-9-]{36}\.json$/.test(file))
      .map(read).filter(record => sales.has(record.cart.salesOpportunityId) ||
        [record.number,record.cart.salesOpportunityId,record.cart.salesProjectId,record.cart.salesTitle,record.cart.customer?.name,record.cart.customer?.email]
          .some(value => String(value ?? '').toLowerCase().includes(term.replace(/^#/,''))))
      .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0,20).map(record=>{
        const project=sales.get(record.cart.salesOpportunityId);
        return {...withActivity(record),...(project&&{salesReference:{salesId:project.salesId,title:project.title}})};
      })};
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
    if (cart.salesOpportunityId && projectBridge) {
      const {opportunity} = await projectBridge(profile(user),{action:'get',id:cart.salesOpportunityId});
      if (!opportunity.projectId) throw Error('Move the lead to Drafting before saving a project quote.');
      if ((cart.salesCustomerId && cart.salesCustomerId!==opportunity.customerId) ||
          (!cart.salesCustomerId && cart.customer.email.toLowerCase()!==opportunity.email)) {
        throw Error('The quote belongs to another customer. Select the correct project.');
      }
      if(opportunity.archivedStatus)throw Error('Reopen this archived sales record in Thread before revising a quote.');
      cart.salesProjectId=opportunity.salesId;
      cart.salesTitle=opportunity.title;
      cart.salesCustomerId=opportunity.customerId;
      cart.customer={...cart.customer,name:opportunity.customer,email:opportunity.email,
        ...(opportunity.phone&&{phone:opportunity.phone})};
    }

    const location = previous?.cart.sellingLocation || (user.showroom === 'both' ? cart.sellingLocation : user.showroom);
    if (!['roanoke','richmond'].includes(location)) throw Error('Choose a selling showroom.');
    if (previous && isDeepStrictEqual(previous.cart,{...cart,sellingLocation:location})) {
      const projectSyncError=await syncQuoteProject(previous,profile(user));
      return {quote:withActivity(previous),link:linkFor(previous),...(projectSyncError&&{projectSyncError})};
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
    const event = {...activity(previous ? 'Draft updated' : 'Draft created',user,revision),detail:quoteRevisionDetail(previous,cart)};
    const record = {number,revision,updatedAt:event.at,
      activity:[...(previous ? draftActivity(previous) : []),event],
      staff:previous?.staff || profile(user),pricing,subtotal:subtotal/100,tax:tax === null ? null : tax/100,
      cart:{...cart,sellingLocation:location}};
    save(number+'.json',record);
    const projectSyncError=await syncQuoteProject(record,profile(user));
    return {quote:record, link:linkFor(record),...(projectSyncError&&{projectSyncError})};
  } finally {
    if (lock) fs.unlinkSync(lock);
  }
}

module.exports = {servePosQuotes};
