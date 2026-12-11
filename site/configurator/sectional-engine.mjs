import {assertRunLimit} from './linear-sofa.mjs';
const cornerId = (depth, style) => style === 'arc' ? 'SS-ARC-71'
  : depth === 40 ? '80440D' : 'SS-CORNER-36';
const seatId = (bay,count,arm) => arm ? `SS-SEAT-${bay}-${count}-${arm}`
  : count===1 ? (bay===25?'80410':'SS-ARMLESS-29') : `SS-FUSED-${bay}-${count}`;
const chaiseId = (depth,extension,bay,arm) => {
  const base=`SS-CHAISE-${depth}-${extension}`;
  return !arm&&bay===(depth===36?25:29) ? base : `${base}-${bay}-${arm||'N'}`;
};
const terminalArm = (options,index) => {
  if (options.shape==='U'&&index===0) return null;
  // From the seated position. Mirroring the L swaps the two terminal arm sides.
  const rightArm = options.shape==='L'&&options.mirrored ? index===1 : index!==1;
  return rightArm?'R':'L';
};
// Shared module prices use the standard four-inch arm.
const armWidthDelta = (catalog, options, arm) =>
  arm && options.family === 'Roll' && catalog.armWidths
    ? catalog.armWidths.Roll - catalog.armWidths.standard : 0;
const runNames = ['Back', 'Right return', 'Left return'];

function part(catalog, id) {
  const component = catalog[id];
  if (!component || !Number.isFinite(component.price) || component.price <= 0 ||
      !Number.isFinite(component.width) || component.width <= 0) {
    throw Error('A component is missing a price or width in Master Pricing.');
  }
  return {...component, id};
}

function resolve(catalog, options) {
  const {shape, depth, corner, runs, mixWidths} = options;
  if (!['L','U'].includes(shape) || ![36,40].includes(depth) || !['tight','arc'].includes(corner) ||
      !Array.isArray(runs) || runs.length !== (shape === 'L' ? 2 : 3)) throw Error('Choose a supported sectional layout.');
  if (!mixWidths && new Set(runs.map(run => run.bay)).size > 1) {
    throw Error('Use one seat width throughout, or allow different widths across corners.');
  }
  return {
    corner:part(catalog, cornerId(depth,corner)),
    runs:runs.map((run, index) => {
      if (![25,29].includes(run.bay) || !Array.isArray(run.seats) || run.seats.length > 12 ||
          run.seats.some(count => ![1,2,3].includes(count)) ||
          ![0,24,28].includes(run.chaise) || (!run.seats.length && !run.chaise) ||
          (shape === 'U' && index === 0 && run.chaise)) throw Error(`Choose valid units for the ${runNames[index].toLowerCase()}.`);
      const arm = terminalArm(options,index);
      const seats = run.seats.map((count,i) => {
        const attachedArm = !run.chaise&&i===run.seats.length-1 ? arm : null;
        return {...part(catalog,seatId(run.bay,count,attachedArm)),count,bay:run.bay,arm:attachedArm,type:'seat'};
      });
      if (run.chaise) seats.push({...part(catalog,chaiseId(depth,run.chaise,run.bay,arm)),bay:run.bay,arm,type:'chaise'});
      return seats.map(piece => ({
        ...piece, width:piece.width + armWidthDelta(catalog,options,piece.arm),
      }));
    }),
  };
}

const span = parts => parts.reduce((total,p) => total + p.width, 0);

