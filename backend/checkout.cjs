const {readFileSync, writeFileSync, readdirSync, mkdirSync, renameSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const {join, resolve} = require('node:path');
const {quote,customUpholsteryRate,formatTabletopCut,normalizeTabletopSize} = require('./pricing.js');
const {pricingSource} = require('./matrix-release.cjs');
const {priceDelivery} = require('./delivery.cjs');
const {saleTotals,configuredProductTitle} = require('./cart.js');

function tabletopFactorySku(product, variant, customCut, selectedSize) {
  const builds = product.tableVariants || product.tableSizes;
  if (!builds) return null;
  if (customCut && customCut.bracket !== customCut.top) return null;
  const size = product.tableVariants ? variant?.size : selectedSize ?? product.tableSizes[0]?.name;
  const codes = new Set(builds
    .filter(build => (build.size || build.name) === size)
    .map(build => build.sku).filter(Boolean));
  return codes.size === 1 ? [...codes][0] : null;
}

function materialSourcingAttributes(selection, staffDraft, configPath, library, file, perUnit, quantity) {
  if(!staffDraft) {
    if(selection?.mode==='inventory')throw Error('Plant inventory allocation requires an authorized showroom sale.');
    return [];
  }
  const source=selection || {mode:'purchase'};
  if(!['purchase','inventory'].includes(source.mode) || (source.mode==='inventory' && !/^TU\s*\d+$/i.test(source.tu||'')) || (source.mode==='purchase' && source.tu))throw Error('Choose a valid material source.');
  const ids=JSON.parse(readFileSync(join(configPath,'material-ids.json')));
  const materialId=library&&file ? ids[library]?.[file] : null;
  return [['Material source',source.mode==='inventory'?'Plant inventory':'Purchase new'],
    ['Material TU',source.mode==='inventory'?source.tu.trim():null],
    ['Material ID',materialId],
    ['Material requirement',Number.isFinite(perUnit)&&perUnit>0?String(perUnit*quantity):null],
    ['Material per unit',Number.isFinite(perUnit)&&perUnit>0?String(perUnit):null],
    ['Material unit',Number.isFinite(perUnit)&&perUnit>0?(['leather','carroll'].includes(library)?'sq ft':'yd'):null]];
}

function draftInput(configPath, cart, delivery) {
  const staffDraft = cart.staffDraft === true && ['richmond','roanoke'].includes(cart.sellingLocation);
  const pickup = cart.fulfillment === 'pickup';
  const pricing = pricingSource(configPath);
  const catalog = pricing.read('matrix.json');
  let sectionalCatalog;
  const getSectionalCatalog = () => sectionalCatalog ??=
    pricing.read('sectional-components.json');
  if (!Array.isArray(cart.lines) || !cart.lines.length || cart.lines.length > 40) {
    throw Error('Add at least one configured product to checkout.');
  }
  function burchSwatch(file) {
    if (!staffDraft) throw Error('Burch fabrics are available through the sales register.');
    const catalog = JSON.parse(readFileSync(join(configPath,'burch-swatches.json')));
    const swatch = catalog.find(sample => sample.file === file);
    if (!swatch) throw Error('Choose a valid Burch swatch.');
    return swatch;
  }
  function carrollSwatch(file) {
    if (!staffDraft) throw Error('Carroll Leather is available through the sales register.');
    const samples = JSON.parse(readFileSync(join(configPath,'carroll-swatches.json')));
    const swatch = samples.find(sample => sample.file === file);
    if (!swatch) throw Error('Choose a valid Carroll Leather swatch.');
    return swatch;
  }
  const lineItems = cart.lines.map(line => {
    const quantity = line.quantity ?? 1;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) throw Error('Enter a quantity from 1 to 999.');
    const pricedLine = (title, amount, attributes) => draftLine(title,amount,line.amount,attributes,quantity);
    if (line.consoleBuild) {
      const {consoleQuote}=require(resolve(configPath,'console-model.mjs'));
      const prices=pricing.read('console-prices.json');
      const built=consoleQuote(prices,line.consoleBuild);
      return pricedLine(built.title,built.amount,built.details);
    }
    if (staffDraft && !line.product && !line.sectional && typeof line.title === 'string' && line.title.trim()) {
      return pricedLine(line.title.trim().slice(0, 200), line.amount, []);
    }
    if (line.sectional) {
      const {sectionalQuote} = require(resolve(configPath, 'sectional-order.mjs'));
      const build = line.sectional;
      const {title, amount, details, components, catalogPriced} = sectionalQuote(getSectionalCatalog(), build, catalog, quote);
      const {assembleLinear, sectionalCatalogMatch} = require(resolve(configPath,'linear-sofa.mjs'));
      const {assemble} = require(resolve(configPath,'sectional-engine.mjs'));
      const {assembleBlock} = require(resolve(configPath,'sectional-block.mjs'));
      const {sectionalRequirement} = require(resolve(configPath,'material-inventory.mjs'));
      const block=build.system==='block';
      const layout={...build.layout,family:build.family,block};
      const geometry=layout.shape==='straight' ? assembleLinear(getSectionalCatalog(),layout)
        : block?assembleBlock(getSectionalCatalog(),{...layout,enforceRunLimit:true},build.assembly)
        : assemble(getSectionalCatalog(),{...layout,enforceRunLimit:true});
      let factorySku;
      if(catalogPriced&&!block){
        const match=sectionalCatalogMatch(catalog,quote,build,geometry);
        factorySku=match&&(match.deep?match.variant.deepSku:match.variant.sku);
      }
      const perUnit=sectionalRequirement(getSectionalCatalog(),geometry,block,build.cover,{matrix:catalog,quote,build});
      const swatch = build.cover === 'burch' ? burchSwatch(build.swatchFile) :
        build.cover === 'carroll' ? carrollSwatch(build.swatchFile) :
        JSON.parse(readFileSync(join(configPath,build.cover === 'leather' ? 'leathers.json' : 'swatches.json')))
          .find(sample => sample.file === build.swatchFile);
      if (!swatch) throw Error('Choose an upholstery swatch for this sectional.');
      return pricedLine(configuredProductTitle(title,build.system==='sofa'&&build.layout.depth===40), amount, [
        ...details, ['Factory SKU', factorySku], ...(build.system==='sofa'&&build.layout.depth===40?[['Seat depth','Deep']]:[]), ['Swatch', `${swatch.pattern} · ${swatch.color}`], ['Burch SKU', build.cover === 'burch' && swatch.sku], ...materialSourcingAttributes(build.materialSourcing,staffDraft,configPath,build.cover,build.swatchFile,perUnit,quantity), ...componentDetails(components),
      ]);
    }
    const product = Object.hasOwn(catalog.products, line.product) && catalog.products[line.product];
    if (!product || !line.selections || typeof line.selections !== 'object') throw Error('Unknown configuration.');
    if (product.shopHidden) throw Error('This product is currently unavailable. Remove it from your cart.');
    if (product.skuHold) throw Error(product.skuHold);
    const options = {...line.selections,top:normalizeTabletopSize(product,line.selections.top)};
    const solidTable = ['German Beech','White Oak'].includes(product.tabletopMaterial);
    const varnishes = ['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout'];
    if (solidTable && options.tableVarnish != null && !varnishes.includes(options.tableVarnish)) {
      throw Error('Choose an available wood varnish.');
    }
    const lvlTable = product.tabletopMaterial === 'German Beech LVL' ||
      (product.tableSizes && product.title.startsWith('LVL '));
    if (lvlTable && options.finish != null && !['clear','white'].includes(options.finish)) {
      throw Error('Choose Osmo Clear or Osmo White for German Beech LVL.');
    }
    const custom = options.customUpholstery;
    let customRate;
    if (custom != null) {
      if (!staffDraft || !product.fabric || options.seatStyle === 'belted') {
        throw Error('Custom upholstery requires an upholstered sales register configuration.');
      }
      customRate = customUpholsteryRate(custom,catalog);
      if (!['vendor','type','color'].every(key => typeof custom[key] === 'string' &&
          custom[key].trim() && custom[key].length <= 100) || !Number.isFinite(customRate.rate)) {
        throw Error('Enter valid custom upholstery and pricing details.');
      }
    }
    if (options.kickplate != null && !product.kickplates?.includes(options.kickplate)) {
      throw Error('Choose an available kickplate finish.');
    }
    if (options.belt != null && !product.beltColors?.includes(options.belt)) {
      throw Error('Choose an available belt color.');
    }
    const carroll = options.carrollSwatch && carrollSwatch(options.carrollSwatch);
    if (carroll && (options.material !== 'leather' || !product.fabric)) throw Error('Choose a leather configuration for Carroll.');
    const burch = options.burchSwatch && burchSwatch(options.burchSwatch);
    if (burch && (options.material !== 'crypton' || !product.fabric)) throw Error('Choose a fabric configuration for Burch.');
    const {amount, variant, deep, leather, factoryPending, customCut, detail} = quote(product, catalog, options);
    if (options.customCut != null && !customCut) throw Error(detail);
    const manualFactory = factoryPending && product.allowManualFactoryIdentification === true && variant && Number.isFinite(amount);
    if (factoryPending && !manualFactory) throw Error('This chaise configuration needs a confirmed factory SKU before ordering.');
    const componentCodes = product.modulePricing?.codes;
    const modules = [];
    if (componentCodes?.length > 1) {
      const source = getSectionalCatalog();
      for (const code of componentCodes) {
        const mirror = variant.orientation === 'Long Right' && product.default.orientation === 'Long Left' ||
          variant.orientation === 'Long Left' && product.default.orientation === 'Long Right';
        const mirrored = mirror ? code.replace(/-[LR]$/, end => end === '-L' ? '-R' : '-L') : code;
        const part = source[deep && code === 'SS-CORNER-36' ? '80440D' : mirrored];
        if (!part) throw Error('A catalog sectional module needs review.');
        modules.push(part.name);
      }
    }
    const finishSpecies = options.legWood || variant.wood;
    const hasWoodFinish = product.legs || product.frameWood || product.frameFinish || product.woodDetailFinish;
    const selectableWood = ['German Beech','White Oak','Oak'].includes(finishSpecies);
    if (hasWoodFinish && selectableWood && options.legFinish != null && !varnishes.includes(options.legFinish)) {
      throw Error('Choose an available wood varnish.');
    }
    const legFinish = hasWoodFinish && (selectableWood ? options.legFinish || 'Clear Coat' : 'Clear Coat');
    const dimensions = deep ? variant.deepDimensions : variant.dimensions;
    const tabletopSku = tabletopFactorySku(product, variant, customCut, options.top);
    const library=options.burchSwatch?'burch':options.carrollSwatch?'carroll':leather?'leather':'fabric';
    const swatchFile=options.burchSwatch||options.carrollSwatch||options.leatherSwatch||options.fabricSwatch;
    const {productRequirement}=require(resolve(configPath,'material-inventory.mjs'));
    const perUnit=productRequirement(product,variant,deep,library);
    const sourcing=product.fabric&&variant.seatStyle!=='belted'
      ? materialSourcingAttributes(options.materialSourcing,staffDraft,configPath,library,swatchFile,perUnit,quantity)
      : [];
    const attributes = [
      ['Cushion layout', variant.layout],
      ['Orientation', variant.orientation],
      ['Chaise extension', product.chaiseExtensions && `${options.chaiseExtension ?? variant.verifiedChaiseExtension}″`],
      ['Seat depth', deep ? 'Deep' : (manualFactory || variant.dimensions.seatDepth) && 'Standard'],
      ['Overall dimensions', manualFactory && [
        dimensions?.width && `${dimensions.width}″ W`,
        dimensions?.depth && `${dimensions.depth}″ D`,
        dimensions?.height && `${dimensions.height}″ H`,
      ].filter(Boolean).join(' × ')],
      ['Seat feel', product.inserts ? (options.insert === 'spring' ? 'Spring Core' : 'High-Tech Foam') :
        product.fixedFoam && 'High-Tech Foam'],
      ['Seat style', variant.seatStyle === 'belted' ? 'Webbed' : variant.seatStyle === 'upholstered' ? 'Upholstered' : null],
      ['Upholstery', variant.seatStyle !== 'belted' && (custom ? 'Custom upholstery' : product.fabric && (leather ? (carroll ? 'Carroll Leather' : 'Moore & Giles Leather') : burch ? 'Burch Fabric' : 'Crypton Home Performance Fabric'))],
      ['Upholstery vendor', custom?.vendor],
      ['Upholstery type', custom?.type],
      ['Upholstery color', custom?.color],
      ['Upholstery grade', customRate?.label],
      ['Swatch', variant.seatStyle !== 'belted' && !custom && (carroll || burch ? `${(carroll || burch).pattern} · ${(carroll || burch).color}` : line.swatch)],
      ['Burch SKU', burch?.sku],
      ...sourcing,
      ['Kickplate', options.kickplate],
      ['Belt color', !(product.title.startsWith('Brave Backless') && variant.seatStyle === 'upholstered') && options.belt],
      ['Leg shape', options.legShape || product.legs?.shapes[0]],
      ['Wood species', finishSpecies === 'Oak' ? 'White Oak' : finishSpecies !== 'N/A' && finishSpecies],
      ['Finish', lvlTable ? options.finish==='white'?'Osmo White':'Osmo Clear' :
        solidTable ? options.tableVarnish || 'Clear Coat' : legFinish || options.finish],
      ['Tabletop', customCut?.top || (product.tableVariants ? variant.size : options.top)],
      ['Custom cut', customCut && formatTabletopCut(customCut)],
      ['Tabletop material', product.tabletopMaterial || (product.tableSizes && lvlTable ? 'German Beech LVL' : null)],
      ['Leg style', product.tableVariants && ({steel:'Matte Black Steel',wood:`Wood · ${product.tableLegWood}`}[variant.leg]
        || 'Leg style to confirm')],
      ['Finished height', product.tableVariants && `${variant.dimensions.height}″`],
      ['Factory tabletop SKU', tabletopSku],
      ['Factory review', manualFactory ? 'Assign factory SKU after configuration review' :
        (product.tableVariants || product.tableSizes) && !tabletopSku && 'Match tabletop SKU in Airtable'],
      ['Factory SKU', !product.tableVariants && !product.tableSizes && !manualFactory && (deep ? variant.deepSku : variant.sku)],
      ...componentDetails(modules),
    ];
    return pricedLine(configuredProductTitle(product.title,deep), amount, attributes);
  });
  const input = {lineItems, tags:['TXTUR Configurator Pilot'], presentmentCurrencyCode:'USD'};
  if (pickup) {
    for (const line of lineItems) line.requiresShipping = false;
    input.note = 'Fulfillment: Roanoke warehouse pickup';
  }
  if (delivery) {
    const {address, fee} = delivery;
    input.shippingAddress = {
      address1:address.street, city:address.city, provinceCode:address.state,
      zip:address.zip, countryCode:'US',
    };
    input.shippingLine = {
      title:'Delivery & Installation',
      priceWithCurrency:{amount:fee.toFixed(2), currencyCode:'USD'},
    };
  }
  if (staffDraft) {
    const location = cart.sellingLocation === 'richmond' ? 'Richmond showroom' : 'Roanoke showroom';
    input.tags.push('TXTUR POS Test');
    input.customAttributes = [{key:'TXTUR selling location', value:location}];
    if (typeof cart.customer?.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cart.customer.email)) {
      input.email = cart.customer.email;
    }
  } else if (cart.includeDraftTotals === true && cart.sellingLocation === 'richmond') {
    input.tags.push('TXTUR Richmond POS Test');
    input.customAttributes = [{key:'TXTUR selling location', value:'Richmond showroom'}];
  }
  return input;
}

