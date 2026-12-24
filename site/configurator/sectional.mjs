import {assembleLinear,runLimit,straightSplits} from './linear-sofa.mjs';
import {assemble,fitSectional} from './sectional-engine.mjs';
import {assembleBlock,blockRunKey,blockRunUnits,editBlockRun,fitBlockSectional} from './sectional-block.mjs';
import {sectionalQuote} from './sectional-order.mjs';
import {sectionalRequirement} from './material-inventory.mjs';

const app = document.querySelector('[data-sectionals]');
const form = app.querySelector('[data-builder]');
const preview = app.querySelector('[data-plan]');
const status = app.querySelector('[data-result-status]');
const price = app.querySelector('[data-price]');
const size = app.querySelector('[data-size]');
const runSummary = app.querySelector('[data-run-summary]');
const controls = app.querySelector('[data-runs]');
const chaiseOptions = app.querySelector('[data-chaise-options]');
const runWidths = app.querySelector('[data-run-widths]');
const fitFields=app.querySelector('[data-fit-fields]');
const runFields=['width','right','left'];
const field = name => form.elements.namedItem(name);
const money = new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',minimumFractionDigits:0,maximumFractionDigits:2});
const defaultRun = () => ({bay:25,seats:[2],chaise:0});
let runs = [defaultRun(),defaultRun(),defaultRun()];
const blockBays=[32,32,32];
let blockAssembly;
const mixedBySystem={sofa:false,block:false};
const systemFields=['shape','mirror','width','right','left','fitDirection'];
const layoutsBySystem=new Map();
let activeSystem=field('system').value;
const materials=app.querySelector('[data-materials]');
const next=app.querySelector('[data-show-materials]');
let current;
let cartLine;
const addSectional=app.querySelector('[data-add-sectional]');
const staffItemNote = window.TXTURCart?.staffNote(addSectional);
const cartQuantity = window.TXTURCart?.quantity(addSectional);
addSectional.addEventListener('click', () => {
  if (cartLine && cartQuantity?.reportValidity()) {
    window.TXTURCart.add({...cartLine,quantity:cartQuantity.valueAsNumber,customDrawing:window.TXTURDrawingSnapshot?.(preview.querySelector('svg'))},staffItemNote);
  }
});
let catalog, pricingMatrix;
const straightState={sofa:{count:3,chaise:'',extension:28},block:{count:2,bay:40,chaise:'',extension:28}};
const straightControls=app.querySelector('[data-straight-controls]');
const straightEnabled=Boolean(straightControls);
if(straightEnabled && new URLSearchParams(location.search).get('layout')==='straight') {
  field('shape').value='straight';
  field('bay').value='29';
  field('width').value='95';
}


function options() {
  const shape = field('shape').value;
  const block=field('system').value==='block';
  const depth = block?40:Number(field('depth').value);
  const mixWidths = field('mix').checked;
  if(shape==='straight') {
    const state=straightState[block?'block':'sofa'];
    return {shape,block,depth,family:field('family').value,mixWidths:false,mirrored:false,
      linear:{...state,bay:block ? state.chaise ? 32 : state.bay : Number(field('bay').value)}};
  }
  return {shape,depth,block,enforceRunLimit:straightEnabled,family:field('family').value,mixWidths,mirrored:mirror(),corner:block?'tight':field('corner').value,
    runs:runs.slice(0,shape==='L'?2:3).map((run,i)=>({...run,
      bay:block?blockBays[i]:mixWidths?run.bay:Number(field('bay').value),
      chaise:block||shape==='U'&&i===0?0:run.chaise}))};
}

const mirror = () => field('shape').value==='L'&&field('mirror').value==='yes';
function runLabels(shape,flipped) {
  if(shape==='straight') return ['Finished width'];
  return shape==='U' ? ['Center run','Right run','Left run'] : ['Back run',flipped?'Left run':'Right run'];
}
function visualRunOrder(shape,flipped) {
  if(shape==='straight') return [0];
  return shape==='U' ? [2,0,1] : flipped?[1,0]:[0,1];
}
function element(tag,text,attributes={}) {
  const node=document.createElement(tag);
  if (text) node.textContent=text;
  for (const [name,value] of Object.entries(attributes)) node.setAttribute(name,value);
  return node;
}
function select(label,choices,value,onChange) {
  const field=element('label',label);
  const input=element('select');
  for (const [val,text] of choices) input.add(new Option(text,val));
  input.value=value;
  input.addEventListener('change',()=>onChange(Number(input.value)));
  field.append(input);
  return field;
}
function button(text,action) {
  const node=element('button',text,{type:'button',class:'sectional-quiet'});
  node.addEventListener('click',action);
  return node;
}
const feetAndInches = n => `${Math.floor(n/12)}′ ${n%12}″`;
const measures=Object.fromEntries(runFields.map(name=>{
  const input=field(name);
  const group=input.closest('[data-measurement]');
  const conversion=element('span',null,{class:'sectional-conversion',id:`fit-${name}-conversion`});
  group.append(conversion);
  input.setAttribute('aria-describedby',conversion.id);
  const update=()=>{
    const inches=input.valueAsNumber;
    conversion.textContent=Number.isInteger(inches)&&inches>=36&&inches<=360
      ? `(${feetAndInches(inches)})` : '';
  };
  input.addEventListener('input',update);
  return [name,{input,group,update}];
}));
function refreshMeasurementInputs(labels,order) {
  for(const [i,name] of runFields.entries()) {
    const {input,group,update}=measures[name];
    const visible=order.includes(i);
    group.hidden=!visible;
    input.disabled=!visible;
    group.querySelector('label span').textContent=`${labels[i]||'Left run'} (in)`;
    update();
  }
  for (const i of order) fitFields.append(measures[runFields[i]].group);
}