export function assemble(catalog, options) {
  const model = resolve(catalog,options);
  const {depth,shape,corner:style} = options;
  const c = model.corner.width;
  const u = shape === 'U';
  const [back,right,left] = model.runs;
  const rightX = (u ? c : 0) + span(back);
  const width = rightX + c;
  const shapes = [{...model.corner, type:'corner', style, side:'right', x:rightX,y:0,w:c,h:c}];
  if (u) shapes.push({...model.corner, type:'corner', style, side:'left', x:0,y:0,w:c,h:c});
  let x = u ? c : rightX;
  for (const p of back) {
    if (!u) x -= p.width;
    shapes.push({...p,axis:'back',x,y:0,w:p.width,h:p.type==='chaise'?p.depth:depth});
    if (u) x += p.width;
  }
  for (const [pieces, side] of [[right,'right'],[left,'left']]) {
    if (!pieces) continue;
    let y=c;
    for (const p of pieces) {
      const w=p.type==='chaise'?p.depth:depth;
      shapes.push({...p,axis:side,x:side==='right'?width-w:0,y,w,h:p.width});
      y += p.width;
    }
  }
  const inline = shapes.filter(p => p.type !== 'corner');
  for (const [i,a] of inline.entries()) {
    for (const b of inline.slice(i+1)) {
      if (a.x < b.x+b.w && b.x < a.x+a.w && a.y < b.y+b.h && b.y < a.y+a.h) {
        throw Error('These units overlap. Widen the back or move a chaise.');
      }
    }
  }
  if (shapes.some(p=>p.x<0 || p.x+p.w>width)) throw Error('This chaise is wider than the available sectional footprint.');
  const rightDepth = c+span(right);
  const leftDepth = u ? c+span(left) : undefined;
  const totalDepth = Math.max(rightDepth,leftDepth||0,...shapes.map(p=>p.y+p.h));
  if (options.enforceRunLimit) assertRunLimit(catalog,options,[width,u?rightDepth:totalDepth,leftDepth]);
  const units = new Map();
  for (const {id,name,price,factorySku,arm} of shapes) {
    const item = units.get(id) || {id,name,price,factorySku,arm:arm||null,quantity:0};
    item.quantity++;
    units.set(id,item);
  }
  const subtotal = [...units.values()].reduce((sum,p)=>sum+Math.round(p.price*100)*p.quantity,0)/100;
  const {endings,cap} = catalog.rounding;
  const rounded = Math.min(...endings.map(ending=>Math.ceil((subtotal-ending)/10)*10+ending));
  const price=rounded-subtotal<=subtotal*cap+0.000001 ? rounded : subtotal;
  const modules=shapes.map(p=>({
    componentCode:p.id, factorySku:p.factorySku??null, arm:p.arm??null,
    type:p.type, seatBay:p.bay??null, seats:p.count??null, bodyDepth:depth,
    width:p.w, depth:p.h, x:options.mirrored&&shape==='L'?width-p.x-p.w:p.x, y:p.y,
    run:options.mirrored&&shape==='L'&&p.axis==='right'?'left':p.axis??p.side,
  }));
  return {width,totalDepth,rightDepth,leftDepth,price,subtotal,units:[...units.values()],shapes,modules};
}

function fuseSeats(count) {
  const seats = [];
  for (let remaining=count; remaining>0;) {
    const size = Math.min(3,remaining);
    seats.push(size);
    remaining -= size;
  }
  return seats;
}

export function fitSectional(catalog, options, limits, direction='under') {
  if (!['under','over'].includes(direction)) throw Error('Choose whether to fit under or over your measurements.');
  const over=direction==='over';
  const corner = part(catalog,cornerId(options.depth,options.corner)).width;
  const u = options.shape==='U';
  const targets = [limits.width,limits.right,...(u?[limits.left]:[])];
  if (targets.some(value=>!Number.isFinite(value)||value<36||value>360)) {
    throw Error('Enter each target dimension between 36 and 360 inches.');
  }
  resolve(catalog,{...options,runs:options.runs.map(run=>({...run,seats:[1]}))});
  const backChaise = !u && options.runs[0].chaise
    ? options.depth+options.runs[0].chaise : 0;
  const runChoices = options.runs.map((run,index) => {
    const arm=terminalArm(options,index);
    const terminalWidth = run.chaise
      ? part(catalog,chaiseId(options.depth,run.chaise,run.bay,arm)).width
      : part(catalog,seatId(run.bay,1,arm)).width-run.bay;
    const fixed = corner*(u&&index===0?2:1)+terminalWidth+armWidthDelta(catalog,options,arm);
    const available=targets[index]-fixed;
    const minimum = run.chaise?0:1;
    const choice=count=>{
      const length=fixed+count*run.bay;
      return {run:{...run,seats:fuseSeats(count)}, length:!u&&index===1?Math.max(length,backChaise):length};
    };
    if (over) {
      const first = index===1&&!u&&backChaise>=targets[1]
        ? minimum : Math.max(minimum,Math.ceil(available/run.bay));
      return Array.from({length:37-first},(_,i)=>choice(first+i));
    }
    const largest = Math.floor(available/run.bay);
    if (largest<minimum) throw Error('There isn’t room for that run with the selected corner and end units.');
    return Array.from({length:largest-minimum+1},(_,i)=>choice(largest-i));
  });
  let best;
  for (const back of runChoices[0]) for (const right of runChoices[1]) {
    const partialError=(limits.width-back.length)**2+(limits.right-right.length)**2;
    if (best&&partialError>=best.error) continue;
    for (const left of u?runChoices[2]:[null]) {
      const error=partialError+(u?(limits.left-left.length)**2:0);
      if (best&&error>=best.error) continue;
      const fit = {...options,runs:u?[back.run,right.run,left.run]:[back.run,right.run]};
      let result;
      try { result=assemble(catalog,fit); } catch(error) {
        if (!/overlap|footprint|exceeds/.test(error.message)) throw error;
        continue;
      }
      const measurements=[result.width,u?result.rightDepth:result.totalDepth,...(u?[result.leftDepth]:[])];
      if (measurements.some((value,index)=>over?value<targets[index]:value>targets[index])) continue;
      best={options:fit,result,error};

      if (error===0) return best;
    }
  }
  if (!best) throw Error('No supported layout fits those measurements. Try another target or request a custom quote.');
  return best;
}
