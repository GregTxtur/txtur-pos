export function runLimit(catalog, {block, family}) {
  if (block) return 256;
  const {standard = 4, Roll = 7} = catalog.armWidths || {};
  return family === 'Roll' ? 240 + 2 * (Roll - standard) : 240;
}

export function assertRunLimit(catalog, options, dimensions) {
  const limit = runLimit(catalog, options);
  if (dimensions.some(width => width > limit)) {
    throw Error(`A finished run exceeds ${limit}″. Request a custom quote for a larger build.`);
  }
}

function centerUnits(count, max) {
  if (count <= max) return count ? [count] : [];
  if (count <= 2 * max) return [Math.floor(count / 2), Math.ceil(count / 2)];
  return [max, ...centerUnits(count - 2 * max, max), max];
}

export function straightSplits(options) {
  const {block, family, linear:{count,bay,chaise}}=options;
  if (chaise || !Number.isInteger(count) || count < (block?3:4) || count > (block?7:8)) return [];
  const max=block?2:3;
  const arm=block?8:family==='Roll'?7:4;
  const splits=[];
  function mirror(remaining, ends) {
    if (remaining===0 || remaining<=max) {
      splits.push([...ends,...(remaining?[remaining]:[]),...ends.toReversed()]);
    }
    for(let seats=1; seats<=Math.min(max,Math.floor(remaining/2)); seats++) {
      mirror(remaining-2*seats,[...ends,seats]);
    }
  }
  mirror(count,[]);
  const spread=split=>{
    const widths=split.map((seats,i)=>seats*bay+(i===0||i===split.length-1?arm:0));
    return Math.max(...widths)-Math.min(...widths);
  };
  return splits.sort((a,b)=>a.length-b.length || spread(a)-spread(b));
}

export function assembleLinear(catalog, options) {
  const {block, family, depth, linear: {bay, count, chaise, extension, split} = {}} = options;
  if (!(block ? [32,40] : [25,29]).includes(bay) || !Number.isInteger(count) ||
      count < 2 || count > (block ? 7 : 8) || !['','L','R'].includes(chaise) ||
      ![24,28].includes(extension) || !(block ? [40] : [36,40]).includes(depth) ||
      (block && chaise && bay !== 32)) throw Error('Choose a valid straight sofa layout.');
  const source = block ? catalog.block : catalog;
  const arm = block ? 8 : family === 'Roll' ? catalog.armWidths?.Roll || 7 : catalog.armWidths?.standard || 4;
  const max = block ? 2 : 3;
  function seat(n, side) {
    if (block) {
      const stem = (bay === 32 ? ['80308','80309'] : ['80319','80310'])[n-1];
      return {id:stem+(side||'N'), count:n, arm:side};
    }
    const id = side ? `SS-SEAT-${bay}-${n}-${side}`
      : n > 1 ? `SS-FUSED-${bay}-${n}` : bay === 25 ? '80410' : 'SS-ARMLESS-29';
    return {id,count:n,arm:side};
  }
  const interior = n => centerUnits(n,max).map(count => seat(count,null));
  const splits=straightSplits(options);
  const requested=split===undefined ? splits[0] : splits.find(option=>option.join('+')===split);
  if(split!==undefined&&!requested) throw Error('Choose a valid module split for this straight sofa.');
  let pieces;
  if (chaise) {
    const end = {id:block ? '80313'+chaise : `SS-CHAISE-${depth}-${extension}-${bay}-${chaise}`,
      count:1,arm:chaise,type:'chaise'};
    const endCount = Math.min(max,count-1);
    pieces=[end,...interior(count-1-endCount),seat(endCount,chaise==='L'?'R':'L')];
    if(chaise==='R')pieces.reverse();
  } else if (!block && count <= 3) {
    pieces=[seat(count,'B')];
  } else if (block && count===2) {
    pieces=[{id:bay===32?'80309':'80318',count,arm:'B'}];
  } else {
    pieces=requested.map((n,i)=>seat(n,i===0?'L':i===requested.length-1?'R':null));
  }
  let width=0;
  const shapes=pieces.map(piece=>{
    const part=source[piece.id];
    if(!Number.isFinite(part?.price) || !Number.isFinite(part.width)) throw Error('This module needs a price and width in Master Pricing.');
    const type=piece.type||'seat';
    const sides=piece.arm==='B'?2:piece.arm?1:0;
    const w=part.width+(!block && family==='Roll' ? sides*(arm-(catalog.armWidths?.standard||4)) : 0);
    const h=type==='chaise'?(block?80:part.depth):depth;
    const shape={...piece,type,x:width,y:0,w,h,bay,axis:'back',armWidth:arm,price:part.price,
      factorySku:block?piece.id:part.factorySku??null};
    width+=w;
    return shape;
  });
  assertRunLimit(catalog,options,[width]);
  const totalDepth=Math.max(...shapes.map(p=>p.h));
  return {width,totalDepth,rightDepth:totalDepth,shapes,
    subtotal:shapes.reduce((sum,p)=>sum+Math.round(p.price*100),0)/100,
    modules:shapes.map(p=>({componentCode:p.id,factorySku:p.factorySku,arm:p.arm,type:p.type,seatBay:bay,
      seats:p.count,bodyDepth:depth,width:p.w,depth:p.h,x:p.x,y:p.y,run:'straight'}))};
}

