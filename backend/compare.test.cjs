const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const {comparison,comparisonMaterials}=require('./compare.cjs');
const config=path.join(__dirname,'../site/configurator');
const product='sway-7-sofa';
test('Sway comparison reproduces approved prices and exact combined options',()=>{
  const page=comparison(config,[{product}]).pages[0];
  assert.deepEqual(page.tiers.map(tier=>tier.amount),[3589,4335,4515,5789]);
  assert.deepEqual(page.options.find(group=>group.label==='Seat depth').entries[1].amounts,[3695,4439,4619,5895]);
  assert.deepEqual(page.options.find(group=>group.label==='Deep + premium legs').entries[0].amounts,[3795,4539,4719,5995]);
  assert.deepEqual(page.included.find(group=>group.label==='Seat feel').choices,['High-Tech Foam','Spring Core']);
  assert(page.tiers.every(tier=>tier.materials.length===0));
});
test('material shortlist carries catalog IDs and remains in the correct tiers',()=>{
  const names=['Lush Eclipse','Lush Storm','Mont Blanc Blue Smoke','Mont Blanc Larkspur'];
  const catalog=comparisonMaterials(config);
  const materials=names.map(name=>catalog.find(item=>item.pattern+' '+item.color===name).id);
  const page=comparison(config,[{product,materials}]).pages[0];
  assert.deepEqual(page.tiers.map(tier=>tier.materials.length),[2,0,0,2]);
  assert.deepEqual(page.tiers.flatMap(tier=>tier.materials.map(item=>item.pattern+' '+item.color)),names);
  assert.throws(()=>comparison(config,[{product,materials:['MAT-0000000000000000']}]),/approved Spec catalog/);
});
test('one comparison supports separate products with independent pricing and shortlists',()=>{
  const results=comparison(config,[{product:'8-foot-block-sofa'},{product:'shelter-8-sofa'}]);
  assert.equal(results.pages.length,2);
  assert.notEqual(results.pages[0].tiers[0].amount,results.pages[1].tiers[0].amount);
  assert.throws(()=>comparison(config,[{product},{product}]),/once/);
});