function refreshControls(focus) {
  const opt=options();
  for(const node of app.querySelectorAll('[data-sofa-only]')) node.hidden=opt.block;
  app.querySelector('[data-block-only]').hidden=!opt.block;
  const u=opt.shape==='U';
  const labels=runLabels(opt.shape,opt.mirrored);
  const order=visualRunOrder(opt.shape,opt.mirrored);
  const straight=opt.shape==='straight';
  app.querySelector('[data-orientation]').hidden=u||straight;
  if(straightEnabled) {
    for(const node of app.querySelectorAll('[data-sectionals-only]')) {
      node.hidden=straight || (opt.block&&node.hasAttribute('data-sofa-only')) || (u&&node.hasAttribute('data-orientation'));
    }
    straightControls.hidden=!straight;
    app.querySelector('h1').textContent=straight?'Straight Sofa Configurator':'Sectional Configurator';
    app.querySelector('[data-block-only]').textContent=straight ? 'Block uses its eight-inch arms and a 40″ body depth.'
      : 'Block uses its standard arm, 40″ body depth, and 40″ tight corners.';
  }
  field('mix').closest('label').hidden=straight;
  fitFields.classList.toggle('sectional-three-fields',u);
  refreshMeasurementInputs(labels,order);
  controls.replaceChildren();
  chaiseOptions.replaceChildren();
  runWidths.replaceChildren();
  runWidths.hidden=!opt.mixWidths;
  if(straight) { refreshStraightControls(opt); return; }
  for (const i of order) {
    const run=opt.runs[i];
    if (opt.mixWidths) {
      const choices=(opt.block?[32,40]:[25,29]).map(width=>[width,`${width}″`]);
      runWidths.append(select(`${labels[i]} seat width`,choices,run.bay,bay=>{
        if(opt.block) { blockBays[i]=bay; blockAssembly=undefined; } else runs[i].bay=bay;
        refreshControls(); render();
        runWidths.querySelectorAll('select')[order.indexOf(i)]?.focus();
      }));
    }
    if (!opt.block&&(!u||i>0)) {
      const group=element('fieldset');
      group.append(element('legend',`${labels[i]} chaise`));
      const pills=element('div',null,{class:'sectional-pills sectional-pills-three'});
      const choices=[[0,'None'],[24,'24″'],[28,'28″']];
      for(const [value,label] of choices) {
        const choice=element('label');
        const radio=element('input',null,{type:'radio',name:`chaise-${i}`,value});
        radio.checked=run.chaise===value;
        if (value) radio.setAttribute('aria-label',`${value}-inch extension`);
        radio.addEventListener('change',()=>{
          runs[i].chaise=value;
          render();
        });
        choice.append(radio,element('span',label));
        pills.append(choice);
      }
      group.append(pills);
      chaiseOptions.append(group);
    }
    const section=element('section',null,{class:'sectional-run'});
    section.append(element('h3',labels[i]));
    if(opt.block) {
      if(blockAssembly?.shape!==opt.shape) continue;
      const key=blockRunKey(opt.shape,i);
      const units=blockRunUnits(blockAssembly,key);
      function change(index,action) {
        try {
          const updated=editBlockRun(catalog,opt,blockAssembly,key,index,action);
          blockAssembly=updated.assembly;
          refreshControls();
          controls.querySelectorAll('.sectional-run')[order.indexOf(i)]?.querySelector('button')?.focus();
          show(updated.result,opt,'Block modules updated. Run dimensions are the same.');
        } catch(error) { status.textContent=error.message; }
      }
      for(const [index,unit] of units.entries()) {
        const row=element('div',null,{class:'sectional-unit'});
        const label=element('span',unit.bay+'″ '+(unit.seats===2?'fused two-seater':'single seat'));
        const following=units[index+1];
        if(unit.seats===2&&units.length<6) row.append(label,button('Split into two seats',()=>change(index,'split')));
        else if(unit.seats===1&&following?.seats===1) row.append(label,button('Fuse with next seat',()=>change(index,'fuse')));
        else row.append(label);
        section.append(row);
      }
      controls.append(section);
      continue;
    }
    for (const [index,count] of run.seats.entries()) {
      const unit=element('div',null,{class:'sectional-unit'});
      const drop=select(`Seating unit ${index+1}`,[1,2,3].map(n=>[n,`${run.bay*n}″ · ${n===1?'Single seat':n+' fused seats'}`]),count,value=>{
        editSofaRun(i, seats=>{seats[index]=value;});
      });
      const remove=button('Remove',()=>{
        editSofaRun(i,seats=>seats.splice(index,1),index);
      });
      remove.setAttribute('aria-label',`Remove ${labels[i].toLowerCase()} seating unit ${index+1}`);
      unit.append(drop,remove);
      section.append(unit);
      if (focus?.[0]===i&&focus[1]===index) queueMicrotask(()=>drop.querySelector('select').focus());
    }
    const add=button('Add seating to this run',()=>{
      editSofaRun(i,seats=>seats.push(1),runs[i].seats.length);
    });
    add.disabled=run.seats.length>=12;
    section.append(add);
    controls.append(section);
    if(focus?.[0]===i&&focus[1]===run.seats.length) queueMicrotask(()=>add.focus());
  }
}

