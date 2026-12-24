export const radians = degrees => degrees * Math.PI / 180;
export const normalizeAngle = degrees => (degrees % 360 + 360) % 360;
export const distance = (a,b) => Math.hypot(b[0]-a[0],b[1]-a[1]);
export const offset = (point,dx,dy) => [point[0]+dx,point[1]+dy];
export function vector(degrees) {
  return [Math.cos(radians(degrees)),Math.sin(radians(degrees))]
    .map(value => Math.abs(value)<1e-12 ? 0 : value);
}
export function seatingModules(piece) {
  if(piece.modules?.length)return piece.modules;
  if(piece.custom||piece.elementType)return [];
  const {width,depth,name='',size='',orientation}=piece;
  const chaise=name.includes('Chaise')&&/\b(?:Sleek|Sway|Shelter|Roll)\b/i.test(name);
  const corner=/\b(?:Sleek|Sway|Shelter|Roll)\b.*\bSectional\b/i.test(name);
  if(!chaise&&!corner)return [];

  const roll=/\bRoll\b/i.test(name);
  const deep=piece.deepSeat??(/\bdeep\b/i.test(size)||[94,119].includes(depth));
  const bodyDepth=deep?40:36;
  // Catalog chaise seats are 25″ and 29″ plus the outer arm.
  const arm=roll?7:4;
  const chaiseSeat=width>=(roll?101:95)?29:25;
  const returnWidth=chaise?chaiseSeat+arm:bodyDepth;
  if(width<=returnWidth||depth<=bodyDepth)return [];
  const facing=orientation||size;
  // Match the configured sectional diagram. Its long-left layout returns on the right.
  const returnsLeft=chaise?/left chaise/i.test(facing):/long right/i.test(facing);
  return [
    {x:0,y:0,width,depth:bodyDepth},
    {x:returnsLeft?0:width-returnWidth,y:bodyDepth,width:returnWidth,depth:depth-bodyDepth},
  ];
}

export function coffeeClearanceFaces(piece) {
  const {width,depth,name=''}=piece;
  const parts=seatingModules(piece);
  if(!parts.length)return [{x:0,y:depth/2,dx:0,dy:1}];
  const face=(x,y,dx,dy)=>({x:x-width/2,y:y-depth/2,dx,dy});
  if(!piece.modules?.length){
    const [back,extension]=parts;
    const left=extension.x===0;
    const start=left?extension.width:0;
    const end=left?width:extension.x;
    const faces=[face((start+end)/2,back.depth,0,1)];
    if(!/\bchaise\b/i.test(name))faces.push(face(
      left?extension.width:extension.x,extension.y+extension.depth/2,left?1:-1,0));
    return faces;
  }
  const epsilon=1e-6;
  const at=(a,b)=>Math.abs(a-b)<epsilon;
  const back=parts.filter(part=>at(part.y,0));
  if(!back.length)return [];
  const front=Math.min(...back.map(part=>part.depth));
  const left=parts.filter(part=>part.y>epsilon&&at(part.x,0));
  const right=parts.filter(part=>part.y>epsilon&&at(part.x+part.width,width));
  const endWidth=side=>side.length?Math.min(...side.map(part=>part.width)):0;
  const start=endWidth(left),end=width-endWidth(right);
  const seats=back.filter(part=>part.type!=='chaise'&&at(part.depth,front))
    .map(part=>[Math.max(start,part.x),Math.min(end,part.x+part.width)]).filter(([a,b])=>b>a);
  const faces=[];
  if(seats.length)faces.push(face((Math.min(...seats.map(([a])=>a))+Math.max(...seats.map(([,b])=>b)))/2,front,0,1));
  for(const [run,direction] of [[left,1],[right,-1]]){
    const w=endWidth(run);
    const seats=run.filter(part=>part.type!=='chaise'&&at(part.width,w));
    if(seats.length)faces.push(face(direction===1?w:width-w,
      (Math.min(...seats.map(part=>part.y))+Math.max(...seats.map(part=>part.y+part.depth)))/2,direction,0));
  }
  return faces;
}

export function footprintPoints(piece) {
  const modules=seatingModules(piece);
  if(modules.length)return moduleFootprints(piece,modules).flatMap(part=>
    part.cornerStyle==='arc'?arcCornerPolygons(part).flat():rectanglePoints(part));
  const shape=placedShape(piece);
  if(shape==='ellipse'||shape==='pill'){
    const points=outline(piece).filter((_,index)=>index%6===0);
    if(shape==='pill'){
      const mids=rectanglePoints(piece);
      points.push(mids[1],mids[3],mids[5],mids[7]);
    }
    return points;
  }
  if(shape==='barrel')return outline(piece).filter((_,index)=>index%8===0||index>=49);
  if(shape==='contour')return outline(piece).filter((_,index)=>index%4===0||index>=18);
  return rectanglePoints(piece);
}

