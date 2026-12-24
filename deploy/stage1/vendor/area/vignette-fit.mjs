import {footprintOverlaps, footprintOutlines, doorSwingOverlaps, distance, seatingModules, footprintGap, worldFootprint, vector, placedShape} from './geometry.mjs';
import {spacing, coffeeClearance} from './spacing-rules.mjs';

const segmentFootprint = (a,b,width) => ({
  x:(a[0]+b[0])/2,y:(a[1]+b[1])/2,width:distance(a,b),depth:width,
  rotation:Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI,
});
function obstacles(plan) {
  const paths=(plan.paths||[]).flatMap(path=>path.points.slice(1).map((b,i)=>segmentFootprint(path.points[i],b,path.width)));
  const walls=(plan.walls||[]).flatMap(wall=>{
    if(!wall.bow)return [segmentFootprint(wall.a,wall.b,1)];
    // Conservatively protect the curved wall's bounding footprint.
    return [segmentFootprint(wall.a,wall.b,distance(wall.a,wall.b)*Math.abs(wall.bow)/100+1)];
  });
  return [...(plan.pieces||[]).filter(p=>p.elementType!=='light'),...walls,...paths];
}
const angles={north:0,east:90,south:180,west:270};
function orient(piece,region,anchor) {
  const angle=angles[anchor]??0, r=angle*Math.PI/180;
  const w=angle%180?region.depth:region.width, d=angle%180?region.width:region.depth;
  const x=piece.x-w/2,y=piece.y-d/2;
  return {...piece,x:region.x+region.width/2+x*Math.cos(r)-y*Math.sin(r),
    y:region.y+region.depth/2+x*Math.sin(r)+y*Math.cos(r),rotation:(piece.rotation+angle)%360};
}
function valid(pieces,region,plan) {
  const blocked=obstacles(plan);
  return pieces.every((piece,i)=>footprintOutlines(piece).flat().every(([x,y])=>
    x>=region.x-.001&&x<=region.x+region.width+.001&&y>=region.y-.001&&y<=region.y+region.depth+.001)
    && !pieces.slice(0,i).some(other=>footprintOverlaps(piece,other))
    && !blocked.some(other=>footprintOverlaps(piece,other))
    && !(plan.openings||[]).filter(o=>o.type==='door').some(door=>doorSwingOverlaps(door,piece)));
}
const make=(slot,name,x,y,width,depth,rotation=0)=>({slot,name,x,y,width,depth,rotation,custom:true,color:'#b8cbbc',shape:'rectangle'});
function localDimensions(region,anchor){
  return ['east','west'].includes(anchor)?[region.depth,region.width]:[region.width,region.depth];
}
function sectionalLayout(request,sectional,coffeeProduct){
  const {region,anchor='north',profile='preferred',coffee=true,chairs=2,sideTables=1}=request;
  const [w,d]=localDimensions(region,anchor);
  const modules=seatingModules(sectional);
  const back=modules.filter(m=>Math.abs(m.y)<.01);
  const returns=modules.filter(m=>m.y>0);
  if(!back.length||!returns.length)return null;
  const bodyDepth=Math.max(...back.map(m=>m.depth));
  const leftReturn=returns.some(m=>Math.abs(m.x)<.01);
  const returnWidth=leftReturn?Math.max(...returns.map(m=>m.x+m.width)):sectional.width-Math.min(...returns.map(m=>m.x));
  const gap=coffee?coffeeClearance(profile):spacing.chairs;
  const sideSpan=sideTables?20+spacing.sideTable:0;
  const totalWidth=sectional.width+sideSpan;
  const top=spacing.boundary;
  if(totalWidth+2*spacing.boundary>w||top+sectional.depth+(sideTables===2?sideSpan:0)>d-spacing.boundary)return null;
  const left=(w-totalWidth)/2+(leftReturn?0:sideSpan);
  const openLeft=left+(leftReturn?returnWidth+gap:0);
  const openRight=left+sectional.width-(leftReturn?0:returnWidth+gap);
  const clearWidth=openRight-openLeft;
  const center=(openLeft+openRight)/2;
  const parts=[{...sectional,slot:'sectional',x:left+sectional.width/2,y:top+sectional.depth/2,rotation:0}];
  if(sideTables)parts.push(make('side-1','Side Table',
    leftReturn?left+sectional.width+spacing.sideTable+10:left-spacing.sideTable-10,top+bodyDepth-10,20,20));
  if(sideTables===2)parts.push(make('side-2','Side Table',
    left+(leftReturn?returnWidth/2:sectional.width-returnWidth/2),top+sectional.depth+spacing.sideTable+10,20,20));
  const tableWidth=coffeeProduct?.width||Math.min(48,Math.round(clearWidth*.75));
  const tableDepth=coffeeProduct?.depth||Math.min(36,tableWidth);
  const tableTop=top+bodyDepth+gap;
  if(coffee){
    if(tableWidth>clearWidth||tableWidth<12)return null;
    const coffeeX=leftReturn?openLeft+tableWidth/2:openRight-tableWidth/2;
    const table=make('coffee','Coffee Table',coffeeX,tableTop+tableDepth/2,tableWidth,tableDepth);
    parts.push(coffeeProduct?{...coffeeProduct,slot:'coffee',x:table.x,y:table.y,rotation:0}:table);
  }
  const chairsWidth=chairs*30+Math.max(0,chairs-1)*spacing.chairs;
  if(chairs&&chairsWidth>clearWidth)return null;
  const chairTop=coffee?tableTop+tableDepth+gap:top+bodyDepth+spacing.passage;
  if(chairs&&chairTop+32+spacing.boundary>d)return null;
  for(let i=0;i<chairs;i++)parts.push(make('chair-'+(i+1),'Lounge Chair',
    center+(i-(chairs-1)/2)*(30+spacing.chairs),chairTop+16,30,32,180));
  // The open lane gives every chair an unobstructed front and keeps both
  // seating faces at least the chosen reach distance from the coffee table.
  for(const part of parts.filter(p=>p.slot==='coffee'||p.slot.startsWith('chair'))){
    if(footprintGap(parts[0],part).distance+1e-6<gap)return null;
  }
  return parts.map(p=>orient(p,region,anchor));
}
function layout(request,anchorPiece,coffeeProduct) {
  const {region,anchor='north',profile='preferred',coffee=true,chairs=2,sideTables=1}=request;
  const [w,depth]=localDimensions(region,anchor);
  const gap=coffee?coffeeClearance(profile):spacing.chairs, sofaWidth=anchorPiece.width, sofaDepth=anchorPiece.depth;
  const bodyDepth=sofaDepth;
  const tableWidth=coffeeProduct?.width||Math.round(sofaWidth*.625),tableDepth=coffeeProduct?.depth||24,chairDepth=32;
  const sideSpan=20+spacing.sideTable;
  const totalWidth=Math.max(sofaWidth+sideTables*sideSpan,chairs*30+Math.max(0,chairs-1)*spacing.chairs);
  const totalDepth=Math.max(sofaDepth,bodyDepth+(coffee?gap+tableDepth:0)+(chairs?gap+chairDepth:0));
  if(totalWidth+2*spacing.boundary>w||totalDepth+2*spacing.boundary>depth)return null;
  const left=(w-sofaWidth-sideTables*sideSpan)/2+(sideTables===2?sideSpan:0),top=(depth-totalDepth)/2,center=left+sofaWidth/2;
  const parts=[{...anchorPiece,slot:'sofa',x:center,y:top+sofaDepth/2,rotation:0}];
  if(sideTables)parts.push(make('side-1','Side Table',left+sofaWidth+spacing.sideTable+10,top+bodyDepth-10,20,20));
  if(sideTables===2)parts.push(make('side-2','Side Table',left-spacing.sideTable-10,top+bodyDepth-10,20,20));
  if(coffee){
    const table=make('coffee','Coffee Table',center,top+bodyDepth+gap+tableDepth/2,tableWidth,tableDepth);
    parts.push(coffeeProduct?{...coffeeProduct,slot:'coffee',x:table.x,y:table.y,rotation:0}:table);
  }
  const chairY=top+totalDepth-chairDepth/2;
  for(let i=0;i<chairs;i++)parts.push(make('chair-'+(i+1),'Lounge Chair',
    center+(i-(chairs-1)/2)*(30+spacing.chairs),chairY,30,chairDepth,180));
  return parts.map(p=>orient(p,region,anchor));
}
function conversational(request){
  const {region,anchor='north',profile='preferred',coffee=true,chairs=4,sideTables=0}=request;
  const [w,d]=localDimensions(region,anchor);
  const gap=coffee?coffeeClearance(profile):spacing.chairs,cx=w/2,cy=d/2;
  const parts=[];
  const tableWidth=chairs>=4?36:30,tableDepth=chairs>=4?36:24;
  if(coffee)parts.push(make('coffee','Coffee Table',cx,cy,tableWidth,tableDepth));
  const horizontal=(coffee?tableWidth/2+gap:gap/2)+16;
  const vertical=(coffee?tableDepth/2+gap:gap/2)+16;
  const seats=[[cx,cy-vertical,0],[cx,cy+vertical,180],[cx-horizontal,cy,270],[cx+horizontal,cy,90]];
  if(chairs===1)seats[0]=[cx,coffee?cy-vertical:cy,0];
  seats.slice(0,chairs).forEach(([x,y,rotation],i)=>parts.push(make('chair-'+(i+1),'Lounge Chair',x,y,30,32,rotation)));
  for(let i=0;i<sideTables;i++)parts.push(make('side-'+(i+1),'Side Table',cx+(i===0?-1:1)*(horizontal+28),cy+vertical,20,20));
  return parts.map(p=>orient(p,region,anchor));
}
function diningCandidates(request,catalog,plan){
  const {region,anchor='north',diningClearance=true}=request;
  const [w,d]=localDimensions(region,anchor);
  const margin=diningClearance?spacing.passage:spacing.boundary;
  const candidates=catalog.filter(p=>matchesRole(p,'dining')).flatMap(p=>[0,90].map(rotation=>{
    const footprint={...p,slot:'dining',x:w/2,y:d/2,rotation,tableClearance:diningClearance};
    const width=rotation?p.depth:p.width,depth=rotation?p.width:p.depth;
    if(width+margin*2>w||depth+margin*2>d)return null;
    const table=orient(footprint,region,anchor);
    const envelope={...table,width:table.width+2*margin,depth:table.depth+2*margin,shape:'rectangle',custom:true};
    return valid([envelope],region,plan)?[table]:null;
  })).filter(Boolean);
  return candidates.sort((a,b)=>b[0].width*b[0].depth-a[0].width*a[0].depth);
}
export function solveVignette(request,plan={},catalog=[]){
  const type=request.type||'sofa';
  if(type==='chairs'){
    const parts=conversational(request);
    return parts.length&&valid(parts,request.region,plan)?[parts]:[];
  }
  if(type==='dining')return uniqueArrangements(diningCandidates(request,catalog,plan));
  let anchors=catalog.filter(p=>matchesRole(p,type)&&(request.allowModular!==false||!p.modular&&!p.modules?.length)&&
    (request.seatDepth==='standard'?p.depth===(type==='sectional'?p.depth:36)&&!p.deepSeat:
     request.seatDepth==='deep'?p.deepSeat||p.depth===40:true));
  if(!catalog.length&&type==='sofa'){
    anchors=[96,84,72].map(width=>make('sofa','Sofa',0,0,width,36));
  }
  const footprintArea=p=>p.modules?.length?p.modules.reduce((sum,m)=>sum+m.width*m.depth,0):type==='sectional'?(p.deepSeat?40:36)*(p.width+p.depth-(p.deepSeat?40:36)):p.width*p.depth;
  anchors.sort((a,b)=>type==='sectional'?b.width*b.depth-a.width*a.depth||footprintArea(b)-footprintArea(a):b.width-a.width||b.depth-a.depth);
  const coffeeTables=catalog.filter(p=>matchesRole(p,'coffee')).sort((a,b)=>b.width*b.depth-a.width*a.depth);
  const arrangements=anchors.flatMap(p=>{
    const maximumWidth=p.width*.67;
    const tables=request.coffee===false?[]:coffeeTables.filter(table=>table.width<=maximumWidth);
    for(const table of [...tables,null]){
      const pieces=type==='sectional'?sectionalLayout(request,p,table):layout(request,p,table);
      if(pieces&&valid(pieces,request.region,plan))return [pieces];
    }
    return [];
  });
  return uniqueArrangements(arrangements);
}
function uniqueArrangements(arrangements){
  const seen=new Set();
  return arrangements.filter(parts=>{
    const p=parts[0],key=[p.slot,p.width,p.depth,p.rotation].join(':');
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}
function matchesRole(product,slot) {
  const category=String(product.category||'').toLowerCase(),family=String(product.family||'').toLowerCase();
  if(slot==='sofa')return /sofa|loveseat/.test(category)&&!/sectional|chaise/.test(category+' '+product.name)&&!product.orientation;
  if(slot==='sectional')return /sectional/.test(category)&&!/chaise/.test(product.name||'');
  if(slot==='dining')return /dining table/.test(category+' '+family);
  if(slot==='coffee')return /coffee/.test(category+" "+family);
  if(slot.startsWith('side'))return /side|end table/.test(category+" "+family);
  return /lounge chair|accent chair/.test(category);
}
function sameSize(product,slot){
  if(slot.slot==='sofa'){
    // Catalog sofas of the same nominal length can differ by an inch or two.
    const nominal=width=>Math.round(width/12);
    return product.depth===slot.depth&&product.width<=slot.width&&
      (product.width===slot.width||(!product.modules?.length&&!slot.modules?.length&&slot.width-product.width<=2&&nominal(product.width)===nominal(slot.width)));
  }
  if(slot.slot==='sectional'||slot.slot==='dining')return product.width===slot.width&&product.depth===slot.depth;
  return product.width<=slot.width&&product.depth<=slot.depth;
}
export function tableShapeName(product) {
  const shape=placedShape(product);
  if(shape==='ellipse')return product.width===product.depth?'Round':'Oval';
  if(shape==='pill')return 'Pill';
  return product.width===product.depth?'Square':'Rectangular';
}
function toLocal(anchor,piece){
  const [cos,sin]=vector(anchor.rotation);
  const x=piece.x-anchor.x,y=piece.y-anchor.y;
  return {x:x*cos+y*sin,y:-x*sin+y*cos};
}
function reflowCoffee(pieces,index,product,profile){
  const previous=pieces[index],gap=coffeeClearance(profile);
  const anchor=pieces.find(p=>p.slot==='sectional'||p.slot==='sofa');
  const coffee={...product,slot:'coffee',custom:Boolean(product.custom),rotation:previous.rotation,x:previous.x,y:previous.y};
  const next=pieces.map((piece,i)=>i===index?coffee:piece);
  if(anchor){
    let x=0,y=anchor.depth/2+gap+coffee.depth/2;
    if(anchor.slot==='sectional'){
      const parts=seatingModules(anchor);
      const back=parts.filter(p=>Math.abs(p.y)<.01),returns=parts.filter(p=>p.y>0);
      if(!back.length||!returns.length)return null;
      const bodyDepth=Math.max(...back.map(p=>p.depth));
      const leftReturn=returns.some(p=>Math.abs(p.x)<.01);
      const face=leftReturn?Math.max(...returns.map(p=>p.x+p.width))-anchor.width/2:
        Math.min(...returns.map(p=>p.x))-anchor.width/2;
      x=face+(leftReturn?1:-1)*(gap+coffee.width/2);
      y=-anchor.depth/2+bodyDepth+gap+coffee.depth/2;
      // Keep the entire table on the open side of the sectional back.
      if(x-coffee.width/2 < -anchor.width/2 || x+coffee.width/2 > anchor.width/2)return null;
    }
    Object.assign(coffee,worldFootprint(anchor,{x,y,rotation:0}));
    // Reposition the chair row for the new table depth, keeping the
    // established horizontal spacing and orientation.
    for(let i=0;i<next.length;i++){
      const chair=next[i];
      if(!chair.slot.startsWith('chair'))continue;
      const local=toLocal(anchor,chair);
      const position=worldFootprint(anchor,{x:local.x,y:y+coffee.depth/2+gap+chair.depth/2,rotation:180});
      next[i]={...chair,x:position.x,y:position.y,rotation:position.rotation};
    }
    if(footprintGap(anchor,coffee).distance+1e-6<gap)return null;
  }else{
    // Chairs in a conversation circle retain their directions around the table.
    for(let i=0;i<next.length;i++){
      const chair=next[i];
      if(!chair.slot.startsWith('chair'))continue;
      const [dx,dy]=vector(chair.rotation+90);
      const reach=Math.abs(dx)*coffee.width/2+Math.abs(dy)*coffee.depth/2;
      next[i]={...chair,x:coffee.x-dx*(reach+gap+chair.depth/2),y:coffee.y-dy*(reach+gap+chair.depth/2)};
    }
  }
  return next;
}
export function substitute(pieces,index,product,region,plan={},profile='preferred') {
  const slot=pieces[index];
  if(!slot||(!matchesRole(product,slot.slot)&&!(product.custom&&product.slot===slot.slot)))return null;
  if(slot.slot==='coffee'){
    const next=reflowCoffee(pieces,index,product,profile);
    return next&&valid(next,region,plan)?next:null;
  }
  if(!sameSize(product,slot))return null;
  let next=pieces.map((p,i)=>i===index?{...product,slot:p.slot,x:p.x,y:p.y,rotation:p.rotation,
    tableClearance:p.tableClearance,custom:Boolean(product.custom)}:p);
  const sectional=next.find(p=>p.slot==='sectional');
  if(sectional){
    const original=pieces.find(p=>p.slot==='sectional');
    if(slot.slot==='sectional'){
      const side=p=>seatingModules(p).some(m=>m.y>0&&m.x===0);
      if(side(sectional)!==side(original))return null;
      const coffeeIndex=next.findIndex(p=>p.slot==='coffee');
      if(coffeeIndex!==-1){
        next=reflowCoffee(next,coffeeIndex,next[coffeeIndex],profile);
        if(!next)return null;
      }
    }
    for(const part of next.filter(p=>p.slot==='coffee'||p.slot.startsWith('chair'))){
      if(footprintGap(sectional,part).distance+1e-6<coffeeClearance(profile))return null;
    }
  }
  return valid(next,region,plan)?next:null;
}
export function productMatches(pieces,index,catalog,region,plan,profile='preferred') {
  return catalog.filter(product=>substitute(pieces,index,product,region,plan,profile));
}