function editSofaRun(index, change, focus) {
  const previous=runs[index].seats;
  const seats=[...previous];
  change(seats);
  runs[index].seats=seats;
  try {
    const opt=options();
    const result=assemble(catalog,opt);
    refreshControls(focus===undefined?undefined:[index,Math.min(focus,seats.length)]);
    show(result,opt);
  } catch(error) {
    runs[index].seats=previous;
    refreshControls();
    status.textContent=error.message;
  }
}

function refreshStraightControls(opt) {
  const state=straightState[opt.block?'block':'sofa'];
  function change(values) {
    const previous={...state};
    if (!Object.hasOwn(values,'split')) delete state.split;
    Object.assign(state,values);
    try {
      assembleLinear(catalog,options());
      refreshControls();
      render();
    } catch (error) {
      delete state.split;
      Object.assign(state,previous);
      refreshControls();
      status.textContent=error.message;
    }
  }
  const title=element('h3','Straight run');
  const controls=[];
  if(opt.block) controls.push(select('Block seat width',[[32,'32″'],[40,'40″']],opt.linear.bay,
    bay=>change({bay,chaise:bay===40?'':state.chaise})));
  const chaiseControls=element('div',null,{class:'sectional-chaise-options sectional-fields'});
  function chaisePills(title,name,choices,selected,update) {
    const group=element('fieldset');
    group.append(element('legend',title));
    const pills=element('div',null,{class:'sectional-pills'});
    for(const [value,label] of choices) {
      const option=element('label');
      const radio=element('input',null,{type:'radio',name,value});
      radio.checked=value===selected;
      radio.addEventListener('change',()=>{
        update(value);
        straightControls.querySelector(`input[name="${name}"][value="${value}"]`)?.focus();
      });
      option.append(radio,element('span',label));
      pills.append(option);
    }
    group.append(pills);
    chaiseControls.append(group);
  }
  chaisePills('Chaise','straight-chaise',[['','None'],['L','Left'],['R','Right']],state.chaise,
    chaise=>change({chaise}));
  if(state.chaise&&!opt.block) chaisePills('Chaise extension','straight-extension',
    [['24','24″'],['28','28″']],String(state.extension),extension=>change({extension:Number(extension)}));
  controls.push(chaiseControls);
  const actions=element('div');
  const less=button('Remove seat',()=>change({count:state.count-1}));
  less.disabled=state.count<=2;
  const more=button('Add seating to this run',()=>change({count:state.count+1}));
  const limit=catalog ? runLimit(catalog,opt) : opt.block?256:opt.family==='Roll'?246:240;
  let atLimit=state.count>=(opt.block?7:8);
  if(!atLimit&&catalog) {
    try { assembleLinear(catalog,{...opt,linear:{...opt.linear,split:undefined,count:state.count+1}}); }
    catch { atLimit=true; }
  }
  more.disabled=atLimit;
  actions.append(more,' ',less);
  const hint=element('p',atLimit?'Limit reached. Request a custom quote for a larger build.'
    : `Maximum finished width ${limit}″.`,{class:'sectional-note'});
  const previous=straightControls.querySelector('details');
  const fineTune=element('details',null,{class:'sectional-fine-tune'});
  fineTune.open=previous?.open || false;
  fineTune.append(element('summary','Fine-tune your layout'));
  const body=element('div',null,{class:'sectional-fine-tune-body'});
  const units=element('section',null,{class:'sectional-run','data-straight-units':''});
  body.append(units,actions,hint);
  const splits=straightSplits(opt);
  if(splits.length>1) {
    const alternates=element('details',null,{'data-straight-alternates':''});
    alternates.open=previous?.querySelector('[data-straight-alternates]')?.open || false;
    alternates.append(element('summary','Alternate module splits'));
    for(const [index,split] of splits.entries()) {
      const value=index===0?undefined:split.join('+');
      const choice=button(split.join(' + ')+(index===0?' · Recommended':''),()=>change({split:value}));
      choice.setAttribute('aria-pressed',String(state.split===value));
      choice.disabled=state.split===value;
      const row=element('div',null,{class:'sectional-unit'});
      row.append(choice);
      alternates.append(row);
    }
    body.append(alternates);
  }
  fineTune.append(body);
  straightControls.replaceChildren(title,...controls,fineTune);
}

