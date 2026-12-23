import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {baseline,clone} from './model.mjs';

const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');
const standardCodes=new Set(['80566','80423','80611','80613','80612','80616','80646','80618','80621','80622','80631','80632','80635','80636','80633','80634','80637','80638']);

const newStandardProducts=new Set(['78-inch-loom-sofa','block-lounge-chair','block-wide-lounge-chair','clive-lounge-chair']);

export function applyFrameSkuCatalog(data) {
  const result=clone(data);
  for(const [id,master] of Object.entries(baseline.matrix.products)){
    if(newStandardProducts.has(id)){
      const p=result.matrix.products[id];
      for(const v of [p.default,...p.variants]){
        if(v.sku!=null&&v.sku!==master.default.sku)throw Error('Conflicting standard SKU for '+id);
        v.sku=master.default.sku;
      }
    }
    const approved=[master.default,...master.variants].filter(v=>standardCodes.has(v.sku));
    if(!approved.length)continue;
    const product=result.matrix.products[id];
    for(const v of [product.default,...product.variants]){
      const base=v.sku==='90638'&&id==='roll-large-sectional'?'80638':v.sku;
      const match=approved.find(x=>x.sku===base);
      if(!match)continue;
      if(v.deepSku!=null&&v.deepSku!==match.deepSku)throw Error('Conflicting deep-seat SKU for '+id+' '+base);
      v.sku=match.sku;v.deepSku=match.deepSku;
    }
  }
  for(const [id,sku] of [['roll-lounge-chair-and-a-half','80615'],['roll-swivel-wide-lounge-chair','80614']]){
    const product=result.matrix.products[id];
    for(const variant of [product.default,...product.variants]){
      if(!['80614',sku].includes(variant.sku)||variant.deepSku!=null&&variant.deepSku!==sku+'D')throw Error('Review the edited Roll chair SKU before migration: '+id);
      variant.sku=sku;variant.deepSku=sku+'D';
    }
    delete product.skuHold;delete product.allowManualFactoryIdentification;
  }
  const flight=result.matrix.products['flight-counter-stool'];
  if(flight.default.sku==='80763'){
    const backed=flight.variants.find(variant=>variant.sku==='32215');
    if(!backed)throw Error('Backed Flight Counter Stool SKU is missing.');
    backed.price=flight.price;
    flight.default=clone(backed);
  }
  flight.variants=flight.variants.filter(variant=>variant.sku==='32215');
  const backless=result.matrix.products['brave-backless-bar-stool'];
  if(!backless.seatStyles){
    backless.seatStyles=true;
    backless.default.seatStyle='belted';
    backless.variants[0].seatStyle='belted';
    const upholstered=clone(backless.variants[0]);
    upholstered.sku='80182U';upholstered.seatStyle='upholstered';
    backless.variants.push(upholstered);
  }
  result.matrix.products['brave-backless-counter-stool']??=clone(baseline.matrix.products['brave-backless-counter-stool']);
  result.matrix.aliases['brave-backless-counter-stool']='brave-backless-counter-stool';
  for(const id of ['lattice-king-bed','lattice-queen-bed']){
    const product=result.matrix.products[id];
    for(const variant of [product.default,...product.variants]){
      if(![83.5,86.5].includes(variant.dimensions.depth))throw Error('Review edited Lattice bed length before migration.');
      variant.dimensions.depth=83.5;
    }
  }
  const ottoman=result.matrix.products['sofa-system-wide-ottoman'];
  for(const variant of [ottoman.default,...ottoman.variants]){
    if(![20,25].includes(variant.dimensions.depth))throw Error('Review the edited wide ottoman depth before migration.');
    variant.dimensions.depth=20;
  }
  return result;
}

export function migrateDeepSeatLedger(state,{fresh=false,validate}) {
  if(state.migrations?.nonChaiseDeepSkus)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const data=validate(applyFrameSkuCatalog(previous.data));
  const draft=validate(applyFrameSkuCatalog(state.draft));
  const changed=!isDeepStrictEqual(data,previous.data);
  const releases=changed&&!fresh?[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Approved non-chaise deep-seat factory SKUs and Roll 80638 correction',
    approvedBy:'TXTUR authorized coordinated release',digest:digest(data),data
  }]:state.releases;
  return {...state,edit:state.edit+Number(changed||!isDeepStrictEqual(draft,state.draft)),draft,releases,
    migrations:{...state.migrations,nonChaiseDeepSkus:releases.at(-1).version}};
}

export function migrateStandardFrameLedger(state,{fresh=false,validate}) {
  if(state.migrations?.standardFrameSkus)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const data=validate(applyFrameSkuCatalog(previous.data));
  const draft=validate(applyFrameSkuCatalog(state.draft));
  const changed=!isDeepStrictEqual(data,previous.data);
  const releases=changed&&!fresh?[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Approved Loom, Block and Clive standard factory frame SKUs',
    approvedBy:'TXTUR authorized coordinated release',digest:digest(data),data
  }]:state.releases;
  return {...state,edit:state.edit+Number(changed||!isDeepStrictEqual(draft,state.draft)),draft,releases,
    migrations:{...state.migrations,standardFrameSkus:releases.at(-1).version}};
}

export function migrateCatalogReconciliationLedger(state,{fresh=false,validate}) {
  if(state.migrations?.catalogReconciliation)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const data=validate(applyFrameSkuCatalog(previous.data));
  const draft=validate(applyFrameSkuCatalog(state.draft));
  const changed=!isDeepStrictEqual(data,previous.data);
  const releases=changed&&!fresh?[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Approved Roll chair, Flight and Brave stool, Lattice bed and ottoman catalog corrections',
    approvedBy:'TXTUR authorized coordinated release',digest:digest(data),data
  }]:state.releases;
  return {...state,edit:state.edit+Number(changed||!isDeepStrictEqual(draft,state.draft)),draft,releases,
    migrations:{...state.migrations,catalogReconciliation:releases.at(-1).version}};
}
