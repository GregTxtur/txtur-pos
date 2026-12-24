import assert from 'node:assert/strict';
import {baseline,clone,validate,inspectProduct,rateDependencies,evaluate} from './model.mjs';
const data=validate(clone(baseline));const snapshot=JSON.stringify(data);let checked=0,unavailable=0;const misses=[];
for(const [id,product] of Object.entries(data.matrix.products)){
 const variants=[product.default,...(product.tableVariants||product.tableSizes||product.variants)];
 for(let index=0;index<variants.length;index++)for(const options of [{},{legWood:'White Oak'},{insert:'spring'},{depth:'deep'}]){
  for(const row of inspectProduct(data,id,index,options)){
   if(row.price===null){assert.equal(row.trace.length,0);unavailable++;continue;}
   const sum=row.trace.reduce((total,step)=>total+step.value,0);checked++;if(Math.abs(sum-row.price)>.005) misses.push({id,index,options,tier:row.tier,sum,price:row.price,trace:row.trace});
  }
 }
}
console.log('Valid simulator traces:',checked,'unavailable cases:',unavailable,'reconciliation failures:',misses.length,misses.slice(0,4));assert.equal(misses.length,0);
for(const key of ['cryptonRate','burchRate','carrollRate','leatherRate']){const result=rateDependencies(data,key);assert(result.products.length>0);assert(result.modules.length>0);assert(result.changes>0);console.log(key,result.products.length,'products',result.modules.length,'modules',result.changes,'price scenarios');}
assert.equal(JSON.stringify(data),snapshot);console.log('All inspection operations left the input data unchanged.');
const rows=inspectProduct(data,'sway-7-sofa',0);assert.deepEqual(rows.map(row=>row.price),[3589,4335,4515,5789]);