function draw(result,opt) {
  const parts=result.shapes.map(p=>{
    if (p.type==='corner'&&p.style==='arc') {
      const c=p.w, inner=c-opt.depth;
      const transform=p.side==='left'?`translate(${p.x+c} 0) scale(-1 1)`:`translate(${p.x} 0)`;
      const back = c - opt.depth*.24;
      const point = (radius,angle) =>
        `${(radius*Math.sin(angle)).toFixed(3)} ${(c-radius*Math.cos(angle)).toFixed(3)}`;
      const seam = (angle,radius) => `M${point(c,angle)} L${point(radius,angle)}`;
      return `<g transform="${transform}">
        <path class="unit corner" d="M0 0 A${c} ${c} 0 0 1 ${c} ${c} H${inner} A${inner} ${inner} 0 0 0 0 ${opt.depth} Z"/>
        <path class="seam" d="M0 ${c-back} A${back} ${back} 0 0 1 ${back} ${c} ${seam(Math.PI/8,back)} ${seam(3*Math.PI/8,back)}"/>
        <path class="seam arc-center-seam" d="${seam(Math.PI/4,inner)}"/>
      </g>`;
    }
    const {x,y,w,h}=p;
    const boundary=`<rect class="unit ${p.type}" x="${x}" y="${y}" width="${w}" height="${h}" rx="${p.type==='arm'?1:2}"/>`;
    const seams=[];
    const armWidth=p.arm ? (p.armWidth??(p.axis==='back'?w:h)-p.bay*(p.count||1)) : 0;
    const straight=opt.shape==='straight';
    const nearArm=p.axis==='back'&&(opt.shape==='L'||straight&&['L','B'].includes(p.arm))?armWidth:0;
    const farArm=straight ? (['R','B'].includes(p.arm)?armWidth:0) : armWidth-nearArm;
    const armMarkup=straight ? [
      nearArm ? `<rect class="unit arm" x="${x}" y="${y}" width="${nearArm}" height="${h}" rx="1"/>`:'',
      farArm ? `<rect class="unit arm" x="${x+w-farArm}" y="${y}" width="${farArm}" height="${h}" rx="1"/>`:'',
    ].join('') : armWidth>0 ? (p.axis==='back'
      ? `<rect class="unit arm" x="${nearArm?x:x+w-armWidth}" y="${y}" width="${armWidth}" height="${h}" rx="1"/>`
      : `<rect class="unit arm" x="${x}" y="${y+h-armWidth}" width="${w}" height="${armWidth}" rx="1"/>`) : '';
    if (p.type==='seat') {
      const alongBack=p.axis==='back';
      if (alongBack) seams.push(`M${x+2} ${y+opt.depth*.24} H${x+w-2}`);
      else {
        const edge=p.axis==='right'?x+w-opt.depth*.24:x+opt.depth*.24;
        seams.push(`M${edge} ${y+2} V${y+h-2}`);
      }
    }
    if (p.count) {
      for(let i=1;i<p.count;i++) {
        const horizontal=p.axis==='back';
        const a=horizontal?x+nearArm+(w-nearArm-farArm)*i/p.count:x+2;
        const b=horizontal?y+2:y+(h-armWidth)*i/p.count;
        seams.push(`M${a} ${b} ${horizontal?'V'+(y+h-2):'H'+(x+w-2)}`);
      }
    }
    return boundary+armMarkup+(seams.length?`<path class="seam" d="${seams.join(' ')}"/>`:'');
  }).join('');
  const flipped=mirror();
  const {width,totalDepth,rightDepth,leftDepth}=result;
  const transform=flipped?`translate(${width} 0) scale(-1 1)`:'';
  const font=Math.max(width,totalDepth)*.046;
  const gap=font*.9;
  const outside=font*3.65;
  const secondLine=(label,x)=>label?`<tspan class="dimension-secondary" x="${x}" dy="${font*.86}">${label}</tspan>`:'';
  function horizontal(x1,x2,y,label,labelTop=false,secondary='') {
    const mid=(x1+x2)/2;
    const tick=font*.23;
    return `<path class="dimension-line" d="M${x1} ${y} H${x2} M${x1} ${y-tick} v${tick*2} M${x2} ${y-tick} v${tick*2}"/>
      <text class="dimension-text" x="${mid}" y="${y+(labelTop?(secondary?-font*1.5:-font*.53):font*1.1)}" text-anchor="middle">${label}${secondLine(secondary,mid)}</text>`;
  }
  function vertical(y1,y2,x,label,onLeft=false,secondary='') {
    const mid=(y1+y2)/2;
    const tick=font*.23;
    const offset=font*(secondary?1.55:.63);
    const tx=x+(onLeft?-offset:offset);
    return `<path class="dimension-line" d="M${x} ${y1} V${y2} M${x-tick} ${y1} h${tick*2} M${x-tick} ${y2} h${tick*2}"/>
      <text class="dimension-text" transform="translate(${tx} ${mid}) rotate(${onLeft?-90:90})" text-anchor="middle">${label}${secondLine(secondary,0)}</text>`;
  }
  const guides=[
    horizontal(0,width,-gap,`${width}″`,true,feetAndInches(width)),
    vertical(0,rightDepth,flipped?-gap:width+gap,`${rightDepth}″`,flipped,feetAndInches(rightDepth)),
  ];
  if (leftDepth) guides.push(vertical(0,leftDepth,-gap,`${leftDepth}″`,true,feetAndInches(leftDepth)));
  for (const p of result.shapes.filter(p=>p.type==='chaise')) {
    if (p.axis==='back') {
      const edge=flipped?width+gap:-gap;
      guides.push(vertical(0,p.h,edge,`${p.h}″ chaise`,!flipped));
    } else {
      const x=flipped?width-p.x-p.w:p.x;
      const side=p.axis==='left'||flipped?leftDepth||rightDepth:rightDepth;
      guides.push(horizontal(x,x+p.w,side+gap,`${p.w}″ chaise`));
    }
  }
  if (!result.shapes.some(p=>p.type==='chaise')) {
    if (leftDepth || rightDepth>opt.depth+gap*2) {
      const x=flipped?0:width-opt.depth;
      guides.push(horizontal(x,x+opt.depth,rightDepth+gap,`${opt.depth}″`));
    }
  }
  preview.innerHTML=`<svg viewBox="${-outside} ${-outside} ${width+2*outside} ${totalDepth+2*outside}" role="img" aria-label="${opt.shape==='straight'?'Proportional straight sofa plan with width and depth':'Proportional sectional plan with back lengths and depth'}" style="--dimension-font:${font}px"><g transform="${transform}">${parts}</g><g>${guides.join('')}</g></svg>`;
}
function updateMaterialPrice() {
  cartLine=undefined;
  addSectional.disabled=true;
  if (!current) return;
  const {result,opt}=current;
  const reviewing=materials.hidden;
  const cover=reviewing?'fabric':field('cover').value;
  const insert=reviewing?'foam':field('insert').value;
  const wood=reviewing?'German Beech':field('wood').value;
  const style=opt.block?'Block':field('family').value;
  app.querySelector('[data-estimate-note]').textContent=opt.block
    ? 'Block uses its listed component prices. Custom configuration and material totals are estimates.'
    : style+' uses the shared Sofa System component estimate. Confirm style-specific prices and dimensions before ordering.';
  app.querySelector('[data-price-label]').textContent=reviewing?'Estimated fabric price':'Estimated configured price';
  refreshFinishSpecs(opt,cover,insert,wood,reviewing);
  const materialNote=app.querySelector('[data-material-note]');
  try {
    const swatch=swatchChoices.get(cover);
    const pricedCover=swatch?.library || cover;
    const straight=opt.shape==='straight';
    {
      const sectional={
        system:opt.block?'block':'sofa', family:style, layout:opt,
        ...(opt.block && !straight && {assembly:blockAssembly}), cover:pricedCover, insert, wood,
        finish:wood==='Walnut'?'Clear Coat':field('finish').value,
        leg:opt.block?'Block Leg':field('leg').value, swatchFile:swatch?.file,
        ...(document.body.hasAttribute('data-staff-register') && {materialSourcing:swatch?.sourcing || {mode:'purchase'}}),
      };
      const {title,amount,details,catalogPriced}=sectionalQuote(catalog,sectional,pricingMatrix,window.TXTURPricing.quote);
      price.textContent=money.format(amount);
      app.querySelector('[data-price-label]').textContent=catalogPriced?'Catalog price':'Estimated module price';
      app.querySelector('[data-estimate-note]').textContent=catalogPriced?'This configuration matches the catalog build.'
        :'Price is based on the modules in this layout.';
      if (!reviewing && swatch && window.TXTURCart) {
        cartLine={title:sectional.system==='sofa'&&sectional.layout.depth===40?title+', Deep Seat':title,amount,details:[...details,...(sectional.system==='sofa'&&sectional.layout.depth===40?[['Seat depth','Deep']]:[]),['Swatch',swatch.name],...(sectional.materialSourcing ? [['Material source',sectional.materialSourcing.mode==='inventory'?sectional.materialSourcing.tu:'Purchase new']] : [])],thumbnails:[{label:swatch.name,src:swatch.src}],sectional,inventoryRequirement:{perUnit:sectionalRequirement(catalog,result,opt.block,pricedCover,{matrix:pricingMatrix,quote:window.TXTURPricing.quote,build:sectional})}};
        addSectional.disabled=false;
      }
    }
    materialNote.textContent=[
      !reviewing && !swatch ? 'Choose an upholstery swatch to add this sectional.' : '',
      cover==='leather'?'Leather uses recorded quantities where available and estimates elsewhere.':'',
      opt.block?'Spring Core uses the Block beta surcharge.':'High-Tech Foam and Spring Core share the same preview price.',
      opt.block?'Block leg shape is fixed.':'',
    ].filter(Boolean).join(' ');
  } catch(error) {
    price.textContent='—';
    materialNote.textContent=error.message;
  }
}
const swatchChoices=new Map();
const upholsteryButton=app.querySelector('[data-browse-upholstery]');
const varnishButton=app.querySelector('[data-browse-finish]');
const finishSpecs=app.querySelector('[data-finish-specs]');
const finishNames=['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout'];
const woodPhoto=(wood,finish)=>'/configurator/woods/'+encodeURIComponent(
  `${finish} ${wood==='German Beech'?'Beech':wood}.JPG`);
