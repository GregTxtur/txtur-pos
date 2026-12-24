import {configuredProductTitle} from './product-title.mjs';
import {photoImage,photoPicker} from './product-photo.mjs';
const SVG='http://www.w3.org/2000/svg';
const svgTags=new Set(['g','line','rect','circle','ellipse','polygon','path','text','title']);
const svgAttributes=new Set(['class','transform','x','y','x1','y1','x2','y2','cx','cy','r','rx','ry','width','height','d','points','fill','stroke','stroke-width','font-size','pointer-events']);
const omitted='.cursor,.cursor-guide,.cursor-preview,.handle,.segment-target,.gap-guide';
const money=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const frameRatio=1.5;
const node=(tag,text)=>{ const el=document.createElement(tag); if(text!=null)el.textContent=text;return el; };
const svg=(tag,attrs={})=>{const el=document.createElementNS(SVG,tag);for(const [key,val] of Object.entries(attrs))el.setAttribute(key,val);return el;};
const button=(text,action)=>{const el=node('button',text);el.type='button';el.onclick=action;return el;};
function field(label,control){
  const el=node('label',label);el.append(control);return el;
}
export function fitFrame({x,y,width,height},ratio){
  const w=Math.max(width,height*ratio),h=w/ratio;
  return [x+(width-w)/2,y+(height-h)/2,w,h];
}
export function lineCents(line){
  const final=line.final===''||line.final==null?null:Number(line.final);
  const unit=line.unit===''||line.unit==null?null:Number(line.unit);
  if(final!==null&&Number.isFinite(final)&&final>=0)return Math.round(final*100);
  return unit!==null&&Number.isFinite(unit)&&unit>=0&&Number.isInteger(line.quantity)&&line.quantity>0
    ?Math.round(unit*100)*line.quantity:null;
}
export function subtotal(lines){
  const cents=lines.map(lineCents).filter(cost=>cost!==null);
  return cents.length?cents.reduce((total,cost)=>total+cost,0):null;
}
const hasPrice=value=>Number.isFinite(value)&&value>=0;
export function itemAmount(line,mode){
  if(mode==='catalog'&&hasPrice(line.startingPrice))return `Starting at ${money.format(line.startingPrice)}`;
  const cents=mode==='manual'?lineCents(line):mode==='pos'&&hasPrice(line.posCents)?line.posCents:null;
  return cents===null?'':money.format(cents/100);
}
function captureElement(element){
  if(!svgTags.has(element.localName)||element.matches(omitted))return null;
  const attributes=Object.fromEntries([...element.attributes]
    .filter(({name,value})=>svgAttributes.has(name)&&!/(url\s*\(|javascript:)/i.test(value))
    .map(({name,value})=>[name,name==='class'?value.replace(/\bactive(?:-segment)?\b/g,'').trim():value]));
  return {tag:element.localName,attributes,text:['text','title'].includes(element.localName)?element.textContent:undefined,
    children:[...element.children].map(captureElement).filter(Boolean)};
}
function restoreElement(description){
  if(!svgTags.has(description?.tag))return null;
  const el=svg(description.tag);
  for(const [key,value] of Object.entries(description.attributes||{})){
    if(svgAttributes.has(key)&&!/(url\s*\(|javascript:)/i.test(String(value)))el.setAttribute(key,value);
  }
  if(description.text)el.textContent=description.text;
  el.append(...(description.children||[]).map(restoreElement).filter(Boolean));
  return el;
}
function renderView(view,className='report-view'){
  const picture=svg('svg',{viewBox:view.frame.join(' '),class:className,'aria-label':view.title||'Plan view'});
  picture.style.aspectRatio=String(view.frame[2]/view.frame[3]);
  picture.append(...view.scene.map(restoreElement).filter(Boolean));
  const scale=view.frame[2]/600;
  for(const label of picture.querySelectorAll('.wall-dimension,.plan-label')){
    label.setAttribute('font-size',String(11*scale));
    label.style.fontSize=`${11*scale}px`;
    label.setAttribute('stroke-width',String(3*scale));
  }
  return picture;
}
function intersectsFrame(piece,[x,y,w,h]){
  const radians=piece.rotation*Math.PI/180;
  const rx=(Math.abs(Math.cos(radians))*piece.width+Math.abs(Math.sin(radians))*piece.depth)/2;
  const ry=(Math.abs(Math.sin(radians))*piece.width+Math.abs(Math.cos(radians))*piece.depth)/2;
  return piece.x+rx>=x&&piece.x-rx<=x+w&&piece.y+ry>=y&&piece.y-ry<=y+h;
}

export function openReport({report,plan,drawing,pieces,details,fit,save,catalogPrice,chairsFor,chairName,chairPrice,productPhotos,chairPhotos,layouts,activeLayout,selectLayout,layoutBasis,checkpoint,staffName}){
  const dialog=document.getElementById('report-dialog');
  dialog.replaceChildren();
  const header=node('header'), title=node('h2','Format PDF');
  header.append(title,button('Close',()=>dialog.close()));
  const workspace=node('div');workspace.className='report-workspace';
  const cameraTools=node('section'), gallery=node('section'), itemEditor=node('section');
  cameraTools.className='report-camera';gallery.className='report-gallery';itemEditor.className='report-item-editor';
  const framePanel=node('div');framePanel.className='report-frame-panel';
  const captures=node('aside');captures.className='report-captures';
  captures.setAttribute('aria-label','Captured plans');
  const captureList=node('div');captureList.className='report-capture-list';
  const captureCount=node('h3','Captured plans');captureCount.setAttribute('aria-live','polite');
  captures.append(captureCount,captureList);
  framePanel.append(cameraTools,captures);
  const preview=node('section');preview.className='report-pdf-preview';
  const modes={none:'Hide Prices',catalog:'Catalog Starting Prices',manual:'Manual Prices',pos:'Configured POS Prices'};
  const hasManualPrices=()=>Object.values(report.lines).some(line=>hasPrice(line.unit)||hasPrice(line.final)) ||
    report.extras.some(line=>hasPrice(line.unit)||hasPrice(line.final));
  const priceMode=()=>Object.hasOwn(modes,report.pricingMode)?report.pricingMode:hasManualPrices()?'manual':'catalog';
  const navigation=node('nav');navigation.className='actions report-navigation';
  navigation.setAttribute('aria-label','PDF tools');
  const sections=[framePanel,gallery,itemEditor,preview];
  const tabs=['Frame','Saved Views','Itemization','PDF Preview'].map((label,index)=>
    button(label,()=>showSection(index)));
  function showSection(index){
    sections.forEach((section,i)=>{section.hidden=i!==index;});
    tabs.forEach((tab,i)=>tab.setAttribute('aria-pressed',String(i===index)));
    capture.hidden=index!==0;
    if(index===0)camera.focus();
    if(index===3){
      buildPages(previewPages);
      pageIndex=0;
      showPage();
    }
  }
  navigation.append(...tabs);
  workspace.append(...sections);
  dialog.append(header,navigation,workspace);
  const full=()=>{fit();const {x,y,width,height}=plan.viewBox.baseVal;return {x,y,width,height};};
  let frame=fitFrame(full(),frameRatio), dragging;
  const scene=()=>[...drawing.children].map(captureElement).filter(Boolean);
  const camera=svg('svg',{class:'camera-preview',tabindex:0,'aria-label':'Snapshot frame. Drag or use arrows to move, plus or minus to zoom, and Enter to capture.'});
  function redrawCamera(){
    const [x,y,w,h]=frame,pad=w*.11;
    camera.setAttribute('viewBox',[x-pad,y-pad,w+2*pad,h+2*pad].join(' '));
    camera.style.aspectRatio=String((w+2*pad)/(h+2*pad));
    camera.replaceChildren(...scene().map(restoreElement).filter(Boolean));
    const mask=`M${x-pad} ${y-pad} h${w+2*pad} v${h+2*pad} h${-w-2*pad} Z M${x} ${y} h${w} v${h} h${-w} Z`;
    camera.append(svg('path',{d:mask,class:'camera-mask','fill-rule':'evenodd'}),
      svg('rect',{x,y,width:w,height:h,class:'camera-frame'}));
  }
  function zoom(factor){
    const [x,y,w,h]=frame;
    if(w*factor<12||w*factor>10000)return;
    frame=[x+w*(1-factor)/2,y+h*(1-factor)/2,w*factor,h*factor];redrawCamera();
  }
  camera.onpointerdown=event=>{
    const matrix=camera.getScreenCTM();
    if(!matrix)return;
    const inverse=matrix.inverse();
    dragging={pointer:event.pointerId,x:event.clientX,y:event.clientY,frame:[...frame],inverse};
    camera.focus({preventScroll:true});
    camera.setPointerCapture(event.pointerId);
  };
  camera.onpointermove=event=>{
    if(!dragging||event.pointerId!==dragging.pointer)return;
    const dx=event.clientX-dragging.x,dy=event.clientY-dragging.y;
    const {a,b,c,d}=dragging.inverse;
    frame=[dragging.frame[0]-a*dx-c*dy,dragging.frame[1]-b*dx-d*dy,...dragging.frame.slice(2)];
    redrawCamera();
  };
  camera.onpointerup=camera.onpointercancel=()=>{dragging=null;};
  camera.addEventListener('wheel',event=>{event.preventDefault();zoom(event.deltaY<0?.9:1.1);},{passive:false});
  camera.onkeydown=event=>{
    if(event.key==='Enter'){
      event.preventDefault();
      if(!event.repeat)saveView();
      return;
    }
    const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[event.key];
    if(move){event.preventDefault();frame=[frame[0]+move[0]*frame[2]*.05,frame[1]+move[1]*frame[2]*.05,...frame.slice(2)];redrawCamera();}
    if(event.key==='+'||event.key==='='){event.preventDefault();zoom(.85);}
    if(event.key==='-'){event.preventDefault();zoom(1.18);}
  };
  const cameraActions=node('div');cameraActions.className='actions';
  const layoutPicker=node('select');layoutPicker.setAttribute('aria-label','Layout');
  const matched=node('fieldset');matched.hidden=true;
  const matchedStatus=node('p');matchedStatus.setAttribute('role','status');
  if(layouts){
    for(const tab of layouts())layoutPicker.append(new Option(tab.title,tab.id));
    layoutPicker.value=activeLayout().id;
    layoutPicker.onchange=()=>{report=selectLayout(layoutPicker.value);frame=fitFrame(full(),frameRatio);redrawCamera();renderGallery();renderItems();matched.hidden=true;};
    cameraActions.append(field('Layout',layoutPicker));
  }
  cameraActions.append(button('Fit Entire Plan',()=>{
    frame=fitFrame(full(),frameRatio);redrawCamera();camera.focus();
  }),button('Zoom In',()=>{zoom(.8);camera.focus();}),button('Zoom Out',()=>{zoom(1.25);camera.focus();}));
  const defaultTitle=index=>`Plan ${String(index+1).padStart(2,'0')}`;
  function framedView(){
    const items=pieces().filter(item=>intersectsFrame(item,frame)).map(item=>item.id);
    const layout=activeLayout?.();
    return {frame:[...frame],scene:scene(),title:layout?`${layout.title} · ${defaultTitle(report.views.length)}`:defaultTitle(report.views.length),memo:'',items,showItems:false,
      ...(layout&&{layoutId:layout.id,layoutTitle:layout.title,revision:layout.revision,lines:structuredClone(itemLines()),priceMode:priceMode()})};
  }
  function saveView(){
    checkpoint?.();
    const view=framedView();
    report.views.push(view);
    save();renderGallery();
    captureList.scrollTop=captureList.scrollHeight;
    camera.focus({preventScroll:true});
  }
  const capture=button('Capture',saveView);capture.className='primary';capture.id='capture-view';
  capture.setAttribute('aria-keyshortcuts','Enter');
  if(layouts){
    const matchButton=button('Capture this view across tabs',()=>{
      matched.hidden=!matched.hidden;
      matched.replaceChildren(node('legend','Choose layouts for this exact view'));
      const source=activeLayout();const basis=layoutBasis(source);const choices=[];
      for(const tab of layouts().filter(tab=>tab.id!==source.id)){
        const check=node('input');check.type='checkbox';
        check.disabled=layoutBasis(tab)!==basis;
        matched.append(field(tab.title+(check.disabled?' · frame manually (different reference)':''),check));
        choices.push({tab,check});
      }
      matched.append(button('Capture selected layouts',()=>{
        const selected=choices.filter(({check})=>check.checked&&!check.disabled);
        if(!selected.length){matchedStatus.textContent='Select at least one comparable layout.';return;}
        try{
          checkpoint();report.views.push(framedView());
          for(const {tab} of selected){report=selectLayout(tab.id);report.views.push(framedView());}
          matchedStatus.textContent=`Captured ${selected.length+1} aligned views.`;
        }finally{
          report=selectLayout(source.id);layoutPicker.value=source.id;save();redrawCamera();renderGallery();renderItems();matched.hidden=true;
        }
      }),matchedStatus);
    });
    matchButton.disabled=layouts().length<2;cameraActions.append(matchButton);
  }
  cameraTools.append(cameraActions,matched,camera);
  function renderCaptures(){
    captureCount.textContent=`Captured plans (${report.views.length})`;
    captureList.replaceChildren();
    report.views.forEach((view,index)=>{
      const thumb=button('',()=>{
        showSection(1);
        gallery.querySelectorAll('.saved-view input[type=text]')[index]?.focus();
      });
      thumb.className='report-capture-thumb';
      const image=renderView(view);
      image.setAttribute('aria-hidden','true');
      thumb.append(image,node('span',view.title||defaultTitle(index)));
      captureList.append(thumb);
    });
    if(!report.views.length)captureList.append(node('p','Capture a frame to see it here.'));
  }
  function renderGallery(){
    renderCaptures();
    gallery.replaceChildren(node('h3','Saved Views'));
    const items=pieces();
    report.views.forEach((view,index)=>{
      const card=node('article');card.className='saved-view';
      const titleInput=node('input');titleInput.type='text';titleInput.maxLength=100;titleInput.value=view.title;
      titleInput.oninput=()=>{view.title=titleInput.value;save();renderCaptures();};
      const memo=node('textarea');memo.rows=2;memo.maxLength=250;memo.value=view.memo;
      memo.oninput=()=>{view.memo=memo.value;save();};
      const show=node('input');show.type='checkbox';show.checked=view.showItems;
      show.onchange=()=>{view.showItems=show.checked;selection.hidden=!show.checked;save();};
      const selection=node('fieldset');selection.hidden=!show.checked;
      for(const item of view.lines||items){
        const include=node('input');include.type='checkbox';include.checked=view.items.map(String).includes(String(item.id));
        include.onchange=()=>{
          view.items=view.items.filter(id=>String(id)!==String(item.id));
          if(include.checked)view.items.push(item.id);
          save();
        };
        selection.append(field(`${item.label} · ${item.name}`,include));
      }
      const actions=node('div');actions.className='actions';
      const move=(target)=>{
        [report.views[target],report.views[index]]=[report.views[index],report.views[target]];
        save();renderGallery();
      };
      const up=button('Move Up',()=>move(index-1));up.disabled=index===0;
      const down=button('Move Down',()=>move(index+1));down.disabled=index===report.views.length-1;
      actions.append(up,down,button('Remove View',()=>{report.views.splice(index,1);save();renderGallery();}));
      const productToggle=field('List Products Under View',show);productToggle.className='switch-control';
      card.append(renderView(view),field('Plan Title',titleInput),field('Notes Below Plan',memo),productToggle,selection,actions);
      gallery.append(card);
    });
    if(!report.views.length)gallery.append(node('p','Capture a framed view to add it to the PDF.'));
  }
  function itemLines(){
    const rows=pieces().flatMap(piece=>{
      const override={rectangle:'rectangle',oval:'oval',circle:'round',pill:'pill'}[piece.tableShape];
      const size=`${piece.width}″ × ${piece.depth}″`+(override?` · ${override}`:'');
      const posCents=piece.posLineCents ?? (hasPrice(piece.unitPrice)?Math.round(piece.unitPrice*100):undefined);
      const base={id:String(piece.id),label:piece.label,name:configuredProductTitle(piece),size,quantity:1,unit:'',final:'',
        startingPrice:catalogPrice(piece),posCents,photos:productPhotos(piece),projectPhoto:piece.presentationPhoto};
      const chairs=chairsFor(piece);
      return chairs.length?[base,{id:piece.id+'-chairs',label:piece.label,name:chairName(piece),size:`${chairs[0].width}″ × ${chairs[0].depth}″ each`,quantity:chairs.length,unit:'',final:'',
        startingPrice:chairPrice(piece),photos:chairPhotos(piece)}]:[base];
    });
    return [...rows,...report.extras].map(line=>({...line,...report.lines[line.id]}));
  }
  const total=node('strong');
  function pricedSubtotal(items,mode){
    if(mode==='manual')return subtotal(items);
    if(mode!=='pos')return null;
    const cents=items.map(line=>line.posCents).filter(hasPrice);
    return cents.length?cents.reduce((sum,value)=>sum+value,0):null;
  }
  function renderTotal(){
    const sum=pricedSubtotal(itemLines().filter(line=>!line.excluded),priceMode());
    total.textContent=sum===null?'':`Priced subtotal ${money.format(sum/100)}`;
  }
  function renderItems(){
    const header=node('div');header.className='report-section-header';
    const includePage=node('input');includePage.type='checkbox';includePage.checked=report.includeItems!==false;
    const toggle=field('Include Itemization',includePage);toggle.className='switch-control';
    const mode=priceMode();
    const selector=node('select');
    for(const [value,label] of Object.entries(modes))selector.append(new Option(label,value));
    selector.value=mode;
    selector.onchange=()=>{report.pricingMode=selector.value;save();renderItems();itemEditor.querySelector('select').focus();};
    const pricing=field('Pricing',selector);
    pricing.hidden=!includePage.checked;
    header.append(toggle,pricing);
    itemEditor.replaceChildren(header);
    const body=node('div');body.hidden=!includePage.checked;
    itemEditor.append(body);
    for(const line of itemLines()){
      const row=node('div');row.className='report-line';row.dataset.pricing=mode;
      const include=node('input');include.type='checkbox';include.checked=!line.excluded;
      const input=(key,kind,value)=>{
        const el=node('input');el.type=kind;el.value=value;el.maxLength=150;
        if(kind==='number'){el.min=key==='quantity'?'1':'0';el.step=key==='quantity'?'1':'.01';}
        el.oninput=()=>{
          if(kind==='number'&&el.value!==''&&!el.validity.valid)return;
          patch(key,kind==='number'&&el.value!==''?el.valueAsNumber:el.value);
        };
        return el;
      };
      function patch(key,value){
        report.lines[line.id]={...report.lines[line.id],[key]:value};save();renderTotal();
      }
      include.onchange=()=>patch('excluded',!include.checked);
      row.append(field('Include',include),field(line.label?`${line.label} · Name`:'Name',input('name','text',line.name)),
        mode==='pos'&&hasPrice(line.posCents)?node('span','Qty 1'):field('Qty',input('quantity','number',line.quantity)));
      if(mode==='manual')row.append(field('Unit Price',input('unit','number',line.unit)),
        field('Line Total Override',input('final','number',line.final)));
      if(mode==='catalog'||mode==='pos')row.append(node('span',itemAmount(line,mode)||'—'));
      const photos=line.photos||[];
      const preferred=photos.find(photo=>photo.id===line.projectPhoto)||photos[0];
      const ordered=preferred?[preferred,...photos.filter(photo=>photo!==preferred)]:[];
      const picker=photoPicker(ordered,line.reportPhoto,value=>patch('reportPhoto',value),'Use Project Image');
      if(picker)row.append(picker);
      body.append(row);
    }
    const itemActions=node('div');itemActions.className='actions report-item-actions';
    itemActions.hidden=!includePage.checked;
    includePage.onchange=()=>{
      report.includeItems=includePage.checked;
      body.hidden=itemActions.hidden=pricing.hidden=!includePage.checked;
      save();
    };
    itemActions.append(button('Add Line Item',()=>{
      const id='extra-'+crypto.randomUUID();report.extras.push({id,name:'Additional item',label:'',size:'',quantity:1,unit:'',final:''});
      save();renderItems();
      itemEditor.querySelector('.report-line:last-child input[type=text]')?.focus();
    }),total);
    itemEditor.append(itemActions);
    renderTotal();
  }
  function buildPages(sheet){
    checkpoint?.();
    const views=report.views.length?report.views:[framedView()];
    sheet.replaceChildren();
    const {title:project,client}=details();
    const items=itemLines().filter(line=>!line.excluded);
    function page(heading){
      const page=node('article');page.className='report-page';
      const brand=node('img');brand.className='report-wordmark';brand.src='txtur-wordmark.svg';brand.alt='TXTUR';
      const masthead=node('div');masthead.className='report-masthead';
      const section=node('span','Space Planning');section.className='report-document-type';
      masthead.append(brand,section);
      const projectHeader=node('div');projectHeader.className='report-project-heading';
      projectHeader.append(node('h1',project||'Floor Plan'));
      if(client)projectHeader.append(node('p',`Prepared for ${client}`));
      page.append(masthead,projectHeader);
      if(heading){
        const label=node('h2',heading);label.className='report-itemization-heading';page.append(label);
      }
      sheet.append(page);return page;
    }
    const perPage=2;
    for(let i=0;i<views.length;i+=perPage){
      const current=page();current.classList.add('two-views');
      for(const [offset,view] of views.slice(i,i+perPage).entries()){
        const figure=node('figure');
        figure.append(node('h2',view.title||defaultTitle(i+offset)),renderView(view));
        if(view.memo)figure.append(node('figcaption',view.memo));
        if(view.showItems){
          const labels=(view.lines||items).filter(item=>view.items.map(String).includes(String(item.id))).map(item=>`${item.label} · ${item.name}`);
          if(labels.length)figure.append(node('p',labels.join(' | ')));
        }
        current.append(figure);
      }
    }
    if(report.includeItems!==false){
      const groups=new Map();
      for(const view of views){if(view.layoutId&&view.lines)groups.set(`${view.layoutId}:${view.revision}`,view);}
      const lists=groups.size?[...groups.values()].map(view=>{
        const current=activeLayout?.();
        const useCurrent=current?.id===view.layoutId&&current.revision===view.revision;
        return {title:`Itemization · ${view.layoutTitle} · Rev ${view.revision}`,items:useCurrent?items:view.lines.filter(line=>!line.excluded),mode:useCurrent?priceMode():view.priceMode||priceMode()};
      }):[{title:'Itemization',items,mode:priceMode()}];
      for(const group of lists){
      const list=page(group.title);
      const items=group.items,mode=group.mode, showPrice=mode!=='none';
      const table=node('table'), head=table.createTHead().insertRow();
      const headers=['Label','Product','Footprint','Qty'];
      if(showPrice)headers.push(mode==='catalog'?'Starting Unit Price':'Amount');
      for(const title of headers)head.append(node('th',title));
      const body=table.createTBody();
      for(const item of items){
        const row=body.insertRow(),cells=[item.label,item.name,item.size,mode==='pos'&&hasPrice(item.posCents)?1:item.quantity];
        if(showPrice)cells.push(itemAmount(item,mode));
        for(const value of cells)row.insertCell().textContent=value;
        const photos=item.photos||[];
        const photo=photos.find(entry=>entry.id===item.reportPhoto)||
          photos.find(entry=>entry.id===item.projectPhoto)||photos[0];
        if(photo)row.cells[1].prepend(photoImage(photo));
      }
      list.append(table);
      const sum=pricedSubtotal(items,mode);
      if(sum!==null)list.append(node('strong',`${items.some(item=>!itemAmount(item,mode))?'Priced subtotal':'Subtotal'} ${money.format(sum/100)}`));
      }
    }
  }

  const previewPages=node('div');previewPages.className='report-preview-pages';
  const pageControls=node('div');pageControls.className='actions report-page-controls';
  const pageStatus=node('output');pageStatus.setAttribute('aria-live','polite');
  let pageIndex=0;
  const prev=button('Previous Page',()=>{pageIndex--;showPage();});
  const next=button('Next Page',()=>{pageIndex++;showPage();});
  pageControls.append(prev,pageStatus,next);
  preview.append(pageControls,previewPages);
  function showPage(){
    const pages=[...previewPages.children];
    pages.forEach((page,index)=>{page.hidden=index!==pageIndex;});
    prev.disabled=pageIndex===0;
    next.disabled=pageIndex===pages.length-1;
    pageStatus.textContent=`Page ${pageIndex+1} of ${pages.length}`;
    const page=pages[pageIndex];
    const scale=Math.min(previewPages.clientWidth/page.offsetWidth,previewPages.clientHeight/page.offsetHeight);
    page.style.setProperty('--preview-scale',scale);
  }
  const observer=new ResizeObserver(()=>{if(!preview.hidden&&dialog.open)showPage();});
  observer.observe(previewPages);
  dialog.addEventListener('close',()=>observer.disconnect(),{once:true});
  async function print(){
    const sheet=document.getElementById('print-sheet');
    buildPages(sheet);
    await Promise.allSettled([...sheet.querySelectorAll('img.product-photo')].map(image=>image.decode()));
    dialog.close();window.print();
  }
  const emailForm=node('form');emailForm.className='report-email-form';emailForm.hidden=true;
  const recipient=node('input');recipient.type='email';recipient.required=true;recipient.autocomplete='email';
  const draft=node('button','Open Email Draft');draft.type='submit';
  const emailStatus=node('p');emailStatus.setAttribute('role','status');
  emailForm.append(field('Recipient email',recipient),draft,node('p','Use Print / Save PDF to save this presentation, then attach it to your email draft.'),emailStatus);
  const emailButton=button('Email PDF',()=>{emailForm.hidden=!emailForm.hidden;if(!emailForm.hidden){recipient.value=details().email||'';recipient.focus();}});
  emailForm.onsubmit=event=>{
    event.preventDefault();if(!recipient.reportValidity())return;
    const {title,client}=details();
    const message=[client?`Hi ${client.split(/\s+/)[0]},`:'Hi there,','Here is the space plan we discussed. Let me know what you’d like to adjust.',staffName||'TXTUR'].join('\n\n');
    location.href=`mailto:${encodeURIComponent(recipient.value.trim()).replaceAll('%40','@')}?subject=${encodeURIComponent(title||'Your TXTUR space plan')}&body=${encodeURIComponent(message)}`;
    emailStatus.textContent='Attach the saved PDF before sending.';
  };
  const actions=node('footer');
  const printButton=button('Print / Save PDF',print);printButton.className='primary';
  actions.className='report-footer';
  actions.append(capture,emailButton,printButton);
  dialog.append(emailForm,actions);
  redrawCamera();renderGallery();renderItems();dialog.showModal();showSection(0);
}
