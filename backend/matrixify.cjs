const {priceDelivery} = require('./delivery.cjs');
const {readFileSync} = require('node:fs');
const {randomUUID} = require('node:crypto');
const {setTimeout: delay} = require('node:timers/promises');
const {draftInput} = require('./checkout.cjs');

const endpoint = 'https://mcp.matrixify.app/mcp?shop=txtur-living';
const csv = rows => rows.map(row => row.map(value => '"' + String(value ?? '').replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n';

async function connect(token, request = fetch) {
  let id = 0;
  const headers = {
    Authorization: 'Bearer ' + token, Accept: 'application/json, text/event-stream',
    'Content-Type': 'application/json',
  };
  async function rpc(method, params, notification = false) {
    const body = {jsonrpc:'2.0', method, params};
    if (!notification) body.id = ++id;
    const response = await request(endpoint, {method:'POST', headers, redirect:'error',
      signal:AbortSignal.timeout(15000), body:JSON.stringify(body)});
    if (!response.ok) throw Error('Matrixify returned HTTP ' + response.status + '.');
    const session = response.headers.get('mcp-session-id');
    if (session) headers['Mcp-Session-Id'] = session;
    if (notification) return;
    const raw = await response.text();
    const messages = response.headers.get('content-type')?.includes('text/event-stream')
      ? raw.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => JSON.parse(line.slice(5)))
      : [JSON.parse(raw)];
    const message = messages.find(reply => reply.id === body.id);
    if (!message || message.error) throw Error('Matrixify rejected ' + method + '.');
    return message.result;
  }
  const initialized = await rpc('initialize', {protocolVersion:'2025-03-26', capabilities:{},
    clientInfo:{name:'TXTUR Checkout Pilot',version:'1.0'}});
  headers['MCP-Protocol-Version'] = initialized.protocolVersion;
  await rpc('notifications/initialized', {}, true);
  const list = await rpc('tools/list', {});
  const tools = new Map(list.tools.map(tool => [tool.name, tool.inputSchema]));
  async function call(name, args = {}) {
    if (!tools.has(name)) throw Error('Matrixify does not offer ' + name + ' on this connection.');
    const reply = await rpc('tools/call', {name, arguments:args});
    if (reply.isError) {
      const message = (reply.content || []).find(item => item.type === 'text')?.text;
      throw Error('Matrixify could not complete ' + name + (message ? ': ' + message.slice(0, 300) : '.'));
    }
    if (reply.structuredContent) return reply.structuredContent;
    for (const part of reply.content || []) {
      if (part.type !== 'text') continue;
      try { return JSON.parse(part.text); } catch {}
    }
    return reply.content;
  }
  return {tools, call};
}

function makeDraftCsv(configPath, cart, reference, delivery) {
  const {lineItems} = draftInput(configPath, cart);
  const pickup = cart.fulfillment === 'pickup';
  const quoted = delivery?.fee === null;
  const tags = quoted ? reference + ',TXTUR-Delivery-Quote' : reference;
  const address = delivery?.address;
  const customer = cart.customer;
  const email = String(customer?.email ?? '').trim();
  if (customer && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
    throw Error('Enter a valid customer email.');
  }
  const name = String(customer?.name ?? '').trim().slice(0,120);
  const phone = String(customer?.phone ?? '').trim().slice(0,40);
  const savedAddressMatches = address && customer &&
    ['street','city','state','zip'].every(key => address[key].toLowerCase() === String(customer[key] ?? '').trim().toLowerCase());
  const unit = savedAddressMatches ? String(customer.unit ?? '').trim().slice(0,120) : '';
  const shipping = address ? [address.street, address.city, address.state, address.zip, 'US', name, phone, unit] :
    ['', '', '', '', '', '', '', ''];
  const rows = lineItems.map(item => [1,'NEW',tags,'Line Item',item.title,item.quantity,
    item.originalUnitPriceWithCurrency.amount,
    [...item.customAttributes.map(({key,value}) => key + ': ' + value),
      ...(pickup ? ['Fulfillment: Roanoke warehouse pickup'] : []),
      ...(quoted ? ['Fulfillment: Delivery quote required', 'Quote contact: ' + cart.quoteEmail] : []),
    ].join('\n'), 'TRUE', pickup ? 'FALSE' : 'TRUE', ...shipping, email, email, name ? 'TXTUR staff sale · ' + name : '']);
  if (delivery && !quoted) {
    rows.push([1,'NEW',tags,'Line Item','Delivery & Installation',1,delivery.fee,'',
      process.env.TXTUR_DELIVERY_TAXABLE === 'true' ? 'TRUE' : 'FALSE', 'FALSE']);
    rows.push([1,'NEW',tags,'Shipping Line','Delivery fee itemized above','',0]);
  }
  return csv([
    ['Number','Command','Tags','Line: Type','Line: Title','Line: Quantity','Line: Price','Line: Properties',
      'Line: Taxable','Line: Requires Shipping','Shipping: Address 1','Shipping: City','Shipping: Province Code',
      'Shipping: Zip','Shipping: Country Code','Shipping: Name','Shipping: Phone','Shipping: Address 2','Email','Customer: Email','Note'],
    ...rows,
  ]);
}

async function identify(token) {
  if (typeof token !== 'string' || !/^mtx\d+\.\d+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) {
    throw Error('Paste a Matrixify token in the password field.');
  }
  const client = await connect(token);
  const store = await client.call('matrixify_connection_identify');
  if (!/txtur[- ]living/i.test(JSON.stringify(store))) throw Error('Matrixify did not confirm Txtur Living.');
  const required = ['matrixify_import_create_from_csv_data','matrixify_import_start','matrixify_job_get',
    'matrixify_export_create','matrixify_job_results_download'];
  return {connected:true, tools:Object.fromEntries(required.filter(key => client.tools.has(key))
    .map(key => [key,client.tools.get(key)]))};
}

function jobId(result) {
  const id = Number(result.job_id ?? result.id ?? result.job?.id);
  if (!Number.isSafeInteger(id) || id < 1) throw Error('Matrixify did not return a job ID.');
  return id;
}

function jobState(result) {
  return String(result.state ?? result.status ?? result.job?.state ?? result.job?.status ?? '')
    .trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
}

async function waitForJob(client, id, states) {
  for (let check = 0; check < 14; check += 1) {
    const job = await client.call('matrixify_job_get', {job_id:id});
    const state = jobState(job);
    if (states.includes(state)) return job;
    if (/error|fail|cancel/.test(state)) throw Error('Matrixify job ' + id + ' stopped: ' + state + '.');
    await delay(850);
  }
  throw Error('Matrixify job ' + id + ' is still in progress. Check it in Matrixify before retrying.');
}

function invoiceFromCsv(raw, reference) {
  const rows = [...raw.replace(/^\uFEFF/, '').matchAll(/(?:^|,|\r?\n)("(?:[^"]|"")*"|[^,\r\n]*)(?=,|\r?\n|$)/g)];
  const table = [];
  for (const [match, cell] of rows) {
    if (!table.length || match.startsWith('\n') || match.startsWith('\r')) table.push([]);
    table.at(-1).push(cell.startsWith('"') ? cell.slice(1,-1).replaceAll('""','"') : cell);
  }
  const [columns, ...data] = table;
  const tagColumn = columns?.indexOf('Tags');
  const invoiceColumn = columns?.indexOf('Invoice URL');
  const matches = data.filter(row => row[tagColumn]?.split(',').map(tag => tag.trim()).includes(reference));
  const urls = new Set(matches.map(row => row[invoiceColumn]).filter(Boolean));
  if (!urls.size) return null;
  if (urls.size !== 1) throw Error('More than one Shopify checkout link matched this draft.');
  const url = new URL([...urls][0]);
  if (url.protocol !== 'https:' ||
      !['txtur-living.myshopify.com','shop.app','txtur.com','www.txtur.com'].includes(url.hostname)) {
    throw Error('The exported checkout link did not match the TXTUR store.');
  }
  return url.href;
}

async function exportInvoice(matrix, reference, download) {
  const exported = await matrix.call('matrixify_export_create',{
      format:'CSV', job_options:{zip:false},
      details:{draft_orders:{include:true, columns:[{name:'Tags'},{name:'Invoice URL'}],
        filter:{tags:{condition:'equals to any of',text:reference}}}},
    });
    const exportId = jobId(exported);
    await waitForJob(matrix, exportId, ['finished','completed','success']);
    const result = await matrix.call('matrixify_job_results_download',{job_id:exportId});
    const link = result.download_url ?? result.url ?? result.file_url ?? result.downloadUrl;
    const source = new URL(link);
    if (source.protocol !== 'https:' || !/^(?:[a-z0-9.-]+\.)?(?:matrixify\.app|amazonaws\.com)$/i.test(source.hostname)) {
      throw Error('Matrixify did not return a supported results download.');
    }
    const response = await download(source,{signal:AbortSignal.timeout(10000)});
    if (!response.ok) throw Error('Matrixify could not download the draft export.');
    return invoiceFromCsv(await response.text(), reference);
}

async function lookupInvoice(matrix, reference, download = fetch) {
  if (!/^TXTUR-Pilot-[0-9a-f-]{36}$/.test(reference)) throw Error('Invalid TXTUR draft reference.');
  // A newly imported draft can take a few seconds to appear in Matrixify's export.
  for (const pause of [0, 1800, 3500]) {
    if (pause) await delay(pause);
    const invoice = await exportInvoice(matrix, reference, download);
    if (invoice) return invoice;
  }
  throw Error('Shopify created this draft, but its checkout link is not visible yet. Use Open Shopify Checkout to look up the same draft again.');
}

async function matrixifyCheckout(configPath, cart, token, client, download = fetch) {
  const reference = 'TXTUR-Pilot-' + randomUUID();
  const delivery = cart.fulfillment === 'delivery' ? await priceDelivery(cart.address) : null;
  if (delivery && delivery.fee !== cart.deliveryFee) throw Error('The delivery fee changed. Check your address again.');
  if (delivery?.fee === null && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cart.quoteEmail || '')) {
    throw Error('Enter an email address for your delivery quote.');
  }
  const csvData = makeDraftCsv(configPath, cart, reference, delivery);
  const matrix = client || await connect(token);
  const created = await matrix.call('matrixify_import_create_from_csv_data', {
    filename:'TXTUR Draft Orders.csv', csv_data:csvData, job_options:{zip:false},
  });
  const importId = jobId(created);
  let importFinished = false;
  try {
    await waitForJob(matrix, importId, ['estimated','ready','ready to import']);
    await matrix.call('matrixify_import_start',{job_id:importId});
    await waitForJob(matrix, importId, ['finished','completed','success']);
    if (delivery?.fee === null) return null;
    importFinished = true;
    return await lookupInvoice(matrix, reference, download);
  } catch (error) {
    const failure = Error(error.message + ' Import job ' + importId + '.');
    if (importFinished) failure.recoverDraft = reference;
    throw failure;
  }
}

module.exports = {connect, identify, makeDraftCsv, matrixifyCheckout, invoiceFromCsv, lookupInvoice};
if (require.main === module) {
  (async () => {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    if (input.cart?.deliveryQuote) {
      console.log(JSON.stringify(await priceDelivery(input.cart.deliveryQuote)));
      return;
    }
    if (input.cart?.recoverDraft) {
      const url = await lookupInvoice(await connect(input.token), input.cart.recoverDraft);
      console.log(JSON.stringify({url}));
      return;
    }
    const result = input.cart
      ? {url:await matrixifyCheckout(process.argv[2], input.cart, input.token)}
      : await identify(input.token);
    console.log(JSON.stringify(result));
  })().catch(error => {
    console.log(JSON.stringify({error:error.message,recoverDraft:error.recoverDraft}));
    process.exitCode = 1;
  });
}