function componentDetails(modules) {
  return modules.map((name, index) => [`Component ${index + 1}`, name]);
}

function draftLine(title, amount, displayedAmount, details, quantity) {
  if (!Number.isFinite(amount) || amount <= 0 || amount !== displayedAmount) {
    throw Error('A price changed or needs review. Remove and re-add that item before checkout.');
  }
  return {
    title, quantity, taxable: true, requiresShipping: true,
    originalUnitPriceWithCurrency: {amount: amount.toFixed(2), currencyCode: 'USD'},
    customAttributes: details.filter(([, value]) => typeof value === 'string' && value)
      .map(([key, value]) => ({key, value: value.slice(0, 255)})),
  };
}

async function shopifyJson(response, action) {
  const body = await response.text();
  try { return JSON.parse(body); }
  catch {
    if (/invalid (?:api key|client|credentials)|unrecognized login|wrong password/i.test(body))
      throw Error('Shopify rejected the app credentials. Check that both values are from the installed TXTUR Sales Register app.');
    if (/not installed|app_not_installed/i.test(body))
      throw Error('Shopify reports that the app is not installed on the TXTUR store.');
    if (/same organization|client_credentials is not allowed/i.test(body))
      throw Error('Shopify only allows this app sign-in when the app and store are in the same organization.');
    throw Error(`Shopify returned an unreadable response during ${action} (HTTP ${response.status}).`);
  }
}

