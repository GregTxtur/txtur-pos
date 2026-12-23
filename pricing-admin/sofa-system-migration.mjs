import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {clone,validate,addUpholsteryFields} from './model.mjs';

import {applyTabletopCatalog} from './tabletop-catalog-migration.mjs';
import {applyDeepSeatCatalog} from './deep-seat-catalog-migration.mjs';

const corrections=JSON.parse(readFileSync(new URL('./sofa-system-corrections.json',import.meta.url),'utf8'));
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function applySofaSystemCorrections(data,{historical=false}={}) {
  const updated=applyDeepSeatCatalog(applyTabletopCatalog(data));
  for(const {path,before,beforeMissing,after} of corrections) {
    const parent=path.slice(0,-1).reduce((value,key)=>value?.[key],updated);
    const key=path.at(-1);
    if(!parent||typeof parent!=='object')throw Error('Pricing migration cannot locate '+path.join('.'));
    if(isDeepStrictEqual(parent[key],after))continue;
    const expected=beforeMissing?!Object.hasOwn(parent,key):isDeepStrictEqual(parent[key],before);
    if(!expected&&!historical)throw Error('Pricing migration requires review of an edited field: '+path.join('.'));
    parent[key]=clone(after);
  }
  addUpholsteryFields(updated);
  const validated=validate(clone(updated));
  if(!historical&&!isDeepStrictEqual(updated,validated))
    throw Error('Review existing fixed sectional material overrides before installing the correction.');
  return validated;
}

export function migrateSofaSystemLedger(state) {
  if(state.migrations?.sofaSystemCorrections)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const approved=applySofaSystemCorrections(previous.data);
  const draft=applySofaSystemCorrections(state.draft);
  const changed=!isDeepStrictEqual(approved,previous.data);
  const releases=changed?[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Approved Sofa System material quantities and deep-seat corrections',
    approvedBy:'TXTUR authorized coordinated release',
    digest:digest(approved),data:approved,
  }]:state.releases;
  return {...state,edit:state.edit+Number(changed||!isDeepStrictEqual(draft,state.draft)),draft,releases,
    migrations:{...state.migrations,sofaSystemCorrections:releases.at(-1).version}};
}

export function restorePricingDraft(state,release) {
  const migrationVersion=state.migrations?.sofaSystemCorrections;
  // Older versions remain exact in the ledger; a working draft keeps the
  // approved corrections while restoring the earlier pricing controls.
  return migrationVersion&&release.version<migrationVersion
    ? applySofaSystemCorrections(release.data,{historical:true})
    : validate(addUpholsteryFields(applyDeepSeatCatalog(applyTabletopCatalog(release.data))));
}


export function migrateFlatDeepPricingLedger(state,{fresh=false}={}) {
  if(state.migrations?.flatDeepPricing)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  // The approved pricing rule changes the engine, not the recorded factory
  // quantities or fixed premiums. Retain the existing data and draft exactly.
  const releases=fresh?state.releases:[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Fixed Deep-seat upgrades by catalog configuration and custom seating position',
    approvedBy:'TXTUR authorized coordinated release',
    digest:previous.digest,data:clone(previous.data),
  }];
  return {...state,edit:state.edit+Number(!fresh),releases,
    migrations:{...state.migrations,flatDeepPricing:releases.at(-1).version}};
}


export function migrateRoundedDeepPricingLedger(state,{fresh=false}={}) {
  if(state.migrations?.roundedDeepPricing)return state;
  const previous=state.releases.at(-1);
  if(!previous||digest(previous.data)!==previous.digest)throw Error('Matrix approval history failed integrity verification.');
  const releases=fresh?state.releases:[...state.releases,{
    version:previous.version+1,created:new Date().toISOString(),
    note:'Apply fixed upgrades before final configured-price rounding',
    approvedBy:'TXTUR authorized coordinated release',
    digest:previous.digest,data:clone(previous.data),
  }];
  return {...state,edit:state.edit+Number(!fresh),releases,
    migrations:{...state.migrations,roundedDeepPricing:releases.at(-1).version}};
}

export function migrateUpholsteryLedger(state, {fresh=false}={}) {
  if (state.migrations?.upholsteryPricing) return state;
  const previous=state.releases.at(-1);
  if (!previous || digest(previous.data)!==previous.digest) throw Error('Matrix approval history failed integrity verification.');
  const data=validate(addUpholsteryFields(applyDeepSeatCatalog(applyTabletopCatalog(previous.data))));
  const draft=validate(addUpholsteryFields(applyDeepSeatCatalog(applyTabletopCatalog(state.draft))));
  const releases=fresh ? state.releases : [...state.releases, {
    version:previous.version+1, created:new Date().toISOString(),
    note:'Independent upholstery rates and furniture-base pricing',
    approvedBy:'TXTUR authorized coordinated release', digest:digest(data), data,
  }];
  return {...state, edit:state.edit+Number(!fresh), draft, releases,
    migrations:{...state.migrations, upholsteryPricing:releases.at(-1).version}};
}