export function linearCatalogMatch(matrix, quote, build, result) {
  if (!matrix || !quote) return null;
  const {layout, family, system, cover, wood, finish, leg, insert, swatchFile}=build;
  const {bay,count,chaise}=layout.linear;
  const style=family.toLowerCase();
  const length=bay===25?'7':'8';
  const key=system==='block'
    ? (!chaise && count===2 ? bay===32?'80-inch-block-loveseat':'8-foot-block-sofa' : null)
    : count!==3 ? null : chaise ? `${style}-${length}-chaise-${style==='shelter'?'sofa':'sectional'}` : `${style}-${length}-sofa`;
  const product=matrix.products[key];
  if(!product) return null;
  const selections={layout:product.default.layout, depth:layout.depth===40&&system!=='block'?'deep':'standard',
    insert,legWood:wood,legFinish:finish,legShape:leg,
    material:['carroll','leather'].includes(cover)?'leather':'crypton'};
  if(chaise) {
    selections.orientation=chaise==='L'?'Left Chaise':'Right Chaise';
    selections.chaiseExtension=layout.linear.extension;
  }
  if(cover==='burch') selections.burchSwatch=swatchFile||true;
  if(cover==='carroll') selections.carrollSwatch=swatchFile||true;
  const priced=quote(product,matrix,Object.fromEntries(Object.entries(selections).filter(([,value])=>value!=null)));
  const dimensions=priced.deep?priced.variant?.deepDimensions:priced.variant?.dimensions;
  const expectedDepth=chaise?result.totalDepth:layout.depth;
  return dimensions?.width===result.width && dimensions.depth===expectedDepth && Number.isFinite(priced.amount)
    ? {product,variant:priced.variant,deep:priced.deep,amount:priced.amount} : null;
}

export function linearCatalogPrice(matrix, quote, build, result) {
  return linearCatalogMatch(matrix,quote,build,result)?.amount??null;
}


export function sectionalCatalogMatch(matrix, quote, build, result) {
  const {layout,family,system,cover,wood,finish,leg,insert,swatchFile}=build;
  if (layout.shape==='straight') return linearCatalogMatch(matrix,quote,build,result);
  if (!matrix || !quote || system!=='sofa' || layout.shape!=='L' || layout.corner!=='tight' ||
      !layout.runs.every(run=>run.bay===25&&!run.chaise&&run.seats.length===1&&[2,3].includes(run.seats[0])))return null;
  const [back,returnRun]=layout.runs.map(run=>run.seats[0]);
  const style=family.toLowerCase();
  const key=back===returnRun ? (back===2 ? (style==='shelter'?'shelter-sectional-standard':style+'-sectional')
    : style+'-large-sectional') : style+'-long-sectional';
  const product=matrix.products[key];
  if (!product) return null;
  const deep=layout.depth===40;
  const candidate=product.variants.find(variant=>{
    const dimensions=deep?variant.deepDimensions:variant.dimensions;
    return dimensions?.width===result.width&&dimensions.depth===result.totalDepth&&
      (!variant.layout || variant.layout.includes(back+returnRun+1+' seat'));
  }) || product.variants.find(variant=>{
    const dimensions=deep?variant.deepDimensions:variant.dimensions;
    return dimensions?.width===result.width&&dimensions.depth===result.totalDepth;
  });
  if(!candidate)return null;
  const selections={layout:candidate.layout,orientation:candidate.orientation,depth:deep?'deep':'standard',
    insert,legWood:wood,legFinish:finish,legShape:leg,material:['leather','carroll'].includes(cover)?'leather':'crypton'};
  if(cover==='burch')selections.burchSwatch=swatchFile||true;
  if(cover==='carroll')selections.carrollSwatch=swatchFile||true;
  const priced=quote(product,matrix,Object.fromEntries(Object.entries(selections).filter(([,value])=>value!=null)));
  return Number.isFinite(priced.amount)?{product,variant:priced.variant,deep:priced.deep,amount:priced.amount}:null;
}