// Recover a modular footprint from its real components. Preserve the visible
// position of each module when an older custom-size edit changed the envelope.
export function reconcileModuleDimensions(piece) {
  if(!piece.modules?.length)return false;
  const dimensions=piece.modules.map(m=>[m.x,m.y,m.width,m.depth]);
  if(dimensions.some(m=>!m.every(Number.isFinite)||m[2]<=0||m[3]<=0))return false;
  const width=Math.max(...dimensions.map(([x,,w])=>x+w));
  const depth=Math.max(...dimensions.map(([,y,,d])=>y+d));
  if(Math.abs(width-piece.width)<1e-6&&Math.abs(depth-piece.depth)<1e-6)return false;
  if(![piece.width,piece.depth,piece.x,piece.y].every(Number.isFinite))return false;
  const [cos,sin]=vector(piece.rotation);
  const dx=(width-piece.width)/2,dy=(depth-piece.depth)/2;
  piece.x+=dx*cos-dy*sin;
  piece.y+=dx*sin+dy*cos;
  piece.width=width;piece.depth=depth;
  return true;
}

function rectanglePoints({x,y,width,depth,rotation}) {
  const [cos,sin]=vector(rotation);
  return [[-1,-1],[0,-1],[1,-1],[1,0],[1,1],[0,1],[-1,1],[-1,0]].map(([u,v]) => {
    const dx=u*width/2,dy=v*depth/2;
    return [x+dx*cos-dy*sin,y+dx*sin+dy*cos];
  });
}
export function nearestPoint(at,points,limit) {
  let best;
  for (const p of points) {
    const gap=distance(at,p);
    if (gap<=limit) { best=p;limit=gap; }
  }
  return best;
}
export function arcGeometry(a,b,bow) {
  const chord=distance(a,b);
  const sagitta=chord*bow/200;
  if (!sagitta) return null;
  const radius=chord**2/(8*Math.abs(sagitta))+Math.abs(sagitta)/2;
  const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];
  return {
    path:`M${a.join(' ')} A${radius} ${radius} 0 0 ${bow>0?0:1} ${b.join(' ')}`,
    midpoint:offset(mid,-(b[1]-a[1])/chord*sagitta,(b[0]-a[0])/chord*sagitta),
  };
}
export function fitOpening(point,walls,width,tolerance) {
  let best;
  for (const [index,{a,b,bow}] of walls.entries()) {
    const length=distance(a,b);
    if (bow || length<width) continue;
    const dx=(b[0]-a[0])/length,dy=(b[1]-a[1])/length;
    const projection=(point[0]-a[0])*dx+(point[1]-a[1])*dy;
    if (projection<0 || projection>length) continue;
    const gap=distance(point,offset(a,dx*projection,dy*projection));
    if (gap>tolerance) continue;
    const start=Math.max(0,Math.min(length-width,projection-width/2));
    best={index,a:offset(a,dx*start,dy*start),b:offset(a,dx*(start+width),dy*(start+width))};
    tolerance=gap;
  }
  return best;
}

export function straightWallRuns(walls) {
  const tolerance=1e-5;
  const lines=[];
  for (const {a,b,bow} of walls) {
    const length=distance(a,b);
    if (bow || length<=tolerance) continue;
    let dx=(b[0]-a[0])/length,dy=(b[1]-a[1])/length;
    if (dx < -tolerance || (Math.abs(dx)<=tolerance && dy<0)) {dx=-dx;dy=-dy;}
    const normal=-dy*a[0]+dx*a[1];
    let group=lines.find(line=>Math.abs(dx-line.dx)<tolerance &&
      Math.abs(dy-line.dy)<tolerance && Math.abs(normal-line.normal)<tolerance);
    if(!group){group={dx,dy,normal,spans:[]};lines.push(group);}
    const project=([x,y])=>x*group.dx+y*group.dy;
    group.spans.push([project(a),project(b)].sort((x,y)=>x-y));
  }
  return lines.flatMap(({dx,dy,normal,spans})=>{
    const runs=[];
    for(const span of spans.sort((a,b)=>a[0]-b[0])){
      const last=runs.at(-1);
      if(last&&span[0]<=last[1]+tolerance)last[1]=Math.max(last[1],span[1]);
      else runs.push(span);
    }
    const point=t=>[dx*t-dy*normal,dy*t+dx*normal];
    const intersections=[];
    for(const {a,b,bow} of walls){
      if(bow)continue;
      const perpendicularA=-dy*a[0]+dx*a[1]-normal;
      const perpendicularB=-dy*b[0]+dx*b[1]-normal;
      if(Math.abs(perpendicularB-perpendicularA)<tolerance)continue;
      const fraction=-perpendicularA/(perpendicularB-perpendicularA);
      if(fraction < -tolerance || fraction > 1+tolerance)continue;
      const [x,y]=offset(a,(b[0]-a[0])*fraction,(b[1]-a[1])*fraction);
      intersections.push(dx*x+dy*y);
    }
    intersections.sort((a,b)=>a-b);
    return runs.flatMap(([a,b])=>{
      const cuts=[a];
      for(const at of intersections) {
        if(at>cuts.at(-1)+tolerance && at<b-tolerance) cuts.push(at);
      }
      cuts.push(b);
      return cuts.slice(1).map((end,index)=>({a:point(cuts[index]),b:point(end),length:end-cuts[index]}));
    });
  });
}