async function shopifyToken(shop, {token, clientId, clientSecret}, request, scope = 'write_draft_orders') {
  if (token) return token;
  if (!clientId || !clientSecret) return null;
  const response = await request(`https://${shop}/admin/oauth/access_token`, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: {'Content-Type': 'application/x-www-form-urlencoded'},
    body: new URLSearchParams({
      grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret,
    }),
  });
  const result = await shopifyJson(response, 'app sign-in');
  if (!response.ok || !result.access_token) throw Error('Shopify could not authenticate the TXTUR app. Check that it is installed on this store.');
  const grants = new Set(result.scope?.split(',') || []);
  if (!grants.has(scope) && !(scope.startsWith('read_') && grants.has(scope.replace('read_', 'write_')))) {
    throw Error('The TXTUR app still needs Shopify’s ' + scope + ' permission.');
  }
  return result.access_token;
}

async function createDraft(configPath, cart, connection, request = fetch, includeTotals = false) {
  const {shop} = connection;
  let delivery;
  if (cart.fulfillment === 'delivery') {
    delivery = await priceDelivery(cart.address, request);
    if (delivery.fee !== cart.deliveryFee) throw Error('The delivery fee changed. Check your address again.');
    if (delivery.fee === null) throw Error('This address needs a manual delivery quote before checkout.');
  }
  const input = draftInput(configPath, cart, delivery);
  if (!shop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) {
    throw Error('Shopify checkout needs a connected store before this cart can be paid.');
  }
  const token = await shopifyToken(shop, connection, request);
  if (!token) throw Error('Shopify checkout needs a connected store before this cart can be paid.');
  const retailUpdate = cart.staffDraft === true && /^\d+$/.test(cart.draftId || '');
  const operation = retailUpdate ? 'draftOrderUpdate' : 'draftOrderCreate';
  const id = retailUpdate ? 'gid://shopify/DraftOrder/' + cart.draftId : undefined;
  if (id) {
    const previous = await shopifyQuery(shop, token, `query ($id: ID!) {
      draftOrder(id:$id) { status }
    }`, {id}, request);
    if (!['OPEN', 'INVOICE_SENT'].includes(previous.draftOrder?.status)) {
      throw Error('This Shopify draft is no longer open.');
    }
  }
  const data = await shopifyQuery(shop, token,
    `mutation SaveDraft($input: DraftOrderInput!${id ? ', $id: ID!' : ''}) {
      ${operation}(input:$input${id ? ', id:$id' : ''}) {
        draftOrder {
          invoiceUrl name legacyResourceId
          totalShippingPriceSet { shopMoney { amount } }
          totalTaxSet { shopMoney { amount } }
          totalPriceSet { shopMoney { amount } }
        }
        userErrors { message }
      }
    }`, {input, ...(id && {id})}, request);
  const result = data[operation];
  if (result?.userErrors?.length || !result?.draftOrder?.invoiceUrl) {
    throw Error('Shopify did not save the draft. Check permissions and draft status.');
  }
  const url = new URL(result.draftOrder.invoiceUrl);
  if (url.protocol !== 'https:') throw Error('Shopify did not return an HTTPS checkout link.');
  if (!includeTotals) return url.href;
  const draft = result.draftOrder;
  return {url:url.href, name:draft.name, draftId:draft.legacyResourceId, shipping:draft.totalShippingPriceSet.shopMoney.amount,
    tax:draft.totalTaxSet.shopMoney.amount, total:draft.totalPriceSet.shopMoney.amount};
}

