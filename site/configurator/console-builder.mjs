import {consoleQuote,evenConsoleShelves,minimumGap,thickness} from './console-model.mjs';

const form=document.querySelector('[data-console-form]');
const dimensions={
  depth:{min:10,max:25,initial:12.5},
  height:{min:16,max:48,initial:36},
  width:{min:24,max:96,initial:72},
};
for(const [name,{min,max,initial}] of Object.entries(dimensions)){
  const select=form.elements[name];
  const half=document.createElement('optgroup');
  half.label='Half Board';
  const full=document.createElement('optgroup');
  full.label='Full Board';
  if(name==='depth')select.append(half,full);
  for(let n=min*2;n<=max*2;n++){
    const value=n/2;
    const label=`${value}″`+(name==='depth'&&value===12.5?' · Half Board':'');
    const target=name==='depth'?(value<=12.5?half:full):select;
    target.append(new Option(label,String(value),false,value===initial));
  }
}
const output=document.querySelector('[data-console-price]');
const openings=document.querySelector('[data-console-openings]');
const diagram=document.querySelector('[data-console-drawing]');
const shelvesPanel=document.querySelector('[data-console-shelves]');
const status=document.querySelector('[data-console-status]');
const add=document.querySelector('[data-console-add-shelf]');
const remove=document.querySelector('[data-console-remove-shelf]');
const shelfCount=document.querySelector('[data-console-count]');
const spaceEvenly=document.querySelector('[data-console-space-evenly]');
const cartButton=document.querySelector('[data-console-cart]');
const quantity=window.TXTURCart?.quantity(cartButton);
const itemNote=window.TXTURCart?.staffNote(cartButton);
const prices=await fetch('/configurator/console-prices.json').then(r=>{
  if(!r.ok) throw Error('Console pricing could not load.');
  return r.json();
});
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const format=n=>Number(n.toFixed(2))+'″';
let shelves=[];
let current;

function inputs(){
  return Object.fromEntries(Object.keys(dimensions).map(key=>[key,Number(form.elements[key].value)]));
}
function redraw(){
  const spec={...inputs(),shelves:[...shelves],finish:form.elements.finish.value};
  current=null;
  cartButton.disabled=true;
  document.querySelector('[data-console-size]').textContent=
    `${format(spec.width)} W × ${format(spec.depth)} D × ${format(spec.height)} H`;
  try {
    const model=consoleQuote(prices,spec);
    current={spec,model};
    output.textContent=money.format(model.amount);
    status.textContent=`${model.stockWidth}′ board length · ${model.board==='half'?'Half Board':'Full Board'} · ${spec.finish==='white'?'Osmo White':'Osmo Clear'}`;
    openings.textContent=spec.shelves.length ? 'Clear openings, bottom to top: '+model.gaps.map(format).join(' / ') : 'Clear opening: '+format(model.gaps[0]);
    draw(spec,model.gaps);
    cartButton.disabled=!window.TXTURCart;
  } catch(error) {
    status.textContent=error.message;
    output.textContent='—';
    openings.textContent='';
    diagram.replaceChildren();
  }
  add.disabled=shelves.length>=4||!current;
  remove.disabled=shelves.length===0;
  spaceEvenly.disabled=remove.disabled;
  shelfCount.value=shelves.length===1?'1 shelf':shelves.length+' shelves';
}
function draw({width,height,depth},gaps){
  const sideX=width+11;
  const face=(x,y,w,h,style='unit')=>`<rect class="${style}" x="${x}" y="${y}" width="${w}" height="${h}"/>`;
  const view=(x,w)=>face(x,0,w,thickness)+face(x,thickness,thickness,height-thickness)+
     face(x+w-thickness,thickness,thickness,height-thickness)+
     shelves.map(bottom=>face(x+thickness,height-bottom-thickness,w-2*thickness,thickness)).join('');
  const caption=(x,y,label)=>`<text class="dimension-text" x="${x}" y="${y}" text-anchor="middle">${label}</text>`;
  const font=Math.max(3,(width+depth)/27);
  let floor=0;
  const clearances=gaps.map(gap=>{
    const center=height-floor-gap/2;
    floor+=gap+thickness;
    return gap>=font*1.5 ? caption(width/2,center+font/3,format(gap)) : '';
  }).join('');
  diagram.innerHTML=`<svg viewBox="-7 -12 ${width+depth+25} ${height+25}" style="--dimension-font:${font}px" role="img" aria-label="Front and side elevations of the console">
    ${view(0,width)}${view(sideX,depth)}${clearances}
    ${caption(width/2,-4,format(width)+' wide')}${caption(sideX+depth/2,-4,format(depth)+' deep')}
    ${caption(width/2,height+8,format(height)+' high · Front')}${caption(sideX+depth/2,height+8,'Side')}
  </svg>`;
}
function refreshShelves(){
  shelvesPanel.replaceChildren();
  const {height}=inputs();
  for(const [i,bottom] of shelves.entries()){
    const label=document.createElement('label');
    const name=document.createElement('span');
    const heading=document.createElement('span');
    heading.className='console-shelf-heading';
    heading.textContent=`Shelf ${i+1}`;
    const field=document.createElement('input');
    field.type='range';field.step='.5';
    field.setAttribute('aria-label',`Shelf ${i+1} underside height above floor`);
    field.min=String(Math.ceil(2*(i?shelves[i-1]+thickness+minimumGap:minimumGap))/2);
    field.max=String(Math.floor(2*(i<shelves.length-1?shelves[i+1]-thickness-minimumGap:height-2*thickness-minimumGap))/2);
    field.value=String(bottom);
    const show=()=>{name.textContent=`${format(shelves[i])} above floor`;};
    field.addEventListener('input',()=>{shelves[i]=Number(field.value);show();redraw();});
    field.addEventListener('change',()=>{
      for(const [j,neighbor] of [...shelvesPanel.querySelectorAll('input')].entries()) {
        if(j===i-1)neighbor.max=String(Math.floor(2*(shelves[i]-thickness-minimumGap))/2);
        if(j===i+1)neighbor.min=String(Math.ceil(2*(shelves[i]+thickness+minimumGap))/2);
      }
    });
    show();
    const caption=document.createElement('span');
    caption.className='console-shelf-caption';
    caption.append(heading,name);
    label.append(caption,field);
    shelvesPanel.append(label);
  }
  redraw();
}
function respace(count){
  shelves=evenConsoleShelves(inputs().height,count);
  refreshShelves();
}
add.addEventListener('click',()=>respace(shelves.length+1));
remove.addEventListener('click',()=>respace(shelves.length-1));
spaceEvenly.addEventListener('click',()=>respace(shelves.length));
form.elements.finish.forEach(input=>input.addEventListener('change',redraw));
form.addEventListener('submit',event=>event.preventDefault());
for(const key of Object.keys(dimensions)){
 form.elements[key].addEventListener('change',()=>key==='height'&&form.elements[key].validity.valid ? respace(shelves.length):redraw());
}
cartButton.addEventListener('click',()=>{
  if(current&&quantity?.reportValidity())window.TXTURCart.add({
    title:current.model.title,amount:current.model.amount,details:current.model.details,
    quantity:quantity.valueAsNumber,consoleBuild:current.spec,
    customDrawing:window.TXTURDrawingSnapshot?.(diagram.querySelector('svg')),
  },itemNote);
});
refreshShelves();
