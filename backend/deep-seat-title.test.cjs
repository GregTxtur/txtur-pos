const assert=require('node:assert/strict');
const path=require('node:path');
const root=path.resolve(__dirname,'../site/configurator');
const backend=__dirname;
const matrix=require(root+'/matrix.json');
const {quote}=require(root+'/pricing.js');
const {draftInput}=require(backend+'/checkout.cjs');
const {configuredProductTitle,normalizeConfiguredLine}=require(backend+'/cart.js');
const {sectionalQuote}=require(root+'/sectional-order.mjs');
const components=require(root+'/sectional-components.json');
const swatches=require(root+'/swatches.json');
const p=matrix.products['shelter-large-sectional'];
for(const depth of ['standard','deep']){
 const selections={layout:p.default.layout,orientation:p.default.orientation,depth,material:'crypton',insert:'foam',legWood:'German Beech',legFinish:'Clear Coat',legShape:p.legs.shapes[0]};
 const priced=quote(p,matrix,selections);
 const line={product:'shelter-large-sectional',title:p.title,amount:priced.amount,selections,swatch:'Badlands · Flax'};
 const result=draftInput(root,{lines:[line],fulfillment:'pickup'}).lineItems[0];
 assert.equal(result.title,depth==='deep'?'Shelter Large Sectional, Deep Seat':'Shelter Large Sectional');
 assert.equal(result.customAttributes.find(a=>a.key==='Seat depth').value,depth==='deep'?'Deep':'Standard');
 assert.equal(result.customAttributes.find(a=>a.key==='Factory SKU').value,depth==='deep'?priced.variant.deepSku:priced.variant.sku);
 assert.equal(result.originalUnitPriceWithCurrency.amount,priced.amount.toFixed(2));
 assert.equal(normalizeConfiguredLine(line).title,result.title);
 assert.equal(configuredProductTitle(result.title,true),(depth==='deep'?result.title:result.title+', Deep Seat'));
}
for(const depth of [36,40]){
 const sectional={system:'sofa',family:'Shelter',layout:{shape:'straight',depth,mirrored:false,mixWidths:false,linear:{bay:29,count:3,chaise:'',extension:24}},cover:'fabric',insert:'foam',wood:'German Beech',finish:'Clear Coat',leg:'5¼″ Round Taper',swatchFile:swatches[0].file};
 const priced=sectionalQuote(components,sectional,matrix,quote);
 const line={sectional,title:priced.title,amount:priced.amount};
 const result=draftInput(root,{lines:[line],fulfillment:'pickup'}).lineItems[0];
 assert.equal(result.title,priced.title+(depth===40?', Deep Seat':''));
 assert.equal(normalizeConfiguredLine(line).title,result.title);
 if(depth===40)assert.equal(result.customAttributes.find(a=>a.key==='Seat depth').value,'Deep');
}