async function createQuoteOrder(configPath, record, connection, request = fetch) {
  const {shop} = connection;
  const safe = message => Object.assign(new Error(message), {safeToRetry:true});
  if (!shop || !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop)) throw safe('Connect the Shopify app before taking payment.');
  const cart = record.cart;
  let input, token;
  try {
    input = draftInput(configPath,{...cart,staffDraft:true},cart.fulfillment === 'delivery'
      ? {address:cart.address,fee:cart.deliveryFee} : undefined);
    token = await shopifyToken(shop,connection,request,'write_orders');
  } catch (error) { throw safe(error.message); }
  if (!token) throw safe('Connect the Shopify app before taking payment.');
  const money = cents => ({shopMoney:{amount:(cents/100).toFixed(2),currencyCode:'USD'}});
  const pricing = saleTotals(cart.lines,cart.discounts,cart.fulfillment === 'delivery' ? cart.deliveryFee : null);
  if (pricing.merchandise !== Math.round(record.subtotal*100)) {
    throw safe('The saved price changed. Ask TXTUR to review this quote.');
  }
  const outOfState = cart.fulfillment === 'delivery' && cart.address.state !== 'VA';
  const rate = outOfState ? 0 : cart.sellingLocation === 'richmond' ? .06 : .053;
  let running = 0;
  const lineItems = input.lineItems.flatMap((line,index) => {
    const extended = pricing.lineNets[index];
    const unit = Math.floor(extended/line.quantity);
    const extra = extended % line.quantity;
    const original = Math.round(Number(line.originalUnitPriceWithCurrency.amount)*100);
    const discount = original * line.quantity - extended;
    const attributes = Object.fromEntries(line.customAttributes.map(({key,value})=>[key,value]));
    if (discount) attributes['Original unit price']=(original/100).toFixed(2);
    attributes['TXTUR Quote']=record.number;
    if (Number.isInteger(record.revision)) attributes['TXTUR Quote Revision']=String(record.revision);
    attributes['TXTUR Line']=String(index+1);
    if(cart.salesProjectId) attributes['TXTUR Sale ID']='SALES-'+cart.salesProjectId;
    if(record.staff?.name) attributes['TXTUR Sale Owner']=record.staff.name;
    if(record.staff?.email) attributes['TXTUR Owner Email']=record.staff.email;
    attributes['TXTUR Showroom']=cart.sellingLocation;
    attributes['TXTUR Fulfillment']=cart.fulfillment;
    if(cart.fulfillment==='delivery'){
      attributes['TXTUR Delivery fee']=String(cart.deliveryFee);
      if(cart.manualDelivery===true) attributes['TXTUR Manual Delivery']='Yes';
    }
    const priceGroups = extra ? [[unit+1,extra],[unit,line.quantity-extra]] : [[unit,line.quantity]];
    return priceGroups.map(([price,quantity]) => {
      const properties = Object.entries(attributes).map(([name,value])=>({name,value}));
      const requirement=properties.find(p=>p.name==='Material requirement');
      if(requirement && attributes['Material per unit']) requirement.value=String(Number(attributes['Material per unit'])*quantity);
      const subtotal = price*quantity;
      const tax = Math.round((running+subtotal)*rate) - Math.round(running*rate);
      running += subtotal;
      return {title:line.title,quantity,taxable:true,requiresShipping:line.requiresShipping,
        priceSet:money(price),properties,
        taxLines:outOfState ? [] : [{title:'Virginia sales tax',rate,priceSet:money(tax)}]};
    });
  });
  if (Math.round(running*rate) !== Math.round(record.tax*100)) throw safe('Ask TXTUR to confirm the quote tax before paying.');
  const customerId = cart.customer.shopifyId;
  const order = {
    currency:'USD',financialStatus:'PENDING',taxesIncluded:false,email:cart.customer.email,
    tags:['TXTUR POS',record.number,...(cart.salesProjectId ? ['SALES-'+cart.salesProjectId,cart.salesOpportunityId] : []),...(record.staff?.name ? [record.staff.name] : [])], note:`${record.number} · ${cart.sellingLocation} showroom · ${cart.fulfillment}`,
    ...(typeof customerId === 'string' && /^gid:\/\/shopify\/Customer\/\d+$/.test(customerId)
      ? {customer:{toAssociate:{id:customerId}}} : {}),
    ...(input.shippingAddress && {shippingAddress:{...input.shippingAddress,
      ...(cart.customer.unit && {address2:cart.customer.unit}),
      ...(cart.customer.firstName && {firstName:cart.customer.firstName}),
      ...(cart.customer.lastName && {lastName:cart.customer.lastName})},
      shippingLines:[{title:'Delivery & Installation',priceSet:money(pricing.deliveryNet)}]}),
    lineItems,
  };
  const data = await shopifyQuery(shop,token,`mutation ($order:OrderCreateOrderInput!, $options:OrderCreateOptionsInput) {
    orderCreate(order:$order,options:$options) {
      order { id name currentTotalTaxSet { shopMoney { amount } }
        currentTotalPriceSet { shopMoney { amount } }
        paymentCollectionDetails { additionalPaymentCollectionUrl } }
      userErrors { message }
    }
  }`,{order,options:{sendReceipt:false,sendFulfillmentReceipt:false,inventoryBehaviour:'BYPASS'}},request);
  const result = data.orderCreate?.order;
  if (!result) throw safe('Shopify could not create the order. Ask TXTUR to verify the customer and delivery details.');
  const expectedTotal = record.subtotal + record.tax + pricing.deliveryNet/100;
  const url = result.paymentCollectionDetails?.additionalPaymentCollectionUrl;
  if (!url || new URL(url).origin !== 'https://' + shop ||
      Math.round(Number(result.currentTotalTaxSet.shopMoney.amount)*100) !== Math.round(record.tax*100) ||
      Math.round(Number(result.currentTotalPriceSet.shopMoney.amount)*100) !== Math.round(expectedTotal*100)) {
    throw Error('Shopify created an order that needs a staff review before payment.');
  }
  return {url,order:result.name,orderId:result.id};
}

