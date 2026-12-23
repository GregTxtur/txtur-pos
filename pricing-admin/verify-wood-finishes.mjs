import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, join } from 'node:path';
import { baseline, inspectProduct } from './model.mjs';

const require = createRequire(import.meta.url);
const spec = fileURLToPath(new URL('..', import.meta.url));
const apps = [{name:'Spec', root:spec, backend:'backend'}];
if (process.argv[2]) apps.push({name:'Website', root:resolve(process.argv[2]), backend:'checkout'});
const varnishes = ['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout'];

for (const {name,root,backend} of apps) {
  const config = join(root,'site/configurator');
  const matrix = require(join(config,'matrix.json'));
  const {quote} = require(join(root,backend,'pricing.js'));
  const {draftInput} = require(join(root,backend,'checkout.cjs'));
  const {configurationHash,readConfiguration} = await import(pathToFileURL(join(config,'showroom-qr/configured-tag.mjs')));
  let checks = 0;
  for (const [id,product] of Object.entries(matrix.products)) {
    if (product.shopHidden) continue;
    const solid = ['German Beech','White Oak'].includes(product.tabletopMaterial);
    const lvl = product.tabletopMaterial === 'German Beech LVL' || (product.tableSizes && product.title.startsWith('LVL '));
    const frame = product.frameWood || product.frameFinish || product.woodDetailFinish;
    if (!solid && !lvl && !frame && !product.legs) continue;
    for (const variant of product.tableVariants || product.tableSizes || product.variants) {
      const base = Object.fromEntries(['wood','layout','orientation','seatStyle'].filter(key=>variant[key]!=null).map(key=>[key,variant[key]]));
      if (product.tableVariants || product.tableSizes) base.top = variant.size || variant.name;
      if (variant.leg) base.tableLeg = variant.leg;
      if (product.legs) base.legWood = 'German Beech';
      const wood = base.legWood || variant.wood;
      const choices = solid ? varnishes.map(value=>[{tableVarnish:value},value])
        : lvl ? [[{finish:'clear'},'Osmo Clear'],[{finish:'white'},'Osmo White']]
        : ['German Beech','White Oak','Oak'].includes(wood) ? varnishes.map(value=>[{legFinish:value},value])
        : [[{legFinish:'Clear Coat'},'Clear Coat']];
      const expected = quote(product,matrix,{...base,...choices[0][0]}).amount;
      if (!Number.isFinite(expected) || expected <= 0) continue;
      for (const [finish, label] of choices) {
        const selections = {...base,...finish};
        assert.equal(quote(product,matrix,selections).amount,expected,id);
        if (product.skuHold) continue;
        const cart = {staffDraft:true,sellingLocation:'richmond',lines:[{product:id,quantity:1,selections,amount:expected}]};
        let result;
        try { result = draftInput(config,cart); }
        catch (error) {
          if (/confirmed factory SKU|configuration needs|needs review/i.test(error.message)) continue;
          throw error;
        }
        assert.equal(result.lineItems[0].customAttributes.find(attribute=>attribute.key==='Finish')?.value,label,id);
        checks++;
      }
    }
  }
  const selections = {top:'95" x 42"',tableLeg:'wood',tableVarnish:'Nightcap'};
  assert.deepEqual(readConfiguration('#'+configurationHash(selections)),selections);
  const {consoleQuote} = await import(pathToFileURL(join(config,'console-model.mjs')));
  const prices = require(join(config,'console-prices.json'));
  const consoleBuild = {width:36,depth:12,height:36,shelves:[18],finish:'white'};
  const white = consoleQuote(prices,consoleBuild);
  assert.equal(white.amount,consoleQuote(prices,{...consoleBuild,finish:'clear'}).amount);
  const consoleOrder = draftInput(config,{lines:[{consoleBuild,amount:white.amount,quantity:1}]}).lineItems[0];
  assert.equal(consoleOrder.customAttributes.find(a=>a.key==='Finish').value,'Osmo White');
  console.log(name + ': ' + checks + ' checkout finish and price checks passed.');
}

for (const id of ['custom-beech-dining-table','custom-white-oak-dining-table','custom-lvl-dining-table','cirque-lounge-chair']) {
  const product = baseline.matrix.products[id];
  const choices = product.tabletopMaterial === 'German Beech LVL' ? [{finish:'clear'},{finish:'white'}]
    : product.tabletopMaterial ? varnishes.map(tableVarnish=>({tableVarnish}))
    : varnishes.map(legFinish=>({legFinish}));
  const expected = inspectProduct(baseline,id,0,choices[0]).map(row=>row.price);
  for (const finish of choices) assert.deepEqual(inspectProduct(baseline,id,0,finish).map(row=>row.price),expected,id);
}
console.log('Matrix inspection finish options preserve prices.');
