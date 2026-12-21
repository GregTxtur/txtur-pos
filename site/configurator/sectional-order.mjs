import {assembleLinear,sectionalCatalogMatch} from './linear-sofa.mjs';
import {assemble} from './sectional-engine.mjs';
import {assembleBlock,blockRunUnits,blockRunKey} from './sectional-block.mjs';
import {materialPrice} from './sectional-materials.mjs';

const woods=['German Beech','White Oak','Walnut'];
const finishes=['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout'];

export function sectionalQuote(catalog, build, matrix, quote) {
  const {system, family, layout, assembly, cover, insert, wood, finish, leg}=build;
  const block=system==='block';
  const straight=layout?.shape==='straight';
  if ((!block && system!=='sofa') || (!block && !['Sleek','Sway','Shelter','Roll'].includes(family)) ||
      !layout || !['L','U','straight'].includes(layout.shape) || typeof layout.mirrored!=='boolean' ||
      (layout.shape!=='L' && layout.mirrored) || typeof layout.mixWidths!=='boolean' ||
      !['fabric','burch','leather','carroll'].includes(cover) || !['foam','spring'].includes(insert) ||
      !woods.includes(wood) || !finishes.includes(finish) || (wood==='Walnut' && finish!=='Clear Coat') ||
      !(block?['Block Leg']:['5¼″ Round Taper','5¼″ Square Taper']).includes(leg)) {
    throw Error('Choose a valid sectional layout and finish.');
  }
  if (block && !straight) {
    if (!assembly || assembly.shape!==layout.shape) throw Error('Choose a Block layout.');
    const indices=layout.shape==='U'?[0,1,2]:[0,1];
    const widths=indices.map(index=>{
      const key=blockRunKey(layout.shape,index);
      if (!Array.isArray(assembly[key]) || assembly[key].length>6) throw Error('Choose valid Block modules.');
      const bays=new Set(blockRunUnits(assembly,key).map(unit=>unit.bay));
      if (bays.size!==1 || ![32,40].includes([...bays][0])) throw Error('Use one Block seat width per run.');
      return [...bays][0];
    });
    if (!layout.mixWidths && new Set(widths).size!==1) throw Error('Use one Block width throughout.');
    if (!assembly.a.at(-1)?.endsWith('L') || !assembly.b.at(-1)?.endsWith('R')) {
      throw Error('Choose a Block layout with both end arms.');
    }
  }
  const result=straight ? assembleLinear(catalog,{...layout,block,family})
    : block?assembleBlock(catalog,{...layout,enforceRunLimit:true},assembly):assemble(catalog,{...layout,family,enforceRunLimit:true});
  const match=sectionalCatalogMatch(matrix,quote,build,result);
  const standardResult=!block&&layout.depth===40&&!match
    ? straight?assembleLinear(catalog,{...layout,block,family,depth:36})
      :assemble(catalog,{...layout,family,depth:36,enforceRunLimit:true})
    :undefined;
  const amount=match?.amount ?? materialPrice(catalog,result,system,build,standardResult);
  if (!Number.isFinite(amount) || amount<=0) throw Error('This configuration needs a price review.');
  const widths=[result.width,result.rightDepth,...(result.leftDepth?[result.leftDepth]:[])];
  const size=widths.map(width=>width+'″').join(' × ');
  const details=[
    ['Layout',straight?'Straight sofa':layout.shape==='U'?'Three backs':layout.mirrored?'Two backs · Left':'Two backs · Right'],
    [straight?'Overall dimensions':'Run lengths',size],
    ...(straight ? [['Chaise',layout.linear.chaise==='L'?'Left':layout.linear.chaise==='R'?'Right':'None']] : []),
    ['Body depth',`${block?40:layout.depth}″`],
    ['Seat feel',insert==='spring'?'Spring Core':'High-Tech Foam'],
    ['Upholstery',cover==='carroll'?'Carroll Leather':cover==='leather'?'Moore & Giles Leather':cover==='burch'?'Burch Fabric':'Crypton Home Performance Fabric'],
    ['Leg shape',leg],['Wood species',wood],['Finish',finish],
  ];
  const source=block?catalog.block:catalog;
  const components=result.modules.map(({componentCode,factorySku,run})=>{
    const name=source[componentCode].name;
    return [name,run?run.replace(/^./,c=>c.toUpperCase())+' run':'',factorySku?'SKU '+factorySku:''].filter(Boolean).join(' · ');
  });
  return {amount,title:`${block?'Block':family} ${straight?'Straight Sofa':'Sectional'} · ${size}`,details,components,catalogPriced:Boolean(match)};
}