async function sendQuoteInvoice(orderId, email, connection, request = fetch) {
  const {shop} = connection;
  const safe = message => Object.assign(new Error(message), {safeToRetry:true});
  if (!/^gid:\/\/shopify\/Order\/\d+$/.test(orderId || '')) {
    throw safe('This order was created before payment links could be emailed here. Send its invoice from Shopify.');
  }
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop || '')) {
    throw safe('Connect the Shopify app before sending a payment link.');
  }
  let token;
  try { token = await shopifyToken(shop,connection,request,'write_orders'); }
  catch (error) { throw safe(error.message); }
  if (!token) throw safe('Connect the Shopify app before sending a payment link.');
  const data = await shopifyQuery(shop,token,`mutation ($id:ID!, $email:EmailInput) {
    orderInvoiceSend(id:$id,email:$email) { order { id } userErrors { message } }
  }`,{id:orderId,email:{to:email}},request);
  const invoice = data.orderInvoiceSend;
  if (invoice?.userErrors?.length) throw safe(invoice.userErrors[0].message);
  if (invoice?.order?.id !== orderId) throw Error('Shopify could not confirm invoice delivery. Check the order timeline.');
}

async function shopifyQuery(shop, token, query, variables, request = fetch) {
  const response = await request(`https://${shop}/admin/api/2026-10/graphql.json`, {
    method:'POST', signal:AbortSignal.timeout(20000),
    headers:{'Content-Type':'application/json', 'X-Shopify-Access-Token':token},
    body:JSON.stringify({query, variables}),
  });
  const payload = await shopifyJson(response, 'the order request');
  if (!response.ok || payload.errors?.length || !payload.data) {
    if (payload.errors?.some(error => /protected customer data/i.test(error.message || ''))) {
      throw Error('Shopify still requires protected customer data access for this app.');
    }
    if (payload.errors?.some(error => error.extensions?.code === 'ACCESS_DENIED' || /access denied/i.test(error.message || ''))) {
      throw Error('Shopify denied access. Check that the store approved the app’s updated permissions.');
    }
    if (payload.errors?.some(error => error.extensions?.code === 'undefinedField')) {
      const names = payload.errors.map(error => error.extensions?.fieldName).filter(name => /^[A-Za-z][A-Za-z0-9]*$/.test(name || ''));
      throw Error('Shopify did not recognize the requested fields: ' + names.join(', ') + '.');
    }
    throw Error('Shopify could not complete the request. Check the connection and app permissions.');
  }
  return payload.data;
}