const swatchPhoto=(name,src)=>element('img','',{alt:name,src});
const upholsteryLibrary=()=>swatchChoices.get(field('cover').value)?.library || field('cover').value;

function refreshArmProfile(opt) {
  const family=field('family').value;
  const source='/configurator/arm-profiles/'+family.toLowerCase()+'.png';
  const styleArm=app.querySelector('[data-style-arm]');
  styleArm.src=source;
  styleArm.alt=family+' arm profile';
  app.querySelector('[data-arm-spec]').hidden=opt.block;
  finishSpecs.classList.toggle('sectional-specs-with-arm',!opt.block);
  app.querySelector('[data-finish-arm]').src=source;
  app.querySelector('[data-arm-caption]').textContent=family+' arm';
}
function refreshFinishSpecs(opt,cover,insert,wood,reviewing) {
  finishSpecs.hidden=reviewing;
  refreshArmProfile(opt);
  app.querySelector('[data-layout-title]').textContent=reviewing?'Your layout':
    `${opt.block?'Block':field('family').value} Sectional`;
  if(reviewing) return;
  const finish=wood==='Walnut'?'Clear Coat':field('finish').value;
  const leg=opt.block?'Block Leg':field('leg').value;
  const swatch=swatchChoices.get(cover);
  app.querySelector('[data-material-sofa]').hidden=opt.block;
  varnishButton.hidden=wood==='Walnut';
  varnishButton.textContent=`Browse Varnish Options · ${finish}`;
  upholsteryButton.textContent=document.body.hasAttribute('data-staff-register')
    ? (cover==='leather'?'Browse Leathers':'Browse Fabrics')
    : swatch?.name ??
    (cover==='leather'?'Browse Moore & Giles Leather':'Browse Crypton Performance Fabrics');
  const insertLabel=insert==='spring'?'Spring Core':'High-Tech Foam';
  const insertGlyph=element('span','',{class:insert==='spring'?'spring':'foam',hidden:''});
  const legGlyph=element('span','',{'data-shape':leg,hidden:''});
  app.querySelector('[data-insert-art]').replaceChildren(insertGlyph);
  app.querySelector('[data-leg-art]').replaceChildren(legGlyph,swatchPhoto(`${finish} ${wood}`,woodPhoto(wood,finish)));
  window.TXTURSpecIllustrations?.insert(insertGlyph);
  window.TXTURSpecIllustrations?.leg(legGlyph);
  app.querySelector('[data-insert-caption]').textContent=insertLabel;
  app.querySelector('[data-leg-caption]').textContent=`${leg} · ${wood} · ${finish}` + (wood==='White Oak' && finish!=='Clear Coat'?' · Rendered swatch':'');
  app.querySelector('[data-swatch-art]').replaceChildren(...(swatch?[swatchPhoto(swatch.name,swatch.src)]:[]));
  app.querySelector('[data-swatch-caption]').textContent=swatch?.name ?? 'Choose an upholstery swatch';
}

