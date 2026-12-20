import {approvedBetaOptions,seatingWidth} from './block-pos/beta-block-costs.mjs';

export function materialPrice(catalog, result, system, selections) {
  const block=system==='block';
  const source=block?catalog.block:catalog;
  const rules=catalog.materialRules;
  const modules=result.modules.map(module=>({module,datum:source[module.componentCode]}));
  let amount=result.subtotal;
  const includedCharge=value=>Number.isFinite(rules.standardFabricScale)&&Number.isFinite(value)
    ? Math.round(value*rules.standardFabricScale*100)/100 : value;
  if(Number.isFinite(rules.standardFabricScale))amount+=modules.reduce((total,{datum})=>total+
    (Number.isFinite(datum?.fabricCharge)?includedCharge(datum.fabricCharge)-datum.fabricCharge:0),0);
  if(!block && rules.sofaModulePricing) {
    amount+=modules.reduce((total,{module,datum})=>
      total+(module.bodyDepth===40 ? datum.deepPremium ?? 0 : 0),0);
  }
  if(['leather','carroll'].includes(selections.cover)) {
    const leatherRate=selections.cover==='carroll'?rules.carrollRate:rules.leatherRate;
    const anchor=catalog['80410'];
    if(!Number.isFinite(leatherRate)||!(anchor?.fabricYards>0)||!(anchor.leatherArea>0)) {
      throw Error('Leather pricing is unavailable for these components.');
    }
    let leatherArea=0;
    let fabricCharge=0;
    for(const {datum} of modules) {
      if(!(datum?.fabricYards>0)||!Number.isFinite(datum.fabricCharge)) throw Error('Leather pricing needs fabric quantities for every component.');
      const area=datum.leatherArea>0?datum.leatherArea:datum.fabricYards*anchor.leatherArea/anchor.fabricYards;
      leatherArea+=area;
      fabricCharge+=includedCharge(datum.fabricCharge);
    }
    amount+=Math.round(leatherArea*leatherRate*100)/100-fabricCharge;
  }
  if(selections.cover==='burch') {
    if(!Number.isFinite(rules.burchRate)||modules.some(({datum})=>!(datum?.fabricYards>0)||!Number.isFinite(datum?.fabricCharge))) {
      throw Error('Burch pricing needs confirmed fabric yardage for every component.');
    }
    const yards=modules.reduce((total,{datum})=>total+datum.fabricYards,0);
    const included=modules.reduce((total,{datum})=>total+includedCharge(datum.fabricCharge),0);
    amount+=Math.max(0,Math.round(yards*rules.burchRate*100)/100-included);
  }
  if(selections.insert==='spring'&&block) {
    const span=result.shapes.reduce((total,p)=>total+seatingWidth(
      {...p,type:p.type==='seat'?(p.arm==='L'?'left':p.arm==='R'?'right':'armless'):p.type},
      approvedBetaOptions),0);
    amount+=span/32*(rules.blockSpringCorePer32 ?? approvedBetaOptions.springCoreSellingPricePer32);
  }
  if(selections.wood!=='German Beech') {
    const legs=modules.reduce((total,{module,datum})=>total+(block
      ? module.type==='chaise'?approvedBetaOptions.legsPerChaise:approvedBetaOptions.legsPerUnit
      : datum.legs||4),0);
    const premium=block?(selections.wood==='White Oak'?rules.blockOakLegPremium:rules.blockWalnutLegPremium) ?? approvedBetaOptions.legSpeciesSellingPricePerLeg[selections.wood==='White Oak'?'Oak':'Walnut']
      : rules.sofaPremiumLeg;
    amount+=legs*premium;
  }
  amount=Math.round(amount*(1+rules.adjustment)*100)/100;
  const {endings,cap}=catalog.rounding;
  const rounded=Math.min(...endings.map(end=>Math.ceil((amount-end)/10)*10+end));
  const price=rounded-amount<=amount*cap+0.000001?rounded:amount;
  const rate = selections.layout?.shape==='straight'?rules.pricePolicy?.straightRate:rules.pricePolicy?.sectionalRate;
  return rate ? Math.round(price*(1+rate)*100)/100 : price;
}