async function findCustomers(connection, search) {
  const term = String(search || '').trim();
  if (term.length < 3 || term.length > 100) throw Error('Enter at least three characters.');
  const {shop} = connection;
  const token = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop || '')
    && await shopifyToken(shop, connection, fetch, 'read_customers');
  if (!token) throw Error('Connect the Shopify test app first.');
  const customers = await shopifyQuery(shop, token, `query ($search: String!) {
    customers(first:10, query:$search) {
      nodes { id firstName lastName defaultEmailAddress { emailAddress } defaultPhoneNumber { phoneNumber } defaultAddress { address1 address2 city provinceCode zip countryCodeV2 } }
    }
  }`, {search:'"' + term.replace(/[^\p{L}\p{N}@. +_-]/gu, ' ').trim() + '"'});
  return customers.customers.nodes.map(record => ({
    id:record.id, firstName:record.firstName || '', lastName:record.lastName || '',
    email:record.defaultEmailAddress?.emailAddress || '', phone:record.defaultPhoneNumber?.phoneNumber || '',
    ...(record.defaultAddress?.countryCodeV2 === 'US' && {
      street:record.defaultAddress.address1 || '', unit:record.defaultAddress.address2 || '',
      city:record.defaultAddress.city || '', state:record.defaultAddress.provinceCode || '', zip:record.defaultAddress.zip || '',
    }),
  }));
}