window.TXTURSwatchPicker(upholsteryButton,upholsteryLibrary,(library,swatch,name,image,sourcing)=>{
  swatchChoices.set(library==='burch'?'fabric':library==='carroll'?'leather':library,{name,src:image.src,file:swatch.file,library,sourcing});
  updateMaterialPrice();
},{burch:document.body.hasAttribute('data-staff-register'),carroll:document.body.hasAttribute('data-staff-register'),inventoryContext:library=>({
  perUnit:sectionalRequirement(catalog,current?.result,current?.opt?.block,library,
    current&&{matrix:pricingMatrix,quote:window.TXTURPricing.quote,
      build:{system:current.opt.block?'block':'sofa',family:current.opt.family,layout:current.opt,
        wood:field('wood').value,insert:field('insert').value,finish:field('finish').value,leg:field('leg').value}}),quantity:cartQuantity?.valueAsNumber??1,
  pricing:pricingMatrix,quote:window.TXTURPricing.quote
})});

const varnishDialog=element('dialog','',{class:'txtur-swatches','aria-label':'Varnish Options'});
varnishDialog.innerHTML='<header><h2>Varnish Options</h2><button type="button">Close</button></header><div class="txtur-swatch-grid"></div>';
varnishDialog.querySelector('header button').addEventListener('click',()=>varnishDialog.close());
for(const finish of finishNames) {
  const option=element('button','',{type:'button'});
  option.dataset.finish=finish;
  option.append(swatchPhoto('',''),finish);
  option.addEventListener('click',()=>{
    field('finish').value=finish;
    updateMaterialPrice();
    varnishDialog.close();
  });
  varnishDialog.querySelector('.txtur-swatch-grid').append(option);
}
document.body.append(varnishDialog);
varnishButton.addEventListener('click',()=>{
  const wood=field('wood').value;
  varnishDialog.querySelector('h2').textContent=wood+' Varnish Options';
  for(const option of varnishDialog.querySelectorAll('[data-finish]')) {
    option.querySelector('img').src=woodPhoto(wood,option.dataset.finish);
    option.setAttribute('aria-pressed',String(option.dataset.finish===field('finish').value));
  }
  varnishDialog.showModal();
});

