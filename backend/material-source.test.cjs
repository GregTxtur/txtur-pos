const assert = require('node:assert/strict');
const test = require('node:test');
const path = require('node:path');
const {draftInput} = require('./checkout.cjs');
const {quote} = require('./pricing.js');
const config = path.resolve(__dirname,'../site/configurator');
const matrix = require(config+'/matrix.json');
const {qualifyingBolts, cartDemands} = require(config+'/material-inventory.mjs');
const swatch = require(config+'/swatches.json').find(x=>x.pattern==='Lush'&&x.color==='Eclipse');

test('inventory requires one TU that covers the full selected material',()=>{
  assert.equal(qualifyingBolts([{tu:'TU1',available:15},{tu:'TU2',available:15}],22).length,0);
  assert.equal(qualifyingBolts([{tu:'TU1',available:50}],22,[{tu:'TU1',amount:8},{tu:'TU1',amount:8}])[0].remaining,12);
  assert.equal(qualifyingBolts([{tu:'TU1',available:25},{tu:'TU2',available:25}],22,[{tu:'TU1',amount:8}]).map(x=>x.tu).join(','),'TU2');
});

test('same fabric purchase lines do not consume an explicitly selected stock TU',()=>{
  const lines=[{selections:{fabricSwatch:'Lush/eclipse.jpg',materialSourcing:{mode:'inventory',tu:'TU1'}},inventoryRequirement:{perUnit:22},quantity:1},{selections:{fabricSwatch:'Lush/eclipse.jpg',materialSourcing:{mode:'purchase'}},inventoryRequirement:{perUnit:8},quantity:2}];
  const cart=cartDemands(lines,matrix,quote,null).get('fabric|Lush/eclipse.jpg');
  assert.deepEqual(cart,[{tu:'TU1',amount:22}]);
  assert.equal(qualifyingBolts([{tu:'TU1',available:25}],8,cart).length,0);
  assert.equal(qualifyingBolts([{tu:'TU1',available:25}],3,cart)[0].remaining,0);
});

test('showroom checkout preserves explicit material source, stable ID and full required quantity',()=>{
  const product=matrix.products['shelter-7-sofa'];
  for(const source of [{mode:'purchase'},{mode:'inventory',tu:'TU001'}]){
    const selections={layout:product.default.layout,material:'crypton',insert:'foam',legWood:'German Beech',legFinish:'Clear Coat',legShape:product.legs.shapes[0],fabricSwatch:swatch.file,materialSourcing:source};
    const priced=quote(product,matrix,selections);
    const line={product:'shelter-7-sofa',title:product.title,amount:priced.amount,quantity:2,selections,swatch:`${swatch.pattern} · ${swatch.color}`};
    const {customAttributes}=draftInput(config,{staffDraft:true,sellingLocation:'roanoke',lines:[line],fulfillment:'pickup'}).lineItems[0];
    const attrs=Object.fromEntries(customAttributes.map(v=>[v.key,v.value]));
    assert.equal(attrs['Material source'],source.mode==='purchase'?'Purchase new':'Plant inventory');
    assert.equal(attrs['Material TU'],source.tu);
    assert.equal(attrs['Material requirement'],String(priced.variant.fabricYards*2));
    assert.ok(attrs['Material ID']);
  }
});

test('custom sectional checkout retains the selected TU and calculated material requirement',()=>{
  const {sectionalQuote}=require(config+'/sectional-order.mjs');
  const sectional={system:'sofa',family:'Shelter',layout:{shape:'straight',depth:36,mirrored:false,mixWidths:false,linear:{bay:29,count:4,chaise:'',extension:24}},cover:'fabric',insert:'foam',wood:'German Beech',finish:'Clear Coat',leg:'5¼″ Round Taper',swatchFile:swatch.file,materialSourcing:{mode:'inventory',tu:'TU001'}};
  const priced=sectionalQuote(require(config+'/sectional-components.json'),sectional,matrix,quote);
  const {customAttributes}=draftInput(config,{staffDraft:true,sellingLocation:'roanoke',lines:[{sectional,amount:priced.amount,quantity:1}],fulfillment:'pickup'}).lineItems[0];
  const attrs=Object.fromEntries(customAttributes.map(v=>[v.key,v.value]));
  assert.equal(attrs['Material TU'],'TU001');
  assert.ok(Number(attrs['Material requirement'])>0);
});

test('paid checkout preserves source line identity and apportions material for cent-split price groups', async () => {
  const {createQuoteOrder}=require('./checkout.cjs');
  const {saleTotals}=require('./cart.js');
  const product=matrix.products['shelter-7-sofa'];
  const selections={layout:product.default.layout,material:'crypton',insert:'foam',legWood:'German Beech',legFinish:'Clear Coat',legShape:product.legs.shapes[0],fabricSwatch:swatch.file,materialSourcing:{mode:'inventory',tu:'TU001'}};
  const priced=quote(product,matrix,selections);
  const lines=[{product:'shelter-7-sofa',title:product.title,amount:priced.amount,quantity:3,selections,swatch:`${swatch.pattern} · ${swatch.color}`,discount:{kind:'fixed',value:.01}}];
  const {merchandise}=saleTotals(lines);
  const tax=Math.round(merchandise*.053);
  const record={number:'TEST-QUOTE',staff:{name:'Test Associate',email:'test@example.invalid'},subtotal:merchandise/100,tax:tax/100,
    cart:{sellingLocation:'roanoke',fulfillment:'pickup',lines,salesProjectId:'TEST-SALE',customer:{email:'customer@example.invalid'}}};
  let submitted;
  const mock=async (_url, request)=>{
    submitted=JSON.parse(request.body).variables.order;
    return new Response(JSON.stringify({data:{orderCreate:{order:{id:'gid://shopify/Order/1',name:'#TEST',
      currentTotalTaxSet:{shopMoney:{amount:(tax/100).toFixed(2)}},
      currentTotalPriceSet:{shopMoney:{amount:((merchandise+tax)/100).toFixed(2)}},
      paymentCollectionDetails:{additionalPaymentCollectionUrl:'https://test.myshopify.com/payment'}},userErrors:[]}}}),{status:200});
  };
  await createQuoteOrder(config,record,{shop:'test.myshopify.com',token:'fictional'},mock);
  assert.equal(submitted.financialStatus,'PENDING');
  assert.equal(submitted.lineItems.length,2);
  let sum=0;
  for(const line of submitted.lineItems){
    const attrs=Object.fromEntries(line.properties.map(v=>[v.name,v.value]));
    assert.equal(attrs['TXTUR Sale ID'],'SALES-TEST-SALE');
    assert.equal(attrs['TXTUR Line'],'1');
    assert.equal(attrs['Material TU'],'TU001');
    assert.equal(Number(attrs['Material requirement']),priced.variant.fabricYards*line.quantity);
    sum+=Number(attrs['Material requirement']);
  }
  assert.equal(sum,priced.variant.fabricYards*3);
});
