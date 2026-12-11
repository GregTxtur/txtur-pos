// Isolated beta data. Explicitly authorized by Block workbook R:U, rows 7:25,
// and the user's Mandatory Block Pricing Audit request. Never production costs.
export const betaCostVersion='block-mock-costs-v1';
export function createBetaCosts(components){
 const anchor=id=>{const c=components.find(c=>c.id===id);if(!c||[c.wood,c.production,c.upholstery].some(v=>!Number.isFinite(v)))throw Error('The documented scaling anchor is unavailable.');return c;};
 const costs={};
 for(const c of components){
  if([c.wood,c.production,c.upholstery].every(Number.isFinite))continue;
  const a=anchor(c.name.includes('Sofa')?'80310L':c.name.includes('Loveseat')?'80309L':'80305');
  const footprint=c.width*c.depth/(a.width*a.depth),volume=footprint*c.height/a.height;
  // Round mock COST inputs to $5. Upholstery uses documented textile consumption.
  const rounded=x=>Math.max(5,Math.round(x/5)*5);
  costs[c.id]={wood:rounded(a.wood*volume),production:rounded(a.production*footprint),upholstery:rounded(a.upholstery*c.yards/a.yards),classification:'B',mock:true,version:betaCostVersion,anchorId:a.id,sourceRow:c.sourceRow,source:'Block Details-2.xlsx',authorization:'Make Up something reasonable based on scale',method:'Frame: envelope volume ratio; production: footprint ratio; upholstery labor: fabric yardage ratio; nearest $5',productionApproved:false};
 }
 return {id:betaCostVersion,componentCosts:costs,productionApproved:false,scope:'Block beta missing component costs only; does not authorize insert, leg or finish option rules'};
}
export const betaOptionVersion='block-options-user-2026-10-07-v2';
export const approvedBetaOptions={id:betaOptionVersion,productionApproved:false,source:'User answers, October 7, 2026',springCoreSellingPricePer32:100,hiTechFoamIncluded:true,armCountOverrides:{'80309S':2,'80308':2,'80317':2,'80318':2},legsPerUnit:4,legsPerChaise:5,legSpeciesSellingPricePerLeg:{Beech:0,Oak:10,Walnut:10},finishesIncluded:true,seatWidthModel:'Armless full finished width; one-arm minus 8 inches; explicitly both-arm minus 16 inches; corner / chaise 32 inches; prorate',rounding:'Add selling-price surcharges after margin, then apply existing graceful whole-dollar rounding'};
export function seatingWidth(c,rules){if(rules?.armCountOverrides?.[c.id]!==undefined)return c.width-8*rules.armCountOverrides[c.id];if(c.type==='corner'||c.type==='chaise')return 32;if(c.type==='armless'||c.type==='ottoman')return c.width;if(c.type==='left'||c.type==='right')return c.width-8;if(c.name.includes('Both Arms'))return c.width-16;return null;}