const layoutControls=app.querySelector('[data-layout-controls]');
next.disabled=true;
next.addEventListener('click',()=>{
  materials.hidden=false;
  layoutControls.hidden=true;
  updateMaterialPrice();
  materials.querySelector('h2').focus({preventScroll:true});
  app.querySelector('.sectional-grid').scrollIntoView({block:'start'});
});
app.querySelector('[data-edit-layout]').addEventListener('click',()=>{
  materials.hidden=true;
  layoutControls.hidden=false;
  updateMaterialPrice();
  form.querySelector('[name="system"]:checked').focus();
});
for(const control of form.querySelectorAll('[name="cover"],[name="insert"],[name="wood"],[name="leg"]')) {
  control.addEventListener('change',()=>{
    if(control.name==='wood') field('finish').value='Clear Coat';
    updateMaterialPrice();
  });
}

function show(result,opt,message='') {
  current={result,opt};
  const straightUnits=straightControls?.querySelector('[data-straight-units]');
  if(opt.shape==='straight'&&straightUnits) {
    straightUnits.replaceChildren(element('h3',`${opt.linear.count} seats`),...result.shapes.map((module,index)=>{
      const row=element('div',null,{class:'sectional-unit'});
      const name=module.type==='chaise'?'Chaise':module.count===1?'Single seat':`${module.count} fused seats`;
      row.append(element('span',`Unit ${index+1} · ${name}`),element('span',`${module.w}″`));
      return row;
    }));
  }
  next.disabled=false;
  status.removeAttribute('aria-invalid');
  status.textContent=message;
  updateMaterialPrice();
  const widths = [result.width,result.rightDepth,...(result.leftDepth?[result.leftDepth]:[])];
  size.textContent=`${widths.map(width=>width+'″').join(' × ')} · ${opt.depth}″ body depth`;
  draw(result,opt);
  const labels=runLabels(opt.shape,opt.mirrored);
  const lengths=[result.width,result.rightDepth,result.leftDepth];
  runSummary.replaceChildren(...visualRunOrder(opt.shape,opt.mirrored).map(i=>{
    const line=element('span',`${labels[i]} ${lengths[i]}″`);
    line.append(element('small',` (${feetAndInches(lengths[i])})`));
    return line;
  }));
}
function showError(error) {
  current=null;
  cartLine=undefined;
  addSectional.disabled=true;
  next.disabled=true;
  status.setAttribute('aria-invalid','true');
  status.textContent=error.message;
  price.textContent='—';
  size.textContent='';
  preview.replaceChildren();
  runSummary.replaceChildren();
}
const startingLayout='Starting layout with two seats on each side of a tight corner.';
function render(starting=false) {
  if (!catalog) return;
  if (field('shape').value==='straight') {
    const opt=options();
    const state=straightState[opt.block?'block':'sofa'];
    try {
      let result;
      while(!result) {
        try { result=assembleLinear(catalog,options()); }
        catch(error) { if(state.count<=2||!/exceeds/.test(error.message))throw error;delete state.split;state.count--; }
      }
      refreshControls();
      show(result,options());
    } catch(error) { showError(error); }
    return;
  }
  if (field('system').value==='block') {
    const opt=options();
    if (!blockAssembly||blockAssembly.shape!==opt.shape) { findFit(starting); return; }
    try { show(assembleBlock(catalog,opt,blockAssembly),opt); } catch(error) { showError(error); }
    return;
  }
  try { const opt=options(); show(assemble(catalog,opt),opt,starting?startingLayout:''); } catch (error) { showError(error); }
}
function findFit(starting=false) {
  if (!catalog) return;
  try {
    const limits=Object.fromEntries(['width','right','left'].map(key=>[key,field(key).valueAsNumber]));
    const direction=field('fitDirection').value;
    const opt=options();
    const cap=runLimit(catalog,opt);
    if(straightEnabled && visualRunOrder(opt.shape,opt.mirrored).some(i=>limits[runFields[i]]>cap)) {
      const message=`A finished run is limited to ${cap}″. Request a custom quote for a larger build.`;
      if(current) { status.textContent=message; return; }
      throw Error(message);
    }
    if(opt.shape==='straight') {
      const choices=[];
      for(let count=2;count<=(opt.block?7:8);count++) {
        const candidate={...opt,linear:{...opt.linear,split:count===opt.linear.count?opt.linear.split:undefined,count}};
        try {
          const result=assembleLinear(catalog,candidate);
          if(direction==='over'?result.width>=limits.width:result.width<=limits.width) choices.push({candidate,result,count});
        } catch(error) { if(!/exceeds/.test(error.message)) throw error; }
      }
      choices.sort((a,b)=>Math.abs(a.result.width-limits.width)-Math.abs(b.result.width-limits.width));
      const fit=choices[0];
      if(!fit) throw Error('No straight sofa fits that target with the selected modules.');
      const state=straightState[opt.block?'block':'sofa'];
      if(state.count!==fit.count) delete state.split;
      state.count=fit.count;
      refreshControls();
      show(fit.result,fit.candidate,fit.result.width===limits.width?'Exact fit.':'Closest available straight sofa.');
      return;
    }
    const fit=opt.block?fitBlockSectional(catalog,opt,limits,direction):fitSectional(catalog,opt,limits,direction);
    if(opt.block) blockAssembly=fit.assembly;
    if(!opt.block) for(const [i,run] of fit.options.runs.entries()) runs[i].seats=run.seats;
    refreshControls();
    const message=fit.error===0?'Exact fit.':direction==='over'
      ? 'Closest fit at or above your measurements.' : 'Closest fit within your measurements.';
    show(fit.result,fit.options||opt,starting?startingLayout:`${message} Use Fine-tune your layout to edit individual units.`);
  } catch(error) { showError(error); }
}
form.addEventListener('submit',event=>{event.preventDefault();findFit();});
function refreshFitHint() {
  app.querySelector('[data-fit-hint]').textContent=field('fitDirection').value==='over'
    ? 'Meet or exceed every measurement.' : 'Stay within every measurement.';
}
for (const control of form.querySelectorAll('[name="fitDirection"]')) {
  control.addEventListener('change',refreshFitHint);
}
function changeSystem(system) {
  layoutsBySystem.set(activeSystem,Object.fromEntries(systemFields.map(key=>[key,field(key).value])));
  activeSystem=system;
  const saved=layoutsBySystem.get(system);
  const inches=system==='block'?'128':'90';
  const layout=saved||{shape:field('shape').value==='straight'?'straight':'L',mirror:'no',width:inches,right:inches,left:inches,fitDirection:'under'};
  for (const key of systemFields) field(key).value=layout[key];
  field('mix').checked=mixedBySystem[system];
  refreshFitHint();
  return !saved;
}
for(const name of ['system','family','shape','depth','corner','bay','mirror','mix']) {
  form.querySelectorAll(`[name="${name}"]`).forEach(input=>input.addEventListener('change',()=>{
    const system=field('system').value;
    const starting=name==='system'&&changeSystem(system);
    if(name==='mix') {
      if(system==='block') blockAssembly=undefined;
      mixedBySystem[system]=field('mix').checked;
      if(system==='sofa'&&field('mix').checked) runs=runs.map(run=>({...run,bay:Number(field('bay').value)}));
    }
    refreshControls();render(starting);
  }));
}
refreshControls();
try {
  const response=await fetch('/configurator/sectional-components.json');
  if(!response.ok) throw Error('Component prices could not load. Refresh the preview and try again.');
  catalog=await response.json();
  if(straightEnabled) {
    const pricing=await fetch('/configurator/matrix.json');
    if(!pricing.ok) throw Error('Catalog prices could not load.');
    pricingMatrix=await pricing.json();
  }
  render(true);
} catch(error) { showError(error); }
