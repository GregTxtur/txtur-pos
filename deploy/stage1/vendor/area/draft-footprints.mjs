import {baseProductTitle} from './product-title.mjs';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {createRequire} from 'node:module';

const require=createRequire(import.meta.url);
const config=process.argv[2];
const pricing=require(join(config,'pricing.js'));
const input=JSON.parse(readFileSync(0,'utf8'));
const read=name=>JSON.parse(readFileSync(join(config,name),'utf8'));
const matrix=input.pricing?.matrix||read('matrix.json');
const components=input.pricing?.sectional||read('sectional-components.json');
const shapeRules=JSON.parse(readFileSync(new URL('./catalog-shapes.json',import.meta.url),'utf8'));
const {assemble}=await import(join(config,'sectional-engine.mjs'));
const {assembleBlock}=await import(join(config,'sectional-block.mjs'));
const {assembleLinear}=await import(join(config,'linear-sofa.mjs'));
const draft=input.cart||input;
const cart=Array.isArray(draft)?{lines:draft}:draft;
const lines=cart.lines||[];
const {saleTotals}=require(join(process.argv[3],'cart.js'));
const {lineNets}=saleTotals(lines,cart.discounts,cart.fulfillment==='delivery'?cart.deliveryFee:null);

function basicShape(title,size='') {
  for(const [kind,patterns] of Object.entries(shapeRules)){
    if(patterns.some(pattern=>new RegExp(pattern,'i').test(title)))return kind;
  }
  if(/\b(?:round|oval)\b/i.test(size||title))return 'ellipse';
  if(/\bsofa\b/i.test(title))return 'sofa';
  return 'rectangle';
}

function footprint(line) {
  if(line.sectional){
    const {system,family,layout,assembly}=line.sectional;
    const options={...layout,family,block:system==='block'};
    const built=layout.shape==='straight'?assembleLinear(components,options)
      :options.block?assembleBlock(components,options,assembly):assemble(components,options);
    return {width:built.width,depth:built.totalDepth,shape:'modules',
      deepSeat:system==='sofa'&&layout.depth===40,
      modules:built.modules.map(({x,y,width,depth,type,bodyDepth})=>({x,y,width,depth,type,
        ...(type==='corner'&&layout.corner==='arc'&&system==='sofa'&&{
          cornerStyle:'arc',cornerSide:x===0?'left':'right',bodyDepth
        })})),
      category:layout.shape==='straight'?'Sofas & Loveseats':'Sectionals'};
  }
  if(line.consoleBuild)return {width:line.consoleBuild.width,depth:line.consoleBuild.depth,shape:'rectangle',category:'Tables'};
  const product=matrix.products[line.product];
  if(!product)return null;
  const {variant,deep}=pricing.quote(product,matrix,line.selections || {});
  const selectedTop=pricing.normalizeTabletopSize(product,line.selections?.top);
  const alternate=product.tableSizes?.find(item=>item.name===selectedTop);
  const dimensions=alternate?.dimensions || (deep?variant?.deepDimensions:variant?.dimensions);
  const cut=line.selections?.customCut;
  if(cut && Math.max(cut.width,cut.depth)>95)return null;
  if(cut)return {width:cut.width,depth:cut.depth,shape:cut.shape==='round'?'ellipse':'rectangle',category:'Tables'};
  const size=alternate?.name || variant?.size || '';
  return {...dimensions,shape:basicShape(product.title,size),category:product.category || '',size,orientation:variant?.orientation,deepSeat:deep};
}
function importLine(line,index) {
  const name=line.title || matrix.products[line.product]?.title || 'Saved item';
  const quantity=Number.isInteger(line.quantity)&&line.quantity>0?line.quantity:1;
  try {
    const item=footprint(line);
    if(item && [item.width,item.depth].every(n=>Number.isFinite(n)&&n>0)){
      const {width,depth,shape,category,size='',modules,orientation,deepSeat}=item;
      return {name:deepSeat?baseProductTitle(name):name,quantity,width,depth,shape,category,size,modules,orientation,deepSeat,requiresOriginal:Boolean(line.sectional||line.consoleBuild||line.selections?.customCut),
        unitPrice:Number.isFinite(line.amount)&&line.amount>=0?line.amount:undefined,
        posLineCents:Number.isSafeInteger(lineNets[index])&&lineNets[index]>=0?lineNets[index]:undefined};
    }
  }catch {}
  return {name,quantity};
}

process.stdout.write(JSON.stringify(lines.map(importLine)));