export function architecturalLength(inches) {
  const tenths=Math.round(inches*10);
  const feet=Math.floor(tenths/120);
  const remainder=(tenths%120)/10;
  return feet ? `${feet}′${remainder ? ` ${remainder}″` : ''}` : `${remainder}″`;
}

export function measurementLength(inches,units) {
  const inchesLabel=`${Number(inches.toFixed(2))}″`;
  if(units==='inches')return inchesLabel;
  const mixedLabel=architecturalLength(inches);
  return units==='both'?`${inchesLabel} / ${mixedLabel}`:mixedLabel;
}

function clipToPositiveAxis(polygon,axis) {
  const clipped=[];
  for(const [index,a] of polygon.entries()){
    const b=polygon[(index+1)%polygon.length];
    if(a[axis]>=0)clipped.push(a);
    if((a[axis]>=0)!==(b[axis]>=0)){
      const t=a[axis]/(a[axis]-b[axis]);
      clipped.push(offset(a,(b[0]-a[0])*t,(b[1]-a[1])*t));
    }
  }
  return clipped;
}

function outline(piece) {
  const shape=placedShape(piece);
  let points;
  if(['ellipse','barrel','pill'].includes(shape)){
    const [cos,sin]=vector(piece.rotation);
    const r=pillRadius(piece.width,piece.depth);
    points=Array.from({length:shape==='barrel'?49:48},(_,index)=>{
      const theta=shape==='barrel'?Math.PI+Math.PI*index/48:2*Math.PI*index/48;
      const ux=Math.cos(theta),uy=Math.sin(theta);
      const x=shape==='pill'?r*ux+Math.sign(ux)*(piece.width/2-r):piece.width/2*ux;
      const y=shape==='pill'?r*uy+Math.sign(uy)*(piece.depth/2-r):piece.depth/2*uy;
      return offset([piece.x,piece.y],x*cos-y*sin,x*sin+y*cos);
    });
    if(shape==='barrel')points.push(rectanglePoints(piece)[4],rectanglePoints(piece)[6]);
  }else if(shape==='contour'){
    const w=piece.width/2,d=piece.depth/2,r=roundedBackRadius(piece.width,piece.depth);
    const [cos,sin]=vector(piece.rotation);
    const corner=(x,start)=>Array.from({length:9},(_,i)=>{
      const theta=start+i*Math.PI/16;
      return [x+r*Math.cos(theta),-d+r+r*Math.sin(theta)];
    });
    points=[...corner(-w+r,Math.PI),...corner(w-r,Math.PI*1.5),[w,d],[-w,d]]
      .map(([x,y])=>offset([piece.x,piece.y],x*cos-y*sin,x*sin+y*cos));
  }else points=rectanglePoints(piece).filter((_,index)=>index%2===0);
  return points;
}

export function worldFootprint(parent,local) {
  const [cos,sin]=vector(parent.rotation);
  return {...local,x:parent.x+local.x*cos-local.y*sin,y:parent.y+local.x*sin+local.y*cos,
    rotation:parent.rotation+(local.rotation||0)};
}

