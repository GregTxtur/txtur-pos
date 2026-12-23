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
