import {assertRunLimit} from './linear-sofa.mjs';
import {blockComponents} from './block-pos/catalog.mjs';
import {blockGeometry} from './block-pos/engine.mjs';

const corner=blockComponents.find(p=>p.id==='80305');
// These are seating bays, excluding the eight-inch arm on an armed module.
const bays=new Map([
  ...['80308N','80308L','80308R','80309N','80309L','80309R'].map(id=>[id,32]),
  ...['80319N','80319L','80319R','80310N','80310L','80310R'].map(id=>[id,40]),
]);

function buildSpans(bay) {
  const open=blockComponents.filter(p=>p.type==='armless'&&bays.get(p.id)===bay);
  const spans=new Map([[0,[]]]);
  for(let count=0;count<5;count++) {
    for (const [width,ids] of [...spans]) {
      if(ids.length!==count) continue;
      for(const p of open) if(width+p.width<=400&&!spans.has(width+p.width)) {
        spans.set(width+p.width,[...ids,p.id]);
      }
    }
  }
  return spans;
}
const widths=new Map([32,40].map(bay=>[bay,buildSpans(bay)]));
function candidates(side,bay) {
  const ends=blockComponents.filter(p=>bays.get(p.id)===bay&&p.type===side);
  return [...widths.get(bay)].flatMap(([width,ids])=>ends.map(end=>({width:width+end.width,ids:[...ids,end.id]})));
}

export function fitBlockSectional(catalog, options, limits, direction) {
  const u=options.shape==='U';
  const targets=[limits.width,limits.right,...(u?[limits.left]:[])];
  if(targets.some(n=>!Number.isFinite(n)||n<36||n>360)) throw Error('Enter each target dimension between 36 and 360 inches.');
  const accepts=(n,target)=>direction==='over'?n>=target:n<=target;
  const ranked=(choices,target,allowance)=>choices.filter(x=>accepts(x.width+allowance,target))
    .sort((a,b)=>Math.abs(a.width+allowance-target)-Math.abs(b.width+allowance-target)||a.ids.length-b.ids.length);
  const runCount=u?3:2;
  const selections=options.runs.slice(0,runCount);
  if (options.mixWidths&&selections.some(run=>!widths.has(run.bay))) {
    throw Error('Choose a 32-inch or 40-inch seat width for each Block run.');
  }
  const combinations=options.mixWidths?[selections.map(run=>run.bay)]
    : [32,40].map(bay=>Array(runCount).fill(bay));
  let best;
  for (const [backBay,rightBay,leftBay] of combinations) {
    const a=ranked(candidates('left',u?leftBay:backBay),u?limits.left:limits.width,corner.width);
    const b=ranked(candidates('right',rightBay),limits.right,corner.width);
    const c=u?ranked([...widths.get(backBay)].filter(([,ids])=>ids.length>0).map(([width,ids])=>({width,ids})),
      limits.width,2*corner.width):[null];
    for(const left of a) for(const right of b) for(const center of c) {
      const error=(left.width+corner.width-(u?limits.left:limits.width))**2
        +(right.width+corner.width-limits.right)**2+(u?(center.width+2*corner.width-limits.width)**2:0);
      if(best&&error>=best.error) continue;
      const assembly={shape:options.shape,a:left.ids,b:right.ids,...(u?{c:center.ids}:{})};
      let model;
      try { model=blockGeometry({assembly}); } catch { continue; }
      if(options.enforceRunLimit && [model.width,u?model.runs.c:model.depth,u?model.runs.a:0].some(n=>n>256)) continue;
      if(!accepts(model.width,limits.width)||(!u&&!accepts(model.depth,limits.right))) continue;
      best={error,model};
    }
  }
  if(!best) throw Error('No Block layout fits those measurements. Try changing a dimension or fit direction.');
  return {error:best.error,assembly:best.model.assembly,result:blockResult(catalog,options,best.model)};
}

export function blockRunKey(shape,index) {
  return (shape==='U'?['c','b','a']:['a','b'])[index];
}

export function blockRunUnits(assembly,key) {
  return assembly[key].map(id=>{
    const part=blockComponents.find(p=>p.id===id);
    return {...part,bay:bays.get(id),seats:(part.width-(part.type==='armless'?0:8))/bays.get(id)};
  });
}

export function editBlockRun(catalog,options,assembly,key,index,action) {
  const units=blockRunUnits(assembly,key);
  const first=units[index],second=units[index+1];
  const find=(count,type)=>blockComponents.find(p=>p.type===type&&bays.get(p.id)===first.bay
    &&p.width===first.bay*count+(type==='armless'?0:8));
  let replace,remove;
  if(action==='split'&&first?.seats===2&&units.length<6) {
    replace=[find(1,'armless'),find(1,first.type)];
    remove=1;
  } else if(action==='fuse'&&first?.seats===1&&second?.seats===1&&first.bay===second.bay) {
    replace=[find(2,second.type)];
    remove=2;
  } else throw Error('Those Block units cannot be changed together.');
  if(replace.some(p=>!p||!Number.isFinite(catalog.block[p.id]?.price))) throw Error('This Block module is unavailable.');
  const ids=assembly[key].slice();
  ids.splice(index,remove,...replace.map(p=>p.id));
  const updated={...assembly,[key]:ids};
  return {assembly:updated,result:assembleBlock(catalog,options,updated)};
}

export function assembleBlock(catalog,options,assembly) {
  return blockResult(catalog,options,blockGeometry({assembly}));
}

function blockResult(catalog,options,model) {
  const u=options.shape==='U';
  if(options.enforceRunLimit) assertRunLimit(catalog,{block:true},[model.width,u?model.runs.c:model.depth,u?model.runs.a:0]);
  const shapes=model.nodes.map(p=>{
    const end=p.id.at(-1);
    const mirrored=options.mirrored&&options.shape==='L'&&['L','R'].includes(end);
    const sku=mirrored?p.id.slice(0,-1)+(end==='L'?'R':'L'):p.id;
    const item=catalog.block[sku];
    if(!Number.isFinite(item?.price)) throw Error(`Block component ${sku} needs a price in Master Pricing.`);
    const axis=p.rotation===270?'left':p.rotation===90?'right':'back';
    const arm=p.arms.left?(mirrored?'R':'L'):p.arms.right?(mirrored?'L':'R'):null;
    const armWidth=arm?8:0;
    const bay=bays.get(sku);
    const count=bay?(p.width-armWidth)/bay:null;
    return {...p,id:sku,type:p.type==='corner'?'corner':'seat',style:'tight',
      w:p.drawWidth||p.width,h:p.drawDepth||p.depth,x:p.x-model.originX,axis,arm,
      armWidth,bay,count,price:item.price,factorySku:sku};
  });
  const subtotal=shapes.reduce((n,p)=>n+Math.round(p.price*100),0)/100;
  return {width:model.width,totalDepth:model.depth,rightDepth:u?model.runs.c:model.runs.b,
    leftDepth:u?model.runs.a:undefined,shapes,subtotal,modules:shapes.map(p=>({
      componentCode:p.id,factorySku:p.id,arm:p.arm,seatBay:p.bay??null,seats:p.count,bodyDepth:40,type:p.type,
      x:options.mirrored?model.width-p.x-p.w:p.x,y:p.y,width:p.w,depth:p.h,
      run:options.mirrored&&p.axis==='right'?'left':p.axis,
    }))};
}
