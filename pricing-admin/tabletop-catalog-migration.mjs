import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {baseline,clone,validate} from './model.mjs';

import {applyDeepSeatCatalog} from './deep-seat-catalog-migration.mjs';

const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function applyTabletopCatalog(data) {
  const result=clone(data);
  for(const [id,source] of Object.entries(baseline.matrix.products)){
    if(!source.tableVariants&&!source.tableSizes)continue;
    const product=result.matrix.products[id];
    if(!product)throw Error('Missing tabletop catalog product '+id);
    for(const key of ['default','variants','tableVariants','tableSizes']){
      if(!source[key])continue;
      const expected=key==='default'?[source[key]]:source[key];
      const current=key==='default'?[product[key]]:product[key];
      if(current.length!==expected.length)throw Error('Tabletop option count changed for '+id);
      current.forEach((variant,index)=>{
        const master=expected[index];
        const oldName=variant.size||variant.name;
        const newName=master.size||master.name;
        if(oldName!==newName&&oldName?.replace(/\b96(?=\s*["”″]|\s*[xX×])/g,'95')!==newName)
          throw Error('Review unexpected tabletop option '+id+' '+oldName);
        for(const name of ['size','name','sku'])if(Object.hasOwn(master,name))variant[name]=master[name];
        for(const axis of ['width','depth']){
          if(master.dimensions?.[axis]===95&&variant.dimensions?.[axis]===96)variant.dimensions[axis]=95;
        }
      });
    }
  }
  return result;
}

export function migrateTabletopLedger(state,{fresh=false}={}) {
  if(state.migrations?.tabletop95)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const data=validate(applyDeepSeatCatalog(applyTabletopCatalog(previous.data)));
  const draft=validate(applyDeepSeatCatalog(applyTabletopCatalog(state.draft)));
  const changed=!isDeepStrictEqual(data,previous.data);
  const releases=changed&&!fresh?[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Approved 95-inch standard tabletop cuts and factory SKU catalog',
    approvedBy:'TXTUR authorized coordinated release',digest:digest(data),data
  }]:state.releases;
  return {...state,edit:state.edit+Number(changed||!isDeepStrictEqual(draft,state.draft)),draft,releases,
    migrations:{...state.migrations,tabletop95:releases.at(-1).version}};
}