export function tableLegZones(table) {
  const side=8,halfWidth=table.width/2,halfDepth=table.depth/2;
  const shape=placedShape(table);
  const radius=pillRadius(table.width,table.depth);
  const inset=radius*(1-Math.SQRT1_2);
  const x=shape==='ellipse'?halfWidth*Math.SQRT1_2:halfWidth-(shape==='pill'?inset:0);
  const y=shape==='ellipse'?halfDepth*Math.SQRT1_2:halfDepth-(shape==='pill'?inset:0);
  if(x<side||y<side)return [];
  return [-1,1].flatMap(u=>[-1,1].map(v=>({
    x:u*(x-side/2),y:v*(y-side/2),width:side,depth:side,rotation:0,
  })));
}

function moduleFootprints(piece,modules) {
  return modules.map(part=>worldFootprint(piece,{
    x:part.x+part.width/2-piece.width/2,y:part.y+part.depth/2-piece.depth/2,
    width:part.width,depth:part.depth,
    cornerStyle:part.cornerStyle,cornerSide:part.cornerSide,bodyDepth:part.bodyDepth,
  }));
}

function arcCornerPolygons(part) {
  const c=part.width,inner=c-part.bodyDepth;
  const [cos,sin]=vector(part.rotation);
  const point=(radius,theta)=>{
    const xx=radius*Math.sin(theta),yy=c-radius*Math.cos(theta);
    const x=(part.cornerSide==='left'?c-xx:xx)-c/2,y=yy-c/2;
    return [part.x+x*cos-y*sin,part.y+x*sin+y*cos];
  };
  // Split the curved footprint into convex sectors so collision checks respect
  // the open inside corner as well as the outer curve.
  const steps=16;
  return Array.from({length:steps},(_,i)=>{
    const a=i*Math.PI/(2*steps),b=(i+1)*Math.PI/(2*steps);
    return [point(c,a),point(c,b),point(inner,b),point(inner,a)];
  });
}

export function footprintOutlines(piece) {
  const modules=seatingModules(piece);
  return modules.length?moduleFootprints(piece,modules).flatMap(part=>
    part.cornerStyle==='arc'?arcCornerPolygons(part):[outline(part)]):[outline(piece)];
}

function separates(axis,a,b) {
  const [x,y]=axis;
  const project=polygon=>polygon.map(point=>point[0]*x+point[1]*y);
  const first=project(a),second=project(b);
  return Math.max(...first)<=Math.min(...second)+1e-7||Math.max(...second)<=Math.min(...first)+1e-7;
}

function overlap(a,b) {
  return [a,b].every(polygon=>!polygon.some((p,i)=>{
    const q=polygon[(i+1)%polygon.length];
    return separates([p[1]-q[1],q[0]-p[0]],a,b);
  }));
}

export function footprintOverlaps(first,second) {
  return footprintOutlines(first).some(a=>footprintOutlines(second).some(b=>overlap(a,b)));
}

// Compare the actual transformed outline segments. For convex sectors of an
// arc, the nearest segment pair gives the minimum gap to the entire shape.
export function footprintGap(first,second) {
  const a=footprintOutlines(first),b=footprintOutlines(second);
  if(a.some(left=>b.some(right=>overlap(left,right))))return {distance:0,a:[first.x,first.y],b:[second.x,second.y],overlapping:true};
  let best={distance:Infinity};
  function compare(vertices,edges,reverse){
    for(const point of vertices)for(const [i,start] of edges.entries()){
      const end=edges[(i+1)%edges.length];
      const dx=end[0]-start[0],dy=end[1]-start[1],length=dx*dx+dy*dy;
      const t=length?Math.max(0,Math.min(1,((point[0]-start[0])*dx+(point[1]-start[1])*dy)/length)):0;
      const nearest=[start[0]+dx*t,start[1]+dy*t],gap=distance(point,nearest);
      if(gap<best.distance)best={distance:gap,a:reverse?nearest:point,b:reverse?point:nearest,overlapping:false};
    }
  }
  for(const left of a)for(const right of b){compare(left,right,false);compare(right,left,true);}
  return best;
}

function pointToEdge(p,a,b) {
  const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
  const t=length?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)):0;
  return distance(p,[a[0]+dx*t,a[1]+dy*t]);
}

export function simplifyPath(points,tolerance) {
  if(points.length<=2)return points;
  const keep=new Set([0,points.length-1]);
  const spans=[[0,points.length-1]];
  while(spans.length){
    const [first,last]=spans.pop();
    let furthest=tolerance,index=-1;
    for(let i=first+1;i<last;i++){
      const error=pointToEdge(points[i],points[first],points[last]);
      if(error>furthest){furthest=error;index=i;}
    }
    if(index!==-1){keep.add(index);spans.push([first,index],[index,last]);}
  }
  return points.filter((_,index)=>keep.has(index));
}