async function saveCustomerAddress(connection, cart) {
  const {shop} = connection;
  if (!/^gid:\/\/shopify\/Customer\/\d+$/.test(cart.customerId || '')) throw Error('Select a Shopify customer first.');
  const fields = Object.fromEntries(['street', 'unit', 'city', 'state', 'zip'].map(name =>
    [name, String(cart.address?.[name] || '').trim()]));
  if (!fields.street || fields.street.length > 120 || fields.unit.length > 80 ||
      !fields.city || fields.city.length > 80 || !/^[A-Z]{2}$/.test(fields.state) || !/^\d{5}$/.test(fields.zip)) {
    throw Error('Enter a complete US shipping address.');
  }
  const token = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(shop || '') &&
    await shopifyToken(shop, connection, fetch, 'write_customers');
  if (!token) throw Error('Connect the Shopify test app first.');
  const data = await shopifyQuery(shop, token, `mutation ($customer: ID!, $address: MailingAddressInput!) {
    customerAddressCreate(customerId:$customer, address:$address, setAsDefault:true) {
      address { id }
      userErrors { message }
    }
  }`, {customer:cart.customerId, address:{address1:fields.street, address2:fields.unit,
    city:fields.city, provinceCode:fields.state, zip:fields.zip, countryCode:'US'}});
  if (!data.customerAddressCreate?.address?.id || data.customerAddressCreate.userErrors.length) {
    throw Error('Shopify did not save the new default address.');
  }
  return {saved:true};
}

function draftRecords(configPath) {
  return resolve(configPath, '..', '..', 'pos-drafts');
}

function findDrafts(configPath, search) {
  const term = String(search || '').trim().toLowerCase();
  if (term.length < 2) throw Error('Enter a draft number or customer.');
  const directory = draftRecords(configPath);
  mkdirSync(directory, {recursive:true, mode:0o700});
  return readdirSync(directory).filter(file => /^\d+\.json$/.test(file)).map(file =>
    JSON.parse(readFileSync(join(directory,file),'utf8')))
    .filter(record => [record.name, record.cart.customer?.email, record.cart.customer?.name]
      .some(value => value?.toLowerCase().includes(term)))
    .sort((a,b) => b.savedAt - a.savedAt).slice(0,10);
}

function rememberDraft(configPath, cart, result) {
  const directory = draftRecords(configPath);
  mkdirSync(directory, {recursive:true, mode:0o700});
  const temp = join(directory, randomUUID() + '.tmp');
  writeFileSync(temp, JSON.stringify({name:result.name, draftId:result.draftId, cart, savedAt:Date.now()}), {mode:0o600});
  renameSync(temp, join(directory, result.draftId + '.json'));
}

