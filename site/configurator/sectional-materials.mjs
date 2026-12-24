import {approvedBetaOptions,seatingWidth} from './block-pos/beta-block-costs.mjs';

export function materialPrice(catalog, result, system, selections, standardResult) {
  const block=system==='block';
  const source=block?catalog.block:catalog;
  const rules=catalog.materialRules;
  const deep=!block&&result.modules.some(module=>module.bodyDepth===40);
  if(deep&&!standardResult)throw Error('A standard-depth reference assembly is needed for a Deep price.');
  const pricedResult=deep?standardResult:result;
  const modules=pricedResult.modules.map(module=>({module,datum:source[module.componentCode]}));
  let amount=pricedResult.subtotal;
  let deepPremium=0;
  if(deep&&rules.sofaModulePricing) {
    const rate=catalog['80410']?.deepPremium;
    if(!Number.isFinite(rate)||rate<0)throw Error('The custom Deep-seat rate is unavailable.');
    const positions=result.modules.reduce((total,module)=>total+(module.type==='corner'
      ? module.componentCode==='SS-ARC-71'?2:1
      : module.type==='chaise'?1:module.type==='seat'?module.seats:0),0);
    deepPremium=positions*rate;
  }
  if(selections.cover==='fabric' && Number.isFinite(rules.cryptonRate)) {
    const yards=modules.reduce((total,{datum})=>total+datum.fabricYards,0);
    const reference=modules.reduce((total,{datum})=>total+datum.cryptonReferenceYards,0);
    const included=modules.reduce((total,{datum})=>total+datum.fabricCharge,0);
    if(![yards,reference,included].every(Number.isFinite)) throw Error('Crypton pricing needs confirmed reference fabric quantities.');
    const furnitureBase=amount-included;
    const referenceAdjustment=included-Math.round(reference*27.93*100)/100;
    amount=Math.round((furnitureBase+Math.round(yards*rules.cryptonRate*100)/100+referenceAdjustment)*100)/100;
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
      fabricCharge+=datum.fabricCharge;
    }
    amount=(amount-fabricCharge)+Math.round(leatherArea*leatherRate*100)/100;
  }
  if(selections.cover==='burch') {
    if(!Number.isFinite(rules.burchRate)||modules.some(({datum})=>!(datum?.fabricYards>0)||!Number.isFinite(datum?.fabricCharge))) {
      throw Error('Burch pricing needs confirmed fabric yardage for every component.');
    }
    const yards=modules.reduce((total,{datum})=>total+datum.fabricYards,0);
    const included=modules.reduce((total,{datum})=>total+datum.fabricCharge,0);
    amount=(amount-included)+Math.max(included,Math.round(yards*rules.burchRate*100)/100);
  }
  if(selections.insert==='spring'&&block) {
    const span=result.shapes.reduce((total,p)=>total+seatingWidth(
      {...p,type:p.type==='seat'?(p.arm==='L'?'left':p.arm==='R'?'right':'armless'):p.type},
      approvedBetaOptions),0);
    amount+=span/32*approvedBetaOptions.springCoreSellingPricePer32;
  }
  if(selections.wood!=='German Beech') {
    const legs=modules.reduce((total,{module,datum})=>total+(block
      ? module.type==='chaise'?approvedBetaOptions.legsPerChaise:approvedBetaOptions.legsPerUnit
      : datum.legs||4),0);
    const premium=block?approvedBetaOptions.legSpeciesSellingPricePerLeg[selections.wood==='White Oak'?'Oak':'Walnut']
      : rules.sofaPremiumLeg;
    amount+=legs*premium;
  }
  amount=Math.round((amount*(1+rules.adjustment)+deepPremium)*100)/100;
  const {endings,cap}=catalog.rounding;
  const rounded=Math.min(...endings.map(end=>Math.ceil((amount-end)/10)*10+end));
  return rounded-amount<=amount*cap+0.000001?rounded:amount;
}