function chairGap(a,b) {
  if(overlap(a,b))return 0;
  let gap=Infinity;
  for(const [vertices,edges] of [[a,b],[b,a]])for(const point of vertices)for(const [i,start] of edges.entries()){
    gap=Math.min(gap,pointToEdge(point,start,edges[(i+1)%edges.length]));
  }
  return gap;
}

export function doorSwingOverlaps(door,piece) {
  const {a,b,swing}=doorPose(door);
  const radius=distance(a,b);
  if(radius<=0)return false;
  const ux=(b[0]-a[0])/radius,uy=(b[1]-a[1])/radius;
  const toDoor=([x,y])=>[(x-a[0])*ux+(y-a[1])*uy,
    swing*((y-a[1])*ux-(x-a[0])*uy)];
  return footprintOutlines(piece).some(polygon=>{
    const quadrant=clipToPositiveAxis(clipToPositiveAxis(polygon.map(toDoor),0),1);
    return quadrant.some(([x,y],index)=>{
      const [bx,by]=quadrant[(index+1)%quadrant.length],dx=bx-x,dy=by-y;
      const lengthSquared=dx*dx+dy*dy;
      const t=lengthSquared?Math.max(0,Math.min(1,-(x*dx+y*dy)/lengthSquared)):0;
      return Math.hypot(x+dx*t,y+dy*t)<radius-0.01;
    });
  });
}

export function doorPose({a,b,hinge=1,swing=1}) {
  return hinge===-1 ? {a:b,b:a,swing:-swing} : {a,b,swing};
}

export const diningChairGap=6;

export function diningChairLayout(table,{width,depth},count) {
  const zones=tableLegZones(table).map(outline);
  const backOffset=depth/2-Math.min(4,depth/4);
  const rounded=placedShape(table)==='ellipse';
  const acrossWidth=table.width>=table.depth;
  const long=acrossWidth?table.width:table.depth,short=acrossWidth?table.depth:table.width;
  const seat=(x,y,rotation)=>({x,y,rotation,width,depth});
  function candidates(total){
    if(rounded){
      const w=table.width/2,h=table.depth/2;
      return Array.from({length:16},(_,phase)=>Array.from({length:total},(_,i)=>{
        const angle=2*Math.PI*(i+phase/16)/total;
        const x=w*Math.cos(angle),y=h*Math.sin(angle);
        const normal=Math.atan2(y/(h*h),x/(w*w));
        return seat(x+backOffset*Math.cos(normal),y+backOffset*Math.sin(normal),normal*180/Math.PI+90);
      }));
    }
    return [0,2,1].filter(ends=>ends<=total&&(ends===0||short-16>=width)).flatMap(ends=>{
      const sides=total-ends;
      const counts=[Math.ceil(sides/2),Math.floor(sides/2)];
      const span=long-16;
      if(counts[0]*width+Math.max(0,counts[0]-1)*diningChairGap>span)return [];
      const positions=counts.flatMap((n,row)=>{
        if(!n)return [];
        const spare=span-n*width;
        const gap=n>1?Math.max(diningChairGap,spare/(n+1)):0;
        const margin=(spare-(n-1)*gap)/2;
        return Array.from({length:n},(_,i)=>seat(-span/2+margin+width/2+i*(width+gap),
          (short/2+backOffset)*(row===0?1:-1),row===0?180:0));
      });
      if(ends)positions.push(seat(long/2+backOffset,0,90));
      if(ends===2)positions.push(seat(-long/2-backOffset,0,270));
      return [acrossWidth?positions:positions.map(({x,y,rotation})=>seat(-y,x,rotation+90))];
    });
  }
  for(let total=count;total>0;total--){
    let best=null;
    for(const chairs of candidates(total)){
      const polygons=chairs.map(outline);
      if(polygons.some(chair=>zones.some(zone=>overlap(chair,zone))))continue;
      let gap=Infinity;
      for(const [i,chair] of polygons.entries()){
        for(const other of polygons.slice(i+1))gap=Math.min(gap,chairGap(chair,other));
      }
      if(gap+1e-7>=diningChairGap&&(!best||gap>best.gap))best={chairs,gap};
    }
    if(best)return best;
  }
  return {chairs:[],gap:Infinity};
}

export function placedShape(piece) {
  if(piece.tableShape==='oval'||piece.tableShape==='circle')return 'ellipse';
  return piece.tableShape || piece.shape;
}

export function pillRadius(width,depth) {
  return Math.min(width,depth)/2;
}

export function roundedBackRadius(width,depth) {
  return Math.min(width,depth)*.18;
}