module.exports = {draftInput, createDraft, createQuoteOrder, sendQuoteInvoice, tabletopFactorySku};

if (require.main === module) {
  (async () => {
    const cart = JSON.parse(readFileSync(0, 'utf8'));
    const configPath = process.argv[2];
    const connection = {
      shop:process.env.TXTUR_SHOPIFY_STORE, token:process.env.TXTUR_SHOPIFY_ADMIN_TOKEN,
      clientId:process.env.TXTUR_SHOPIFY_CLIENT_ID, clientSecret:process.env.TXTUR_SHOPIFY_CLIENT_SECRET,
    };
    if (cart.posLookup === 'quoteShopifyStatus') {
      if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(connection.shop || '')) {
        throw Error('Connect the Shopify app before taking payment.');
      }
      const token = await shopifyToken(connection.shop,connection,fetch,'write_orders');
      if (!token) throw Error('Connect the Shopify app before taking payment.');
      await shopifyQuery(connection.shop,token,'query { shop { id } }',{});
      console.log(JSON.stringify({connected:true}));
      return;
    }
    if (cart.posLookup === 'quoteSalesBridge') {
      const {servePosQuotes} = require('./pos-quotes.cjs');
      const {staff} = await servePosQuotes(configPath,{posLookup:'quoteStaffStatus',session:cart.session});
      if (!staff) throw Error('Sign in to the register before linking a Sales opportunity.');
      const allowed=new Set(['list','search','get','create','promote','updateCustomer','customerHistory','rename','assign','reopen','quoteRead','introductionSubmit']);
      if(!allowed.has(cart.request?.action))throw Error('Unsupported Sales action.');
      if(cart.request.action!=='quoteRead'){
        const {requestProject}=require('./project-link.cjs');
        const data=await requestProject(staff,cart.request);
        console.log(JSON.stringify(data));return;
      }
      let response;
      try {
        const bridgeHeaders={'Content-Type':'application/json',Origin:'http://127.0.0.1:60445'};
        const isEmailQuote=cart.request.action==='quoteRead';
        if (isEmailQuote) {
          bridgeHeaders['X-TXTUR-Sales']=readFileSync(process.env.TXTUR_EMAIL_QUOTE_TOKEN_FILE || resolve(__dirname,'../../Thread/thread-beta/.sales-bridge/token'),'utf8');
        }
        response=await fetch((process.env.TXTUR_EMAIL_QUOTE_URL || 'http://127.0.0.1:60472')+'/sales',{
          method:'POST',headers:bridgeHeaders,
          body:JSON.stringify(cart.request),signal:AbortSignal.timeout(4000)
        });
      }catch{throw Error(cart.request.action==='quoteRead'?'The local email quote service is unavailable.':'The local Sales link service is unavailable.');}
      const data=await response.json();
      if(!response.ok)throw Error(data.error||'Sales could not link this record.');
      console.log(JSON.stringify(data));return;
    }
    if (/^quote[A-Z]/.test(cart.posLookup || '')) {
      const {servePosQuotes} = require('./pos-quotes.cjs');
      console.log(JSON.stringify(await servePosQuotes(configPath, cart, draftInput, record => createQuoteOrder(configPath,record,connection),
        (orderId,email) => sendQuoteInvoice(orderId,email,connection), require('./project-link.cjs').requestProject)));
      return;
    }
    if (['customers','saveCustomerAddress'].includes(cart.posLookup)) {
      const {servePosQuotes} = require('./pos-quotes.cjs');
      const {staff} = await servePosQuotes(configPath,{posLookup:'quoteStaffStatus',session:cart.session});
      if (!staff) throw Error('Sign in to the register before accessing Shopify customers.');
    }
    if (cart.posLookup === 'customers') {
      console.log(JSON.stringify({customers:await findCustomers(connection, cart.search)}));
      return;
    }
    if (cart.posLookup === 'saveCustomerAddress') {
      console.log(JSON.stringify(await saveCustomerAddress(connection, cart)));
      return;
    }
    if (cart.posLookup === 'drafts') {
      console.log(JSON.stringify({drafts:findDrafts(configPath, cart.search)}));
      return;
    }
    if (cart.staffDraft === true && cart.draftId &&
        (!/^\d+$/.test(cart.draftId) || !findDrafts(configPath, cart.draftName).some(record => record.draftId === cart.draftId))) {
      throw Error('Open the saved TXTUR draft before updating it.');
    }
    const result = await createDraft(configPath, cart, connection, fetch, cart.includeDraftTotals === true);
    if (cart.staffDraft === true && result.draftId) rememberDraft(configPath, cart, result);
    console.log(JSON.stringify(typeof result === 'string' ? {url:result} : result));
  })().catch(error => {
    console.log(JSON.stringify({error:error.message}));
    process.exitCode = 1;
  });
}
