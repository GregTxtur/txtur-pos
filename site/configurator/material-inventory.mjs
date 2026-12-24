import {assemble} from './sectional-engine.mjs';
import {assembleBlock} from './sectional-block.mjs';
import {assembleLinear,sectionalCatalogMatch} from './linear-sofa.mjs';

// A material is identified by its approved catalog library and swatch file.
// Each inventory entry is one physical TU; a line quantity must fit on one TU.
export const unitFor = library => ['leather','carroll'].includes(library) ? 'sq ft' : 'yd';
export const swatchKey = (library,file) => `${library}|${file}`;

export function productRequirement(product,variant,deep,library) {
  if (!variant) return null;
  const leather = unitFor(library)==='sq ft';
  const key = leather?'leatherArea':'fabricYards';
  const deepKey = leather?'deepLeatherArea':'deepFabricYards';
  // Fixed catalog products use the complete-product factory requirement.
  // The component quantities remain the basis for genuinely custom sectionals.
  const quantity = variant[deep?deepKey:key];
  return Number.isFinite(quantity)&&quantity>0?quantity:null;
}

export function sectionalRequirement(catalog,result,block,library,context) {
  if (!result?.modules?.length) return null;
  if(context?.build?.layout){
    const match=sectionalCatalogMatch(context.matrix,context.quote,{...context.build,cover:library},result);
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
    const sourcing=line.sectional?.materialSourcing || line.selections?.materialSourcing;
    if(!material||sourcing?.mode!=='inventory'||!sourcing.tu)continue;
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
    amounts.push({tu:sourcing.tu,amount:Number.isFinite(perUnit)&&perUnit>0&&Number.isInteger(quantity)&&quantity>0?perUnit*quantity:null});
    demands.set(key,amounts);
  }
  return demands;
}

// Reserve only yardage explicitly selected from this TU. New purchases and
// other TUs do not consume its balance, even for the same upholstery.
export function qualifyingBolts(bolts,required,cart=[]) {
  if(!Number.isFinite(required)||required<=0)return [];
  return bolts.flatMap(bolt=>{
    const demands=cart.filter(line=>line.tu===bolt.tu).map(line=>line.amount);
    if(!Number.isFinite(bolt.available)||demands.some(value=>!Number.isFinite(value)||value<=0))return [];
    const combined=required+demands.reduce((sum,value)=>sum+value,0);
    return bolt.available+1e-8>=combined?[{...bolt,remaining:Math.max(0,bolt.available-combined),sameBolt:true}]:[];
  });
}
