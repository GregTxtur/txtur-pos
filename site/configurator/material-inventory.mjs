import {assemble} from './sectional-engine.mjs';
import {assembleBlock} from './sectional-block.mjs';
import {assembleLinear,linearCatalogMatch} from './linear-sofa.mjs';

// A material is identified by its approved catalog library and swatch file.
// Each inventory entry is one physical TU; a line quantity must fit on one TU.
export const unitFor = library => ['leather','carroll'].includes(library) ? 'sq ft' : 'yd';
export const swatchKey = (library,file) => `${library}|${file}`;

export function productRequirement(product,variant,deep,library) {
  if (!variant) return null;
  const leather = unitFor(library)==='sq ft';
  const key = leather?'leatherArea':'fabricYards';
  const deepKey = leather?'deepLeatherArea':'deepFabricYards';
  const module = product.modulePricing;
  const quantity = module?.codes?.length>1
    ? (deep ? module[key]+(leather?module.deepLeatherDelta:module.deepFabricYardsDelta) : module[key])
    : variant[deep?deepKey:key];
  return Number.isFinite(quantity)&&quantity>0?quantity:null;
}

export function sectionalRequirement(catalog,result,block,library,context) {
  if (!result?.modules?.length) return null;
  if(context?.build?.layout.shape==='straight'){
    const match=linearCatalogMatch(context.matrix,context.quote,{...context.build,cover:library},result);
    if(match)return productRequirement(match.product,match.variant,match.deep,library);
  }
  const source=block?catalog.block:catalog;
  const key=unitFor(library)==='sq ft'?'leatherArea':'fabricYards';
  let total=0;
  for (const module of result.modules) {
    const amount=source[module.componentCode]?.[key];
    const qty=module.quantity??1;
    if (!Number.isFinite(amount)||amount<=0||!Number.isFinite(qty)||qty<=0)return null;
    total+=amount*qty;
  }
  return total>0?total:null;
}

export function lineMaterial(line) {
  if(line.sectional?.swatchFile)return [line.sectional.cover,line.sectional.swatchFile];
  const s=line.selections||{};
  if(s.customUpholstery||s.seatStyle==='belted')return null;
  for(const [field,library] of [['burchSwatch','burch'],['carrollSwatch','carroll'],['leatherSwatch','leather'],['fabricSwatch','fabric']])
    if(s[field])return [library,s[field]];
  return null;
}

export function cartDemands(lines,pricing,quote,sectionalCatalog) {
  const demands=new Map();
  for (const line of lines) {
    const material=lineMaterial(line);
    if(!material)continue;
    const [library,file]=material;
    let perUnit=line.inventoryRequirement?.perUnit;
    if(!Number.isFinite(perUnit)&&line.product&&pricing?.products?.[line.product]) {
      try {
        const product=pricing.products[line.product];
        const {variant,deep}=quote(product,pricing,line.selections||{});
        perUnit=productRequirement(product,variant,deep,library);
      } catch { perUnit=null; }
    }
    if(line.sectional&&sectionalCatalog) {
      try {
        const {layout,system,family,assembly}=line.sectional;
        const block=system==='block';
        const result=layout.shape==='straight'?assembleLinear(sectionalCatalog,{...layout,block,family})
          :block?assembleBlock(sectionalCatalog,{...layout,enforceRunLimit:true},assembly):assemble(sectionalCatalog,{...layout,family,enforceRunLimit:true});
        perUnit=sectionalRequirement(sectionalCatalog,result,block,library,
          {matrix:pricing,quote,build:line.sectional});
      } catch { perUnit=null; }
    }
    const quantity=line.quantity??1;
    const key=swatchKey(library,file);
    const amounts=demands.get(key)||[];
    amounts.push(Number.isFinite(perUnit)&&perUnit>0&&Number.isInteger(quantity)&&quantity>0?perUnit*quantity:null);
    demands.set(key,amounts);
  }
  return demands;
}

// Search the best-fit possibilities without splitting a line between bolts.
// Symmetric balances and memoization avoid repeated branches. Stop conservatively
// if a very large cart exceeds the budget rather than advertising uncertain stock.
function pack(balances, demands) {
  const remaining=balances.slice();
  const sorted=demands.slice().sort((a,b)=>b-a);
  const seen=new Set();let attempts=0;
  function place(i) {
    if(i===sorted.length)return true;
    if(++attempts>25000)return false;
    const key=i+'|'+remaining.slice().sort((a,b)=>a-b).join(',');
    if(seen.has(key))return false;
    seen.add(key);
    const tried=new Set();
    for(const j of remaining.map((_,j)=>j).sort((a,b)=>remaining[a]-remaining[b])) {
      const available=remaining[j];
      if(available+1e-8<sorted[i]||tried.has(available))continue;
      tried.add(available);remaining[j]=Math.max(0,available-sorted[i]);
      if(place(i+1))return true;
      remaining[j]=available;
    }
    return false;
  }
  return place(0)?remaining:null;
}

export function qualifyingBolts(bolts,required,cart=[]) {
  if(!Number.isFinite(required)||required<=0||cart.some(q=>!Number.isFinite(q)||q<=0))return [];
  const balances=bolts.map(b=>b.available);
  return bolts.flatMap((bolt,i)=>{
    if(bolt.available+1e-8<required)return [];
    const trial=balances.slice();trial[i]-=required;
    const packed=pack(trial,cart);
    return packed?[{...bolt,remaining:Math.max(0,packed[i]),sameBolt:bolt.available+1e-8>=required+cart.reduce((sum,q)=>sum+q,0)}]:[];
  });
}
