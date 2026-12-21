import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {baseline,clone,validate} from './model.mjs';
import {migrateSofaSystemLedger,migrateFlatDeepPricingLedger,migrateRoundedDeepPricingLedger,restorePricingDraft} from './sofa-system-migration.mjs';
import {assemble} from '../site/configurator/sectional-engine.mjs';
import {sectionalQuote} from '../site/configurator/sectional-order.mjs';
import {assembleLinear,linearCatalogMatch} from '../site/configurator/linear-sofa.mjs';
import {materialPrice} from '../site/configurator/sectional-materials.mjs';
import {sectionalRequirement} from '../site/configurator/material-inventory.mjs';

const require=createRequire(import.meta.url),{quote}=require('../backend/pricing.js');
const {matrix,sectional}=validate(clone(baseline));
const modules=source=>Object.values(source).filter(component=>Number.isFinite(component?.price));
assert.equal(modules(sectional).length,60);
assert.equal(modules(sectional.block).length,24);
assert([...modules(sectional),...modules(sectional.block)].every(component=>component.fabricYards>0&&component.leatherArea>0));

const original=clone(baseline);
for(const {path,before,beforeMissing} of JSON.parse(readFileSync(new URL('./sofa-system-corrections.json',import.meta.url),'utf8'))){
 const parent=path.slice(0,-1).reduce((value,key)=>value[key],original);
 if(beforeMissing)delete parent[path.at(-1)];
 else parent[path.at(-1)]=before;
}
const oldRelease={version:1,created:'2025-01-01T00:00:00.000Z',note:'Test baseline',data:original,
 digest:createHash('sha256').update(JSON.stringify(original)).digest('hex')};
const oldState={edit:1,draft:clone(original),releases:[oldRelease]};
const migrated=migrateSofaSystemLedger(oldState);
assert.deepEqual(migrated.releases[0],oldRelease);
assert.deepEqual(migrated.releases[1].data,baseline);
assert.deepEqual(restorePricingDraft(migrated,oldRelease),baseline);
assert.equal(migrateSofaSystemLedger(migrated),migrated);
const flat=migrateFlatDeepPricingLedger(migrated);
assert.deepEqual(flat.releases.slice(0,2),migrated.releases);
assert.equal(flat.releases[2].digest,flat.releases[1].digest);
assert.equal(migrateFlatDeepPricingLedger(flat),flat);
const rounded=migrateRoundedDeepPricingLedger(flat);
assert.deepEqual(rounded.releases.slice(0,3),flat.releases);
assert.equal(rounded.releases[3].digest,flat.releases[2].digest);
assert.equal(migrateRoundedDeepPricingLedger(rounded),rounded);
const conflict=clone(oldState);
conflict.draft.sectional['SS-ARMLESS-29'].leatherArea=200;
assert.throws(()=>migrateSofaSystemLedger(conflict),/edited field/);

const changed=clone(baseline);
changed.sectional['SS-SEAT-25-2-L'].leatherArea+=10;
validate(changed);
assert.equal(changed.matrix.products['sway-sectional'].modulePricing.leatherArea,baseline.matrix.products['sway-sectional'].modulePricing.leatherArea+10);
const covers=['fabric','burch','leather','carroll'];
for(const family of ['Sway','Sleek','Roll','Shelter']){
 for(const corner of ['tight','arc'])for(const shape of ['L','U']){
  const options={family,shape,corner,mirrored:false,mixWidths:false,runs:Array.from({length:shape==='L'?2:3},()=>({bay:25,seats:[2],chaise:0}))};
  const normal=assemble(sectional,{...options,depth:36}),deep=assemble(sectional,{...options,depth:40});
  assert.equal(deep.width-normal.width,corner==='arc'?0:shape==='U'?8:4);
  assert.equal(deep.totalDepth-normal.totalDepth,corner==='arc'?0:4);
  for(const result of [normal,deep])for(const cover of covers){
   assert(sectionalRequirement(sectional,result,false,cover)>0);
   const options={cover,insert:'foam',wood:'German Beech'};
   const standard=materialPrice(sectional,normal,'sofa',options);
   assert.equal(standard,materialPrice(original.sectional,normal,'sofa',options));
   const positions=deep.modules.reduce((sum,module)=>sum+(module.type==='corner'?(corner==='arc'?2:1):module.type==='chaise'?1:module.seats),0);
   const configured=materialPrice(sectional,deep,'sofa',options,normal);
   assert(Math.abs(configured-standard-30*positions)<=6);
  }
 }
 for(const bay of [25,29])for(const depth of [36,40])for(const chaise of ['','L','R'])for(const extension of chaise?[24,28]:[28]){
  const layout={shape:'straight',depth,mirrored:false,mixWidths:false,linear:{bay,count:3,chaise,extension}};
  const result=assembleLinear(sectional,{...layout,block:false,family});
  for(const cover of covers){
   const build={system:'sofa',family,layout,cover,insert:'foam',wood:'German Beech'};
   const match=linearCatalogMatch(matrix,quote,build,result);
   assert(match);
   assert(sectionalRequirement(sectional,result,false,cover,{matrix,quote,build})>0);
  }
 }
}
assert.equal(matrix.products['sway-8-chaise-sectional'].variants.find(v=>v.sku==='80731').deepFabricYards,22);
console.log('Sofa System material, geometry, catalog matching and migration checks passed.');


const tiers=[['fabric',{}],['burch',{burchSwatch:true}],['leather',{material:'leather'}],['carroll',{material:'leather',carrollSwatch:true}]];
for(const product of Object.values(matrix.products).filter(p=>/\b(?:Sway|Shelter|Sleek|Roll)\b/.test(p.title)&&!p.skuHold&&!/Sleeper|Ottoman/.test(p.title))) {
 for(const variant of product.variants) {
  const selections={...(variant.layout&&{layout:variant.layout}),...(variant.orientation&&{orientation:variant.orientation})};
  for(const [,tier] of tiers) {
   const standard=quote(product,matrix,{...selections,...tier,depth:'standard'});
   const deep=quote(product,matrix,{...selections,...tier,depth:'deep'});
   const expected=product.chaiseDeepPrice??variant.deepPrice;
   if(Number.isFinite(expected)&&Number.isFinite(standard.amount)) {
    assert.equal(deep.deepPremium,expected,product.title);
    assert(Math.abs(deep.amount-standard.amount-expected)<=6,product.title);
   }
  }
 }
}
for(const count of [2,3,4])for(const [cover] of tiers){
 const layout={shape:'L',corner:'tight',mirrored:false,mixWidths:false,runs:[{bay:25,seats:count===4?[2,2]:[count],chaise:0},{bay:25,seats:count===4?[2,2]:[count],chaise:0}]};
 const build={system:'sofa',family:'Sway',layout:{...layout,depth:36},cover,insert:'foam',wood:'German Beech',finish:'Clear Coat',leg:'5¼″ Round Taper'};
 const normal=sectionalQuote(sectional,build,matrix,quote);
 const deep=sectionalQuote(sectional,{...build,layout:{...layout,depth:40}},matrix,quote);
 assert.equal(deep.amount-normal.amount,[150,210,270][count-2]);
 assert.equal(deep.catalogPriced,count<4);
}
console.log('Nominal fixed premiums are independent of upholstery and final prices use the rounding rule.');
