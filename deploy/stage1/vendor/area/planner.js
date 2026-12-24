import {configuredProductTitle} from './product-title.mjs';
import {coffeeClearance} from './spacing-rules.mjs';
import {solveVignette,productMatches,substitute,tableShapeName} from './vignette-fit.mjs?v=5';
import {photoImage,photoPicker} from './product-photo.mjs';
import {calibrateReference,openReferencePdf,pdfReference,rasterReference} from './reference.mjs';
import {openWorkbook,activeLayout,serializeWorkbook,switchLayout,duplicateLayout,removeLayout,checkpointLayouts,layoutBasis} from './layout-workbook.mjs?v=delete-layout';
import {openReport} from './report.mjs?v=workspace-controls';
import {footprintGap,architecturalLength,arcGeometry,coffeeClearanceFaces,diningChairGap,diningChairLayout,distance,doorPose,doorSwingOverlaps,fitOpening,footprintOverlaps,footprintOutlines,footprintPoints,reconcileModuleDimensions,measurementLength,nearestPoint,normalizeAngle,offset,pillRadius,placedShape,roundedBackRadius,seatingModules,simplifyPath,straightWallRuns,tableLegZones,vector,worldFootprint} from './geometry.mjs?v=measurement-audit';

const $ = id => document.getElementById(id);
const plan = $('plan'), drawing = $('drawing'), status = $('status');
const directions = {up:270,right:0,down:90,left:180};
const svg = (tag, attrs = {}, text) => {
  const node = document.createElementNS('http://www.w3.org/2000/svg',tag);
  for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
  if (text != null) node.textContent = text;
  return node;
};
const emptyPlan = () => ({walls:[],pieces:[],measures:[],paths:[],openings:[],queue:[],importedDrafts:[],cursor:[0,0],next:1});
let state = emptyPlan();
try {
  const saved = JSON.parse(localStorage.getItem('txtur-space-plan'));
  if (saved?.walls && saved.pieces && saved.measures && saved.cursor) state = saved;
} catch {}
let workbook=openWorkbook(state);state=workbook.state;
for(const piece of state.pieces)reconcileModuleDimensions(piece);
state.openings ??= [];
state.paths ??= [];
state.queue ??= [];
state.importedDrafts ??= [];
let canvasPan, pathBrush, spaceHeld=false;
let groupSelected=new Set(), marquee;
let vignetteRegion, vignetteDrag, vignetteAlternatives=[], vignettePieces=[];
const vignetteShapeFilters=new Map();
let clearanceProfile='preferred';
try{if(localStorage.getItem('txtur-clearance-profile')==='compact')clearanceProfile='compact';}catch{}
function applyClearanceProfile(profile){
  clearanceProfile=profile;
  $('coffee-clearance-profile').value=profile;
  $('vignette-profile').value=profile;
  $('coffee-clearance-value').textContent=coffeeClearance(profile)+'″';
  try{localStorage.setItem('txtur-clearance-profile',profile);}catch{}
}
applyClearanceProfile(clearanceProfile);
$('coffee-clearance-profile').onchange=()=>{applyClearanceProfile($('coffee-clearance-profile').value);render();};
$('vignette-profile').onchange=()=>{applyClearanceProfile($('vignette-profile').value);clearVignetteResults();render();};

let mode = 'draw', angle = 0, selected, segment, start, curveEnd, hover, drag;
const prompts = {
  draw:'Click an endpoint to continue a wall, or click anywhere to start a new run.',
  select:'Click an item, Shift-click to add to selection, or drag a box to select furniture. Hold Space to pan.',
  connect:'Click two wall ends or points to connect them.',
  curve:'Click the two ends of the curve, adjust the bow, then apply.',
  opening:'Add a movable opening, click a straight wall to inset it, or add it at the wall end.',
  measure:'Choose a highlighted point, then choose the second point.',
  vignette:'Drag a rectangle around the furniture grouping.',
  paths:'Press and drag along the center of the route. Release to save the path.',
};
let catalog = [], vignetteComponents = [], componentRequest;
let vignetteGeneration=0;
const unitControls=[$('measure-units'),$('selected-measure-units')];
let measurementUnits='mixed';
try{
  const savedUnits=localStorage.getItem('txtur-measurement-units');
  if(['inches','mixed','both'].includes(savedUnits))measurementUnits=savedUnits;
  else if(savedUnits==='feet')measurementUnits='both';
}catch{}
const formatMeasurement=length=>measurementLength(length,measurementUnits);
function setMeasurementUnits(units){
  measurementUnits=units;
  for(const control of unitControls)control.value=units;
  try{localStorage.setItem('txtur-measurement-units',units);}catch{}
  render();
}
for(const control of unitControls){
  control.value=measurementUnits;
  control.onchange=()=>setMeasurementUnits(control.value);
}
let showWallDimensions=true;
const gapEnabled=$('gap-enabled');
try{gapEnabled.checked=localStorage.getItem('txtur-gap-enabled')!=='off';}catch{}
gapEnabled.onchange=()=>{try{localStorage.setItem('txtur-gap-enabled',gapEnabled.checked?'on':'off');}catch{}render();};
try{showWallDimensions=localStorage.getItem('txtur-wall-dimensions')!=='off';}catch{}
let history = [];
let calibration=null;
const referenceLayer=$('reference-layer'), referenceGuide=$('reference-guide');
let displayedReferenceUrl;
const dialog = $('project-dialog'), content = $('dialog-content');
const projectStatus = $('project-status');
const projectFields = ['title','client','email'];
let session = sessionStorage.getItem('txtur-planner-staff') || '';
let owner, projectId = '', projectRevision=1, draft = '', dirty = false;
let refreshIncomingProject,openIncomingWorkbook;
try {
  const saved = JSON.parse(localStorage.getItem('txtur-space-plan-project'));
  if (saved) { projectId=saved.id || '';projectRevision=saved.revision||1;draft=saved.draft || '';owner=saved.owner;dirty=Boolean(saved.dirty); }
  for (const field of projectFields) $('project-'+field).value=saved?.[field] || '';
} catch {}

function metadata() {
  return Object.fromEntries(projectFields.map(field=>[field,$('project-'+field).value.trim()]));
}
function saveMetadata() {
  try { localStorage.setItem('txtur-space-plan-project',JSON.stringify({id:projectId,revision:projectRevision,draft,owner,dirty,...metadata()})); } catch {}
}
for (const field of projectFields) $('project-'+field).oninput=()=>{dirty=true;updateProjectContext();saveMetadata();};
function button(label, handler) {
  const element=document.createElement('button');
  element.type='button';element.textContent=label;element.onclick=handler;
  return element;
}
function showDialog(title,...nodes) {
  $('dialog-title').textContent=title;
  content.replaceChildren(...nodes);
  if(!dialog.open)dialog.showModal();
}
$('dialog-close').onclick=()=>dialog.close();
async function api(action, details={}) {
  const response=await fetch('/projects',{method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({action,session,...details})});
  const result=await response.json();
  if(!response.ok) {
    if(response.status===401 && action!=='signIn') setStaff(null);
    throw Error(result.error || 'The planner could not complete this action.');
  }
  return result;
}
let staff,pendingStaffAction;
let specUrl='http://127.0.0.1:60445/configurator/staff-study.html';
const gate=$('entry-gate'),entryForm=$('entry-form'),entryPin=$('entry-pin'),entryStatus=$('entry-status');
const workspaceSurfaces=[document.querySelector('.app-header'),document.querySelector('.project-bar'),document.querySelector('main')];
function lockWorkspace(){
  for(const surface of workspaceSurfaces)surface.inert=true;
  if(!gate.open)gate.showModal();
  entryPin.focus();
}
function rememberStaffWorkspace(accountId=staff?.id){
  if(!accountId)return;
  try{localStorage.setItem('txtur-area-staff-'+accountId,JSON.stringify({state:serializeWorkbook(workbook,state),details:{id:projectId,revision:projectRevision,draft,owner:accountId,dirty,...metadata()}}));}catch{}
}
function setStaff(person,token=session,configuredSpecUrl=specUrl) {
  specUrl=configuredSpecUrl||specUrl;
  if(!person)rememberStaffWorkspace();
  staff=person;session=person?token:'';
  if(!person){$('staff-identity').hidden=true;sessionStorage.removeItem('txtur-planner-staff');lockWorkspace();return;}
  sessionStorage.setItem('txtur-planner-staff',session);
  if(owner&&owner!==person.id){
    rememberStaffWorkspace(owner);
    let previous;
    try{previous=JSON.parse(localStorage.getItem('txtur-area-staff-'+person.id));}catch{}
    resetWorkspace(previous?.state||emptyPlan(),previous?.details||{});
    dirty=Boolean(previous?.details?.dirty);linkedProject=null;
  }
  owner=person.id;saveMetadata();updateProjectContext();
  $('staff-account').title='Signed in as '+person.name;
  $('staff-identity').textContent=[person.name,person.showroom].filter(Boolean).join(' · ');
  $('staff-identity').hidden=false;
  if(gate.open)gate.close();
  for(const surface of workspaceSurfaces)surface.inert=false;
  if(openIncomingWorkbook){const open=openIncomingWorkbook;openIncomingWorkbook=null;open();}
  else if(refreshIncomingProject)refreshIncomingProject().catch(error=>projectStatus.textContent=error.message);
}
gate.addEventListener('cancel',event=>event.preventDefault());
lockWorkspace();
entryForm.onsubmit=async event=>{
  event.preventDefault();const submit=entryForm.querySelector('button');submit.disabled=true;entryStatus.textContent='';
  try{const result=await api('signIn',{pin:entryPin.value});entryPin.value='';if(!result.staff)throw Error('PIN is incorrect.');
    setStaff(result.staff,result.session,result.specUrl);const after=pendingStaffAction;pendingStaffAction=undefined;if(after)await after();}
  catch(error){(staff?projectStatus:entryStatus).textContent=error.message;}
  finally{submit.disabled=false;}
};
function fieldForm(title,label,attributes,submitLabel,onSubmit,entryMark) {
  const form=document.createElement('form');
  const field=document.createElement('input');
  for(const [key,value] of Object.entries(attributes))field.setAttribute(key,value);
  const caption=document.createElement('label');caption.append(label,field);
  const submit=document.createElement('button');submit.textContent=submitLabel;
  const message=document.createElement('p');message.setAttribute('role','status');
  form.append(caption,submit,message);
  form.onsubmit=async event=>{
    event.preventDefault();submit.disabled=true;message.textContent='';
    try {await onSubmit(field.value);}
    catch(error){message.textContent=error.message;}
    finally{submit.disabled=false;}
  };
  showDialog(title,...(entryMark?[entryMark,form]:[form]));field.focus();
}
function signIn(after){pendingStaffAction=after;lockWorkspace();}
$('staff-account').onclick=()=>{
  if(!staff)return;
  setStaff(null);
};
function withStaff(action) {
  return async ()=>{
    if(!staff){signIn(action);return;}
    try {await action();}
    catch(error){projectStatus.textContent=error.message;}
  };
}
function plannerSaleLink(id,text){
  const link=document.createElement('a');
  const url=new URL(specUrl,location.href);url.searchParams.set('plan',id);link.href=url.href;
  link.target='_blank';link.rel='noopener';link.textContent=text;
  return link;
}
$('prepare-sale').onclick=withStaff(async()=>{
  checkpointLayouts(workbook,state);
  const layout=activeLayout(workbook);
  if(state.posSale && (state.posSaleRevision==null||state.posSaleRevision===layout.revision) && (!owner||owner===staff.id)){
    const prompt=document.createElement('p');
    prompt.textContent='Your saved selection is ready to resume. Items you already added are kept in the POS cart in this browser.';
    showDialog('Send to Spec',prompt,plannerSaleLink(state.posSale,'Resume in Spec'));
    return;
  }
  const list=document.createElement('div');
  const selectedItems=new Map();
  function addCandidate(piece,quantity){
    if(piece.elementType||piece.custom)return;
    const matches=catalog.filter(item=>item.name===piece.name&&item.width===piece.width&&
      item.depth===piece.depth&&(!piece.size||item.size===piece.size)&&(!piece.route||item.route===piece.route)&&
      (!piece.orientation||item.orientation===piece.orientation)&&
      (piece.deepSeat==null||item.deepSeat===piece.deepSeat)&&
      (piece.chaiseExtension==null||item.chaiseExtension===piece.chaiseExtension));
    const match=matches.length===1&&matches[0];
    if(!match||piece.requiresOriginal||piece.modules?.length){
      const unavailable=document.createElement('p');
      unavailable.textContent=piece.name+' · Open the original POS configuration for this item.';
      list.append(unavailable);
      return;
    }
    if(selectedItems.has(match))selectedItems.get(match).quantity+=quantity;
    else selectedItems.set(match,{...match,quantity});
  }
  state.pieces.forEach(piece=>{
    addCandidate(piece,1);
    const chair=chairCatalog.get(piece.chairs?.style)||piece.chairs?.footprint;
    if(chair&&piece.chairs.count)addCandidate(chair,piece.chairs.count);
  });
  const choices=[...selectedItems.values()].map(item=>{
    const label=document.createElement('label');
    label.className='check';
    const check=document.createElement('input');
    check.type='checkbox';check.checked=true;
    label.append(check, ` ${configuredProductTitle(item)}${seatLabel(item)?' · '+seatLabel(item):''}${item.orientation?' · '+item.orientation:''} · ${item.width}″ × ${item.depth}″ · Qty ${item.quantity}`);
    list.append(label);
    return {item,check};
  });
  const message=document.createElement('p');message.setAttribute('role','status');
  const open=button('Send Selected Furniture',async()=>{
    const items=choices.filter(({check})=>check.checked).map(({item})=>item);
    if(!items.length){message.textContent='Select at least one product.';return;}
    if(!$('project-email').reportValidity())return;
    open.disabled=true;message.textContent='';
    try{
      await ensureProjectForWork();
      const {id}=await api('prepareSale',{...metadata(),title:`${metadata().title||'Plan'} · ${layout.title} · Rev ${layout.revision}`,items,salesOpportunityId:state.salesOpportunityId});
      state.posSale=id;state.posSaleRevision=activeLayout(workbook).revision;dirty=true;save();saveMetadata();
      const link=plannerSaleLink(id,'Continue in Spec');
      message.replaceChildren(link);
      try{
        await saveProject();
        open.hidden=true;
      }catch(saveError){
        message.append(document.createTextNode(' The link is saved in this browser. '+saveError.message));
      }
    }catch(error){
      if(location.port==='60452'&&error.message==='Unknown planner action.'){
        message.replaceChildren(document.createTextNode('This preview needs the updated planner. '),
          button('Save Plan and Open Updated Planner',async()=>{
            try{
              await saveProject();
              const url=new URL('http://127.0.0.1:60453/');
              url.searchParams.set('project',projectId);
              location.assign(url);
            }catch(saveError){message.textContent=saveError.message;}
          }));
      }else message.textContent=error.message;
    }
    finally{open.disabled=false;}
  });
  const intro=document.createElement('p');
  intro.textContent=choices.length?'Choose which placed products to take to the POS. Pick finishes there before adding them to the sale.':'Place a catalog product to prepare a sale.';
  open.hidden=!choices.length;
  showDialog('Send to Spec · '+activeLayout(workbook).title,intro,list,open,message);
});

function resetWorkspace(next=emptyPlan(),details={}) {
  calibration=null;
  resetVignette();clearGroup();
  workbook=openWorkbook(next);state=workbook.state;for(const piece of state.pieces)reconcileModuleDimensions(piece);state.openings??=[];state.paths??=[];pathBrush=null;state.queue??=[];state.importedDrafts??=[];selected=null;history=[];
  segment=null;
  projectId=details.id || '';projectRevision=details.revision||1;draft=details.draft || '';owner=staff?.id;
  for(const field of projectFields)$('project-'+field).value=details[field] || '';
  dirty=false;linkedProject=null;updateProjectContext();
  setMode('draw');save();saveMetadata();
  renderQueue();renderLayoutTabs();
  if(state.walls.length||state.pieces.length||state.openings.length||state.measures.length||state.paths.length||state.reference)fit();
  else plan.setAttribute('viewBox','-30 -30 360 300');
}
$('new-plan').onclick=()=>{
  const begin=()=>{resetWorkspace();updateProjectContext();dialog.close();projectStatus.textContent='New plan started.';};
  const saved=Boolean(projectId)&&!dirty;
  if(!saved&&(workbook.tabs.length>1||workbook.views.length||state.walls.length||state.pieces.length||state.openings.length||state.measures.length||state.paths.length||state.reference||state.queue.length||metadata().title||metadata().client||metadata().email||draft)){
    const warning=document.createElement('p');warning.textContent='Save this plan first if you want to reopen it later.';
    showDialog('Start a New Plan?',warning,button('Start New Plan',begin));
  }else begin();
};
const bridge=window.TXTURSalesLink;
let incomingSales=bridge?.incoming||'';
let linkedProject=null;
const projectLabel=$('project-label');
function updateProjectContext(){
  const info=metadata();
  projectLabel.textContent=linkedProject?bridge.label(linkedProject):state.salesOpportunityId?(projectLabel.textContent.startsWith('Sales ID')?projectLabel.textContent:'Linked sales record'):(info.title||'Unassigned plan');
  $('project-client-summary').textContent=info.client||'';
  $('project-client').readOnly=$('project-email').readOnly=Boolean(state.salesOpportunityId);
  const edit=$('project-edit');edit.hidden=!state.salesOpportunityId;
}
if(bridge)bridge.proxy=request=>api('projectBridge',{request});
function attachProject(opportunity) {
  if(!opportunity.projectId)throw Error('Move this lead to Drafting before creating a project plan.');
  if(state.salesOpportunityId&&state.salesOpportunityId!==opportunity.id)
    throw Error('Start a new plan before choosing another project.');
  const info=metadata();
  if(info.email&&info.email.toLowerCase()!==opportunity.email&&!state.salesOpportunityId)
    throw Error('This plan belongs to a different customer.');
  state.salesOpportunityId=opportunity.id;
  linkedProject=opportunity;incomingSales='';
  $('project-email').value=opportunity.email;
  $('project-client').value=opportunity.customer;
  if(!info.title)$('project-title').value=opportunity.title;
  updateProjectContext();dirty=dirty||!projectId||info.client!==opportunity.customer||info.email!==opportunity.email;save();saveMetadata();
}
refreshIncomingProject=async()=>{
  const id=incomingSales||state.salesOpportunityId;
  if(!id)return;
  const {opportunity}=await bridge.request('get',{id});
  if(incomingSales&&projectId&&!state.salesOpportunityId)
    throw Error('Start a new plan before linking this project.');
  if((incomingSales||state.salesOpportunityId)!==id)return;
  attachProject(opportunity);
};
if(bridge){
  const edit=button('Edit shared customer',withStaff(async()=>{
    if(!state.salesOpportunityId)throw Error('Save or open a sales record first.');
    await refreshIncomingProject();attachProject(await bridge.editCustomer(linkedProject));
  }));
  $('project-edit').append(edit);
}
async function ensureProjectForWork(){
  if(incomingSales||state.salesOpportunityId){await refreshIncomingProject();return;}
  if(!bridge)throw Error('Shared sales records are unavailable.');
  const info=metadata();
  attachProject(await bridge.choose({email:info.email,customer:info.client,title:info.title}));
}
async function saveProject({unassigned=false}={}){
  if(!unassigned)await ensureProjectForWork();
  checkpointLayouts(workbook,state);
  const record=await api('save',{id:projectId,revision:projectRevision,state:serializeWorkbook(workbook,state),draft,...metadata()});
  save();renderLayoutTabs();
  projectId=record.id;projectRevision=record.revision||1;owner=staff.id;dirty=false;
  $('project-title').value=record.title;updateProjectContext();saveMetadata();rememberStaffWorkspace();
  projectStatus.textContent=record.projectSyncError?'Plan saved. '+record.projectSyncError+' Save again to retry.':'Saved to your planner projects.';
}
$('save-project').onclick=withStaff(async()=>{
  if(state.salesOpportunityId||incomingSales){await saveProject();return;}
  const prompt=document.createElement('p');prompt.textContent='Associate this plan with a Sales ID, or keep it as an unassigned working plan.';
  const saveChoice=(unassigned)=>withStaff(async()=>{dialog.close();await saveProject({unassigned});});
  const primary=button('Save to Sales ID',saveChoice(false));primary.className='primary';
  showDialog('Save Plan',prompt,primary,button('Save Unassigned Plan',saveChoice(true)),button('Cancel',()=>dialog.close()));
});
function openSavedPlan(project){
  resetWorkspace(project.state,project);
  if(project.salesProjectId)projectLabel.textContent='Sales ID '+project.salesProjectId+' · '+(project.salesTitle||project.title);
  updateProjectContext();dialog.close();projectStatus.textContent='Opened '+project.title+'.';
  if(state.salesOpportunityId)refreshIncomingProject().catch(error=>projectStatus.textContent=error.message);
}
function withPlanReplacement(action){
  return withStaff(async()=>{
    if(dirty){const warning=document.createElement('p');warning.textContent='Save this plan first if you want to reopen your changes later.';
      showDialog('Open another plan?',warning,button('Open plan',withStaff(action)),button('Cancel',()=>dialog.close()));}
    else await action();
  });
}
$('open-project').onclick=withStaff(async()=>{
  const {projects,opportunities=[],sharedUnavailable}=await api('list');
  const prompt=document.createElement('p');prompt.textContent=sharedUnavailable?'Shared sales records are temporarily unavailable. Saved workbooks are shown below.':'Open a saved Area workbook or start a plan for an existing Sales ID.';
  const search=document.createElement('input');search.type='search';search.placeholder='Sales ID, title or customer';
  search.setAttribute('aria-label','Sales ID, title or customer');
  const results=document.createElement('div');results.className='open-plan-results';
  const linked=new Set(projects.map(project=>project.salesOpportunityId).filter(Boolean));
  function fill(){
    const term=search.value.trim().toLowerCase().replace(/^#/,'');
    const matches=values=>values.some(v=>String(v||'').toLowerCase().includes(term));
    results.replaceChildren();
    for(const project of projects.filter(p=>matches([p.salesProjectId,p.salesTitle,p.title,p.client,...(p.titleAliases||[])]))){
      const name=[project.salesProjectId?'Sales ID '+project.salesProjectId:'Unassigned',project.salesTitle||project.title,
        project.salesTitle&&project.title!==project.salesTitle?project.title:'',project.client,project.archivedStatus].filter(Boolean).join(' · ');
      results.append(button(name,withPlanReplacement(async()=>{const result=await api('open',{id:project.id});openSavedPlan(result.project);})));
    }
    for(const record of opportunities.filter(p=>!p.archivedStatus&&!linked.has(p.id)&&matches([p.salesId,p.title,p.customer,p.email,...(p.titleAliases||[])]))){
      const name=[bridge.label(record),record.customer,record.projectId?'Start plan':'Develop lead · Start plan'].filter(Boolean).join(' · ');
      results.append(button(name,withPlanReplacement(async()=>{
        let {opportunity}=await bridge.request('get',{id:record.id});
        if(!opportunity.projectId){
          if(!confirm('Move this lead to Drafting and start its Area plan?'))return;
          ({opportunity}=await bridge.request('promote',{id:opportunity.id,customerId:opportunity.customerId}));
        }
        if(opportunity.archivedStatus)throw Error('Reopen this sales record in Thread first.');
        resetWorkspace(emptyPlan(),{title:opportunity.title,client:opportunity.customer,email:opportunity.email});
        attachProject(opportunity);dialog.close();projectStatus.textContent='Ready to design. Save the workbook when you are ready.';
      })));
    }
    if(!results.children.length)results.textContent='No matching workbooks or sales records.';
  }
  search.oninput=fill;fill();showDialog('Open',prompt,search,results);search.focus();
});
const incomingParams=new URLSearchParams(location.search);
const incomingWorkbook=incomingParams.get('workbook');
const incomingProject=incomingWorkbook||incomingParams.get('project');
if(/^[a-f0-9]{32}$/.test(incomingProject||'')){
  const loadProject=withStaff(async()=>{
    const {project}=await api('open',{id:incomingProject});
    openSavedPlan(project);historyReplaceProjectUrl();
    if(!incomingWorkbook)$('prepare-sale').click();
  });
  openIncomingWorkbook=()=>{
    const prompt=document.createElement('p');
    prompt.textContent=dirty?'Save the work currently on this canvas before opening another plan.':incomingWorkbook?'Open the saved layout workbook.':'Open your saved plan to select products for the POS.';
    showDialog(incomingWorkbook?'Open Layout Workbook':'Open Transferred Plan',prompt,button('Open Saved Plan',loadProject));
  };
}
function historyReplaceProjectUrl(){
  const url=new URL(location.href);
  url.searchParams.delete('project');url.searchParams.delete('workbook');
  window.history.replaceState(null,'',url);
}

$('link-draft').onclick=withStaff(async()=>{
  fieldForm('Import from Spec','Sales ID, draft number, client surname, or email',{required:'',maxlength:'254'},'Find Drafts',async term=>{
    const {matches}=await api('findDrafts',{term});
    if(!matches.length)throw Error('No saved POS drafts match that search.');
    async function link(number){
      try {
        const result=await api('draft',{number});
        if(state.salesOpportunityId&&(result.salesOpportunityId?result.salesOpportunityId!==state.salesOpportunityId:!result.email||result.email.toLowerCase()!==metadata().email.toLowerCase()))throw Error('That draft belongs to a different sales record.');
        if(!state.salesOpportunityId&&result.salesOpportunityId){const {opportunity}=await bridge.request('get',{id:result.salesOpportunityId});attachProject(opportunity);}
        else if(!state.salesOpportunityId){$('project-client').value=result.client||'';$('project-email').value=result.email||'';}
        draft=result.draft;
        $('project-title').placeholder=result.client ? result.client+' – Project' : 'Untitled plan';
        if(!state.importedDrafts.includes(draft)){
          remember();
          state.queue.push(...result.items);state.importedDrafts.push(draft);update();renderQueue();
        }
        dirty=true;saveMetadata();dialog.close();setSidePanel('queue');
        projectStatus.textContent='Furniture imported into the Placement Queue.';
      }catch(error){projectStatus.textContent=error.message;dialog.close();}
    }
    if(matches.length===1)await link(matches[0].number);
    else showDialog('Choose Draft',...matches.map(match=>button(
      [match.salesId?'Sales ID '+match.salesId:'',match.title,match.name,match.number].filter(Boolean).join(' · '),()=>link(match.number))));
  });
});
function remember() {
  history.push(structuredClone(state));
  if (history.length > 80) history.shift();
}
function save() {
  try { localStorage.setItem('txtur-space-plan',JSON.stringify(serializeWorkbook(workbook,state))); } catch {projectStatus.textContent='Local storage is full. Save the project before leaving Area.';}
}
function selectLayout(id,{refresh=true}={}){
  if(id===workbook.active)return;
  if(calibration)throw Error('Finish setting the reference scale before switching layouts.');
  state.linkedDraft=draft;
  resetVignette();clearGroup();
  state=switchLayout(workbook,state,id,history);
  for(const piece of state.pieces)reconcileModuleDimensions(piece);
  draft=state.linkedDraft||'';
  history=activeLayout(workbook).undo||[];
  selected=segment=start=curveEnd=hover=drag=pathBrush=null;
  state.openings??=[];state.paths??=[];state.queue??=[];state.importedDrafts??=[];
  render();renderQueue();renderLayoutTabs();
  if(refresh){dirty=true;save();saveMetadata();}
}
function renderLayoutTabs(){
  const bar=$('layout-tabs');if(!bar)return;
  bar.replaceChildren(...workbook.tabs.map(tab=>{
    const control=button(tab.title,()=>{try{selectLayout(tab.id);}catch(error){status.textContent=error.message;}});
    control.setAttribute('aria-pressed',String(tab.id===workbook.active));
    control.title=`${tab.title} · revision ${tab.revision}`;return control;
  }));
  bar.append(button('Duplicate Tab',()=>{
    if(calibration){status.textContent='Finish setting the reference scale before duplicating.';return;}
    const tab=duplicateLayout(workbook,state);selectLayout(tab.id);
  }));
  bar.append(button('Revisions',()=>{
    const tab=activeLayout(workbook);
    const rows=tab.revisions.map(revision=>{
      const row=document.createElement('p');row.append(`Revision ${revision.revision} · ${revision.workspace.pieces.length} placed items `,
        button('Open as new tab',()=>{const copy=duplicateLayout(workbook,revision.workspace);selectLayout(copy.id);dialog.close();}));return row;
    });
    showDialog(`${tab.title} · Revisions`,...(rows.length?rows:[document.createTextNode('Save or capture this layout to record its first revision.')]));
  }));
  bar.append(button('Rename',()=>{
    const tab=activeLayout(workbook);
    const title=prompt('Layout name',tab.title)?.trim();
    if(title){tab.title=title.slice(0,80);renderLayoutTabs();dirty=true;save();saveMetadata();}
  }));
  const remove=button('Delete Layout',()=>{
    if(calibration){status.textContent='Finish setting the reference scale before deleting a layout.';return;}
    const tab=activeLayout(workbook),index=workbook.tabs.indexOf(tab);
    const warning=document.createElement('p');
    warning.textContent=`Delete ${tab.title} and its editable revisions? Existing PDF snapshots remain in the tray.`;
    const confirmDelete=button('Delete Layout',()=>{
      const next=workbook.tabs[index+1]||workbook.tabs[index-1];
      selectLayout(next.id,{refresh:false});removeLayout(workbook,tab.id);
      renderLayoutTabs();dirty=true;save();saveMetadata();dialog.close();
      status.textContent=`${tab.title} deleted. Save the workbook to keep this change.`;
    });
    showDialog('Delete Layout?',warning,confirmDelete,button('Cancel',()=>dialog.close()));
  });
  remove.disabled=workbook.tabs.length<=1;remove.title=remove.disabled?'Keep at least one layout in the workbook':'Delete the active layout';
  bar.append(remove);
}
function inches(input) {
  const value = input.toLowerCase().trim().replaceAll('′',"'").replaceAll('″','"');
  const imperial = value.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft|feet)(?:\s*-?\s*(\d+(?:\.\d+)?)\s*(?:"|in)?)?$/);
  const plain = value.match(/^(\d+(?:\.\d+)?)\s*(?:"|in|inches)?$/);
  return imperial ? Number(imperial[1])*12 + Number(imperial[2] || 0) : plain ? Number(plain[1]) : NaN;
}
function activePiece() { return state.pieces.find(piece=>piece.id===selected); }
function selectedPieces(){
  return groupSelected.size?state.pieces.filter(piece=>groupSelected.has(piece.id)):[activePiece()].filter(Boolean);
}
function selectPieces(ids){
  const items=[...new Set(ids)].filter(id=>state.pieces.some(p=>p.id===id));
  selected=items.length===1?items[0]:null;
  groupSelected=new Set(items.length>1?items:[]);
  segment=null;
}
function clearGroup(){groupSelected.clear();marquee=null;}
function drawMarquee(){
  if(!marquee?.end)return;
  const [x,y]=marquee.origin,[ex,ey]=marquee.end;
  drawing.append(svg('rect',{x:Math.min(x,ex),y:Math.min(y,ey),width:Math.abs(ex-x),height:Math.abs(ey-y),
    fill:'#b8cbbc','fill-opacity':'.2',stroke:'#52725e','stroke-dasharray':'3 2','pointer-events':'none'}));
}
function line(a,b,className) { return svg('line',{x1:a[0],y1:a[1],x2:b[0],y2:b[1],class:className}); }
function endpoints() {
  return [...state.walls,...state.openings].flatMap(({a,b})=>[a,b]);
}
function snapRadius() {
  return 12/(plan.getScreenCTM()?.a || 1);
}
function curve(a,b,bow,className) {
  const arc = arcGeometry(a,b,bow);
  return arc ? svg('path',{d:arc.path,class:className+' wall-curve'}) : line(a,b,className);
}
function drawOpening(parent,opening) {
  const {type}=opening;
  const {a,b,swing}=doorPose(opening);
  const width=distance(a,b),dx=(b[0]-a[0])/width,dy=(b[1]-a[1])/width;
  if (type==='window') {
    for (const gap of [-1.4,0,1.4]) {
      parent.append(line(offset(a,-dy*gap,dx*gap),offset(b,-dy*gap,dx*gap),'opening'));
    }
  } else {
    const opened=offset(a,-dy*width*swing,dx*width*swing);
    const conflict=state.pieces.some(piece=>!['light','stairs'].includes(piece.elementType)&&doorSwingOverlaps(opening,piece));
    const arc=`M${opened.join(' ')} A${width} ${width} 0 0 ${swing>0?0:1} ${b.join(' ')}`;
    if(conflict){
      parent.append(svg('title',{},'Furniture overlaps this door swing'),
        svg('path',{d:`${arc} L${a.join(' ')} Z`,class:'door-conflict-fill'}));
    }
    const stroke=conflict?'door-swing door-conflict-stroke':'door-swing';
    parent.append(line(a,b,'opening'),line(a,opened,stroke),svg('path',{d:arc,class:stroke}));
  }
}
function marker(point,className='handle') {
  return svg('circle',{cx:point[0],cy:point[1],r:snapRadius()/3,class:className});
}
function syncGridToViewport() {
  const viewport=plan.viewBox.baseVal;
  const grid=plan.querySelector('[data-grid]');
  for(const key of ['x','y','width','height'])grid.setAttribute(key,viewport[key]);
}
function renderReference() {
  plan.classList.toggle('select-canvas',mode==='select'&&!calibration);
  const reference=calibration?.reference || state.reference;
  const url=reference?.url;
  if (url!==displayedReferenceUrl) {
    referenceLayer.replaceChildren();
    if(url)referenceLayer.append(svg('image',{href:url,preserveAspectRatio:'none'}));
    displayedReferenceUrl=url;
  }
  const image=referenceLayer.firstElementChild;
  if(image){
    for(const key of ['x','y','width','height'])image.setAttribute(key,reference[key]);
    image.setAttribute('opacity',calibration?'1':reference.hidden?'0':'.58');
  }
  syncGridToViewport();
  referenceGuide.replaceChildren();
  if(calibration?.first) {
    const {first,second,preview}=calibration;
    if(second||preview)referenceGuide.append(line(first,second||preview,'reference-scale-line'));
    referenceGuide.append(marker(first,'reference-scale-point'));
    if(second)referenceGuide.append(marker(second,'reference-scale-point'));
  }
  $('reference-controls').hidden=!state.reference||Boolean(calibration);
  $('reference-import').disabled=!!state.reference?.locked;
  if(state.reference){
    $('reference-lock').checked=!!state.reference.locked;
    $('reference-calibrate').disabled=$('reference-remove').disabled=!!state.reference.locked;
    const check=state.reference.verification;
    $('reference-verification').textContent=(state.reference.knownDistance?`Calibrated: ${formatMeasurement(state.reference.knownDistance)}`:'Existing calibration')+(check?` · Check: ${formatMeasurement(check.measured)} vs ${formatMeasurement(check.known)} known`:' · Scale not independently checked');
  }
  $('reference-visible').checked=state.reference?.hidden!==true;
  $('reference-scale').hidden=!calibration;
  $('reference-distance-label').hidden=$('reference-confirm').hidden=!calibration?.second;
  $('wall').hidden=mode!=='draw'||Boolean(calibration);
  for(const tool of ['curve','opening','measure','paths'])$(tool+'-options').hidden=mode!==tool||Boolean(calibration);
}
const pathNotes={
  36:'Residential default for a single-person route between furniture.',
  42:'Extra room on a busy route or where people carry things.',
  48:'A wider route for frequent traffic or passing behind occupied seating.',
  60:'Use for a dedicated passing area. For an accessible passing space, allow 60″ in both directions.',
  custom:'Enter the clear width you want to reserve for this route.',
};
function pathWidth(){
  const preset=radioValue('path-width');
  const width=inches(preset==='custom'?$('path-custom-width').value:preset);
  return width>0&&width<=1200?width:null;
}
function updatePathControls(){
  const preset=radioValue('path-width');
  $('path-custom-label').hidden=preset!=='custom';
  $('path-width-note').textContent=pathNotes[preset];
  if(mode==='paths')status.textContent=pathPrompt();
  render();
}
function pathPrompt(){
  return radioValue('path-style')==='straight'
    ? 'Drag from start to finish to draw a straight path.'
    : prompts.paths;
}
function finishPath(event){
  const {points,width,scale,straight}=pathBrush;
  pathBrush=null;
  if(event.type==='pointerup'){
    const end=point(event);
    const simplified=straight?[points[0],end]:simplifyPath([...points,end],5/scale);
    if(simplified.length>1&&simplified.slice(1).reduce((sum,p,i)=>sum+distance(p,simplified[i]),0)>=4/scale){
      remember();state.paths.push({points:simplified,width});update();return;
    }
  }
  render();
}
function drawPath(points,width,{index,active,preview,blockers=[]}){
  const d=points.map(([x,y],i)=>`${i?'L':'M'}${x} ${y}`).join(' ');
  const group=svg('g',preview?{class:'cursor-preview'}:{'data-segment':'paths','data-index':index});
  const style=active?'path-band path-active':'path-band';
  group.append(svg('path',{d,class:style,'stroke-width':width}));
  if(!preview){
    for(let i=1;i<points.length;i++){
      const a=points[i-1],b=points[i];
      const footprint={x:(a[0]+b[0])/2,y:(a[1]+b[1])/2,width:distance(a,b),depth:width,
        rotation:Math.atan2(b[1]-a[1],b[0]-a[0])*180/Math.PI};
      if(blockers.some(({footprint:piece})=>footprintOverlaps(footprint,piece))){
        group.append(svg('path',{d:`M${a.join(' ')} L${b.join(' ')}`,class:'path-band path-conflict','stroke-width':width}));
      }
    }
    if(mode==='select')group.append(svg('path',{d,class:'path-target segment-target'}));
    group.append(svg('path',{d,class:'path-center'}));
  }
  drawing.append(group);
}
function render() {
  renderReference();
  drawVignetteOverlay();
  drawing.replaceChildren();
  for (const kind of ['walls','openings']) for (const [index,item] of state[kind].entries()) {
    const active=segment?.kind===kind && segment.index===index;
    const group=svg('g',{'data-segment':kind,'data-index':index,class:active?'active-segment':''});
    const {a,b,bow}=item;
    if (mode==='select') group.append(curve(a,b,bow,'segment-target'));
    if (kind==='walls') group.append(curve(a,b,bow,'wall'));
    else drawOpening(group,item);
    if (mode==='select') group.append(marker(a,active?'handle active-handle':'handle segment-handle'),
      marker(b,active?'handle active-handle':'handle segment-handle'));
    drawing.append(group);
  }
  const legOverlays=[];
  const blockers=state.pieces.filter(piece=>piece.elementType!=='light').flatMap(piece=>[
    {owner:piece,footprint:piece},...chairsFor(piece).map(chair=>({owner:piece,footprint:worldFootprint(piece,chair)})),
  ]);
  for(const [index,path] of state.paths.entries()){
    const active=segment?.kind==='paths'&&segment.index===index;
    drawPath(path.points,path.width,{index,active,blockers});
  }
  if(pathBrush?.points.length>1)drawPath(pathBrush.points,pathBrush.width,{preview:true});
  const byLayer=(item)=>item.elementType==='light'?2:item.elementType?0:1;
  for (const piece of [...state.pieces].sort((a,b)=>byLayer(a)-byLayer(b))) {
    const {id,x,y,width,depth,color,rotation,label,elementType} = piece;
    const shape=placedShape(piece);
    const group = svg('g',{transform:`translate(${x} ${y}) rotate(${rotation})`,class:'piece'+(elementType?' element element-'+elementType:'')+(id===selected||groupSelected.has(id)?' active':''),'data-piece':id});
    const attrs = {class:'shape',fill:color};
    if(!elementType&&/\bswivel\b/i.test(piece.name)){
      group.append(svg('circle',{cx:0,cy:0,r:Math.hypot(width,depth)/2,class:'swivel-envelope'}));
    }
    if(piece.coffeeClearance){
      for(const {x,y,dx,dy} of coffeeClearanceFaces(piece)){
        const clearance=coffeeClearance(clearanceProfile);
        group.append(line([x,y],[x+clearance*dx,y+clearance*dy],'clearance-guide'),
          svg('text',{x:x+clearance/2*dx+5*dy,y:y+clearance/2*dy-5*dx,class:'plan-label clearance-label'},clearance+'″'));
      }
    }
    if(piece.tableClearance){
      if(shape==='ellipse'){
        const perimeter=Array.from({length:64},(_,i)=>{
          const theta=2*Math.PI*i/64,c=Math.cos(theta),sn=Math.sin(theta);
          const normal=Math.hypot(c/(width/2),sn/(depth/2));
          return [width/2*c+36*c/(width/2)/normal,depth/2*sn+36*sn/(depth/2)/normal].join(',');
        });
        group.append(svg('polygon',{points:perimeter.join(' '),class:'clearance-guide'}));
      }else group.append(svg('rect',{x:-width/2-36,y:-depth/2-36,width:width+72,height:depth+72,rx:36+(shape==='pill'?pillRadius(width,depth):0),class:'clearance-guide'}));
      group.append(svg('text',{x:0,y:-depth/2-29,class:'plan-label clearance-label'},'36″'));
    }
    for(const chair of chairsFor(piece)){
      const chairGroup=svg('g',{transform:`translate(${chair.x} ${chair.y}) rotate(${chair.rotation})`});
      chairGroup.append(svg('rect',{x:-chair.width/2,y:-chair.depth/2,width:chair.width,height:chair.depth,rx:2,class:'chair-shape'}),
        line([-chair.width/2+2,-chair.depth/2+3],[chair.width/2-2,-chair.depth/2+3],'chair-back'));
      group.append(chairGroup);
    }
    const modules=seatingModules(piece);
    if(modules.length) {
      for(const part of modules){
        if(part.cornerStyle==='arc'){
          const c=part.width,inner=c-part.bodyDepth;
          const left=part.cornerSide==='left';
          const x=part.x-width/2+(left?c:0),y=part.y-depth/2;
          const transform=`translate(${x} ${y})${left?' scale(-1 1)':''}`;
          group.append(svg('path',{...attrs,transform,
            d:`M0 0 A${c} ${c} 0 0 1 ${c} ${c} H${inner} A${inner} ${inner} 0 0 0 0 ${part.bodyDepth} Z`}));
        }else group.append(svg('rect',{...attrs,x:part.x-width/2,y:part.y-depth/2,width:part.width,height:part.depth,rx:1}));
      }
    } else if(shape==='barrel') {
      group.append(svg('path',{...attrs,d:`M${-width/2} ${depth/2} V0 A${width/2} ${depth/2} 0 0 1 ${width/2} 0 V${depth/2} Z`}));
    } else if(shape==='contour'){
      const w=width/2,d=depth/2,r=roundedBackRadius(width,depth);
      group.append(svg('path',{...attrs,d:`M${-w} ${d} V${-d+r} A${r} ${r} 0 0 1 ${-w+r} ${-d} H${w-r} A${r} ${r} 0 0 1 ${w} ${-d+r} V${d} Z`}));
    } else group.append(shape==='ellipse'
      ? svg('ellipse',{...attrs,cx:0,cy:0,rx:width/2,ry:depth/2})
      : svg('rect',{...attrs,x:-width/2,y:-depth/2,width,height:depth,rx:shape==='pill'?pillRadius(width,depth):shape==='sofa'?3:1}));
    if (shape==='sofa') {
      group.append(svg('path',{d:`M${-width/2+5} ${depth/2-5}V${-depth/2+7}H${width/2-5}V${depth/2-5}`,fill:'none',stroke:'#496457','pointer-events':'none'}));
    }
    if(elementType==='stairs'){
      const steps=Math.min(20,Math.max(2,Math.round(depth/10)));
      for(let i=1;i<steps;i++) {
        const y=-depth/2+depth*i/steps;
        group.append(line([-width/2,y],[width/2,y],'element-guide'));
      }
      const end=-depth*.35,tip=Math.min(width*.12,5);
      group.append(line([0,depth*.33],[0,end],'element-guide'),
        svg('path',{d:`M${-tip} ${end+tip} L0 ${end} L${tip} ${end+tip}`,class:'element-guide'}));
    }
    if(elementType==='light'){
      const radius=Math.max(1,Math.min(width,depth)*.15);
      group.append(svg('circle',{cx:0,cy:0,r:radius,class:'light-center'}),
        line([-radius*1.7,0],[radius*1.7,0],'element-guide'),
        line([0,-radius*1.7],[0,radius*1.7],'element-guide'));
    }
    if(hasTableLegs(piece)){
      const legs=svg('g',{transform:`translate(${x} ${y}) rotate(${rotation})`,'pointer-events':'none'});
      for(const zone of tableLegZones(piece)){
        const worldZone=worldFootprint(piece,zone);
        const conflict=blockers.some(({owner,footprint})=>owner!==piece&&footprintOverlaps(worldZone,footprint));
        const leg=svg('rect',{x:zone.x-zone.width/2,y:zone.y-zone.depth/2,width:zone.width,
          height:zone.depth,class:conflict?'table-leg-zone table-leg-conflict':'table-leg-zone'});
        leg.append(svg('title',{},conflict?'8″ × 8″ table leg zone overlaps furniture':'8″ × 8″ table leg zone'));
        legs.append(leg);
      }
      legOverlays.push(legs);
    }
    if(label){
      const labelOffset=seatingLabelOffset(piece);
      group.append(svg('text',{class:'plan-label',transform:`translate(${labelOffset.x} ${labelOffset.y}) rotate(${-rotation})`},label));
    }
    drawing.append(group);
  }
  drawing.append(...legOverlays);
  if(showWallDimensions){
    const scale=plan.getScreenCTM()?.a || 1;
    for(const {a,b,length} of straightWallRuns(state.walls)){
      const dx=(b[0]-a[0])/length,dy=(b[1]-a[1])/length;
      const [x,y]=offset([(a[0]+b[0])/2,(a[1]+b[1])/2],dy*11/scale,-dx*11/scale);
      drawing.append(svg('text',{x,y,class:'wall-dimension','font-size':11/scale,
        'stroke-width':3.5/scale},formatMeasurement(length)));
    }
  }
  for (const [index,{a,b}] of state.measures.entries()) {
    const active=segment?.kind==='measures' && segment.index===index;
    const group=svg('g',{'data-segment':'measures','data-index':index,class:active?'active-segment':''});
    if(mode==='select')group.append(line(a,b,'segment-target'));
    group.append(line(a,b,'measure'));
    if(active)group.append(marker(a,'handle active-handle'),marker(b,'handle active-handle'));
    const label=svg('text',{x:(a[0]+b[0])/2,y:(a[1]+b[1])/2-5,class:'plan-label measure-label'},formatMeasurement(distance(a,b)));
    if(mode==='select')label.classList.add('selectable-measure');
    group.append(label);
    drawing.append(group);
  }
  if (['draw','connect','curve'].includes(mode)) {
    for (const p of endpoints()) drawing.append(marker(p));
  }
  if (mode==='draw') {
    const [x,y] = state.cursor;
    const [dx,dy] = vector(angle);
    drawing.append(line([x,y],[x+8*dx,y+8*dy],'wall cursor-guide'),svg('circle',{cx:x,cy:y,r:2.5,class:'cursor'}));
  }
  if (mode==='measure' && !$('free-measure').checked) {
    for (const p of state.pieces.flatMap(footprintPoints)) drawing.append(marker(p,'handle measure-handle'));
  }
  if (start) drawing.append(marker(start,'handle active-handle'));
  const previewEnd=curveEnd || hover;
  if (start && previewEnd && distance(start,previewEnd)>0) {
    if (mode==='measure') drawing.append(line(start,previewEnd,'measure cursor-preview'));
    if (mode==='connect' || mode==='curve') drawing.append(curve(start,previewEnd,mode==='curve'?Number($('bow').value):0,'wall cursor-preview'));
  }
  $('apply-curve').disabled=!curveEnd;
  const piece = activePiece();
  $('selected').hidden = !piece;
  if (piece) {
    $('selected-name').textContent = configuredProductTitle(piece);
    $('clone-piece').hidden=Boolean(piece.elementType);
    $('selected-size').textContent = [seatLabel(piece),`${piece.width}″ W × ${piece.depth}″ D`].filter(Boolean).join(' · ');
    const photos=productPhotos(piece);
    const photoControl=$('selected-photo');
    const photoKey=JSON.stringify([piece.id,piece.presentationPhoto,photos]);
    if(photoControl.dataset.key!==photoKey){
      photoControl.dataset.key=photoKey;
      const picker=photoPicker(photos,piece.presentationPhoto,value=>{
        remember();
        piece.presentationPhoto=value;
        dirty=true;save();
      });
      photoControl.hidden=!picker;
      photoControl.replaceChildren(...(picker?[picker]:[]));
    }
    const variants=seatConfigurations(piece);
    const current=currentSeating(piece,variants);
    const options=current?variants.filter(item=>item.deepSeat===current.deepSeat&&item.chaiseExtension===current.chaiseExtension):[];
    const orientations=[...new Set(options.map(item=>item.orientation).filter(Boolean))];
    $('seating-orientation-control').hidden=orientations.length<2;
    if(orientations.length>=2){
      const control=$('seating-orientation');
      control.replaceChildren(...orientations.map(value=>new Option(value,value)));
      control.value=current.orientation;
    }
    const depthOptions=variants.filter(item=>item.orientation===current?.orientation&&item.chaiseExtension===current?.chaiseExtension);
    $('seating-depth-control').hidden=!depthOptions.some(item=>item.deepSeat===true)||!depthOptions.some(item=>item.deepSeat===false);
    $('seating-depth').value=current?.deepSeat?'deep':'standard';
    const extensions=[...new Set(variants.filter(item=>item.orientation===current?.orientation&&item.deepSeat===current?.deepSeat)
      .map(item=>item.chaiseExtension).filter(Number.isFinite))];
    $('seating-extension-control').hidden=extensions.length<2;
    if(extensions.length>=2){
      $('seating-extension').replaceChildren(...extensions.map(value=>new Option(value+'″',value)));
      $('seating-extension').value=current.chaiseExtension;
    }
    $('custom-footprint').hidden=!piece.custom||Boolean(piece.modules?.length);
    if(piece.custom&&!piece.modules?.length){
      const shapeField=$('piece-shape');
      shapeField.value=piece.footprintType || 'rectangle';
      shapeField.disabled=piece.elementType==='stairs';
      for(const option of shapeField.options){
        option.hidden=Boolean(elementTypeIsBasic(piece)&&['oval','barrel'].includes(option.value));
      }
      $('piece-width').value=piece.width;
      $('piece-depth').value=piece.depth;
      $('piece-depth').disabled=piece.footprintType==='circle';
    }
    const seat=isSeat(piece), table=isTable(piece);
    $('table-shape-control').hidden=!table||Boolean(piece.custom);
    if(table&&!piece.custom){
      $('table-shape').value=piece.tableShape || '';
      const circle=$('table-shape').querySelector('[value="circle"]');
      circle.hidden=circle.disabled=piece.width!==piece.depth;
    }
    $('clearance-tools').hidden=!seat&&!table;
    $('coffee-clearance-control').hidden=!seat;
    $('table-clearance-control').hidden=!table;
    $('coffee-clearance').checked=Boolean(piece.coffeeClearance);
    $('table-clearance').checked=Boolean(piece.tableClearance);
    $('chair-tools').hidden=!isDiningTable(piece);
    $('chair-style').value=piece.chairs?.style || '';
    $('chair-count').value=piece.chairs?.count || 0;
    const {chairs,gap}=chairLayout(piece);
    const count=piece.chairs?.count||0;
    $('chair-fit').textContent=!count?'':chairs.length<count
      ? `Only ${chairs.length} of ${count} fit with ${diningChairGap}″ between chairs and clear leg zones. Try fewer chairs or a narrower style.`
      : Number.isFinite(gap)?`${architecturalLength(gap)} between the closest chairs. ${diningChairGap}″ recommended.`:'Chair fits clear of the leg zones.';
    if (document.activeElement !== $('label')) $('label').value = piece.label;
    $('color').value = piece.color;
    if (document.activeElement!==$('rotation-angle')) $('rotation-angle').value=piece.rotation;
    $('rotation-dial').value=Math.floor(piece.rotation);
  }
  const item = segment && state[segment.kind][segment.index];
  if(!piece)$('custom-footprint').hidden=true;
  $('selected-segment').hidden = !item;
  $('selected-measure-units-control').hidden=segment?.kind!=='measures';
  if(item&&segment.kind==='paths'){
    $('segment-name').textContent='Path';
    $('segment-length').textContent=formatMeasurement(item.width)+' clear width';
    for(const id of ['rotate-opening','flip-door','flip-hinge'])$(id).hidden=true;
    $('remove-segment').textContent='Remove Path';
  }else if (item) {
    const name=segment.kind==='measures'?'Measurement':item.type==='door'?'Door':item.type==='window'?'Window':item.bow?'Curved Wall':'Wall Segment';
    $('segment-name').textContent=name;
    $('segment-length').textContent=`${formatMeasurement(distance(item.a,item.b))}${item.bow?' between endpoints':''}`;
    $('rotate-opening').hidden=segment.kind!=='openings'||!item.freestanding;
    $('flip-door').hidden=item.type!=='door';
    $('flip-hinge').hidden=item.type!=='door';
    $('remove-segment').textContent=segment.kind==='measures'?'Remove Measurement':'Remove Segment';
  }
  if(gapEnabled.checked&&drag?.moved&&!drag.opening){
    const piece=activePiece();
    if(piece&&!piece.elementType){
      let nearest;
      for(const other of state.pieces){
        if(other.id===piece.id||other.elementType)continue;
        const gap=footprintGap(piece,other);
        if(!nearest||gap.distance<nearest.distance)nearest=gap;
      }
      if(nearest&&nearest.distance<=36){
        const {a,b,distance:gap,overlapping}=nearest;
        const mid=[(a[0]+b[0])/2,(a[1]+b[1])/2];
        const className='gap-guide';
        const scale=plan.getScreenCTM()?.a||1;
        const label=overlapping?'Overlap':`${Math.round(gap*10)/10}″`;
        drawing.append(line(a,b,className),svg('text',{x:mid[0],y:mid[1]-7/scale,'font-size':12/scale,'text-anchor':'middle',class:className},label));
      }
    }
  }
  drawMarquee();
  $('selected-group').hidden=groupSelected.size<2;
  $('selected-group-name').textContent=groupSelected.size+' items selected';
  updateInspector();
  $('undo').disabled = !history.length;
  for (const button of document.querySelectorAll('[data-direction]')) {
    button.setAttribute('aria-pressed',String(directions[button.dataset.direction]===angle));
  }
}
function update() { dirty=true;render();save();saveMetadata(); }
function fit() {
  const points = [state.cursor,...state.paths.flatMap(({points,width})=>points.flatMap(([x,y])=>[[x-width/2,y-width/2],[x+width/2,y+width/2]])),...[...state.walls,...state.measures,...state.openings].flatMap(({a,b})=>[a,b])];
  const reference=calibration?.reference || (state.reference?.hidden ? null : state.reference);
  if(reference)points.push([reference.x,reference.y],[reference.x+reference.width,reference.y+reference.height]);
  for (const {a,b,bow} of state.walls) if (bow) points.push(arcGeometry(a,b,bow).midpoint);
  for (const opening of state.openings) if(opening.type==='door'){
    const {a,b,swing}=doorPose(opening);
    points.push(offset(a,-(b[1]-a[1])*swing,(b[0]-a[0])*swing));
  }
  for (const piece of state.pieces) points.push(...footprintOutlines(piece).flat());
  const xs=points.map(p=>p[0]), ys=points.map(p=>p[1]);
  const w=Math.max(80,Math.max(...xs)-Math.min(...xs)+48);
  const h=Math.max(80,Math.max(...ys)-Math.min(...ys)+48);
  const cx=(Math.max(...xs)+Math.min(...xs))/2, cy=(Math.max(...ys)+Math.min(...ys))/2;
  plan.setAttribute('viewBox',`${cx-w/2} ${cy-h/2} ${w} ${h}`);
  render();
}
function zoom(factor,anchor) {
  const {x,y,width,height} = plan.viewBox.baseVal;
  const [ax,ay]=anchor||[x+width/2,y+height/2];
  plan.setAttribute('viewBox',`${ax+(x-ax)*factor} ${ay+(y-ay)*factor} ${width*factor} ${height*factor}`);
  render();
}

function clearVignetteResults(){
  vignetteGeneration++;
  vignetteAlternatives=[];vignettePieces=[];vignetteShapeFilters.clear();
  $('vignette-results').replaceChildren();
  $('vignette-place').disabled=true;
  $('vignette-message').textContent=vignetteRegion?'Generate an arrangement for this area.':'Draw a rectangle on the plan to start.';
}
function resetVignette(){
  vignetteRegion=vignetteDrag=null;clearVignetteResults();$('vignette-panel').hidden=true;
  $('vignette-width').value='';$('vignette-depth').value='';
}
function seatingLabelOffset(piece){
  const modules=seatingModules(piece);
  const back=modules.filter(part=>Math.abs(part.y)<.01);
  if(!back.length)return {x:0,y:0};
  const left=Math.min(...back.map(part=>part.x)),right=Math.max(...back.map(part=>part.x+part.width));
  return {x:(left+right)/2-piece.width/2,y:Math.min(...back.map(part=>part.depth))/2-piece.depth/2};
}
function drawVignetteOverlay(){
  const layer=$('vignette-overlay');
  layer.replaceChildren();
  if(mode!=='vignette'||!vignetteRegion)return;
  const {x,y,width,depth}=vignetteRegion;
  layer.append(svg('rect',{x,y,width,height:depth,fill:'#dce9de','fill-opacity':'.18',stroke:'#52725e','stroke-dasharray':'3 2','stroke-width':'1'}));
  if(vignetteDrag){
    const scale=plan.getScreenCTM()?.a||1;
    const attrs={'font-size':12/scale,'text-anchor':'middle','dominant-baseline':'middle',fill:'#345442','paint-order':'stroke','stroke':'white','stroke-width':3/scale};
    layer.append(svg('text',{...attrs,x:x+width/2,y:y-10/scale},architecturalLength(width)),
      svg('text',{...attrs,x:x-12/scale,y:y+depth/2,transform:'rotate(-90 '+(x-12/scale)+' '+(y+depth/2)+')'},architecturalLength(depth)));
  }
  for(const piece of vignettePieces){
    const group=svg('g');
    for(const outline of footprintOutlines(piece))group.append(svg('polygon',{points:outline.map(p=>p.join(',')).join(' '),fill:'#bbcfbf','fill-opacity':'.85',stroke:'#52725e','stroke-width':'.75'}));
    const label=worldFootprint(piece,seatingLabelOffset(piece));
    group.append(svg('text',{x:label.x,y:label.y,class:'plan-label'},configuredProductTitle(piece)));
    layer.append(group);
  }
}
function vignetteProductLabel(piece){
  const table=piece.slot==='coffee'||piece.slot==='dining'||piece.slot?.startsWith('side')||isTable(piece);
  const shape=table?tableShapeName(piece):'';
  const dimensions=shape==='Round'?piece.width+'″ diameter':piece.width+'″ × '+piece.depth+'″';
  return [configuredProductTitle(piece),shape,dimensions].filter(Boolean).join(' · ');
}
function vignetteCatalog(){
  return $('vignette-modular').checked?[...catalog,...vignetteComponents]:catalog;
}
function loadVignetteComponents(){
  if(vignetteComponents.length)return Promise.resolve(vignetteComponents);
  if(!componentRequest)componentRequest=fetch('/vignette-components.json')
    .then(response=>{if(!response.ok)throw Error('Modular configurations unavailable.');return response.json();})
    .then(items=>{if(!Array.isArray(items)||!items.length)throw Error('Modular configurations unavailable.');vignetteComponents=items;return items;})
    .finally(()=>{componentRequest=null;});
  return componentRequest;
}
function showVignetteOptions(index=0,preserve=false){
  if(!preserve){vignettePieces=vignetteAlternatives[index];vignetteShapeFilters.clear();}
  const result=$('vignette-results');result.replaceChildren();
  const choice=document.createElement('select');
  vignetteAlternatives.forEach((pieces,i)=>choice.add(new Option((i===0?'Largest fit':'Alternative '+i)+' · '+vignetteProductLabel(pieces[0])+(pieces[0].slot==='dining'&&pieces[0].rotation%180?' · rotated':''),i)));
  choice.value=index;choice.onchange=()=>showVignetteOptions(Number(choice.value));
  const label=document.createElement('label');label.textContent='Arrangement size';label.append(choice);result.append(label);
  vignettePieces.forEach((piece,i)=>{
    const table=piece.slot==='coffee'||piece.slot==='dining'||piece.slot.startsWith('side');
    const matches=productMatches(vignettePieces,i,vignetteCatalog(),vignetteRegion,state,clearanceProfile);
    const apply=product=>{
      const replacement=substitute(vignettePieces,i,product,vignetteRegion,state,clearanceProfile);
      if(replacement){vignettePieces=replacement;showVignetteOptions(index,true);}
    };
    const field=document.createElement('div');field.className='vignette-product-choice';
    const title=document.createElement('strong');title.textContent=vignetteProductLabel(piece);field.append(title);
    const currentShape=vignetteShapeFilters.get(piece.slot)||'All shapes';
    if(table){
      const shapes=['All shapes',...new Set(matches.map(tableShapeName))];
      const shape=document.createElement('select');shape.setAttribute('aria-label',piece.name+' shape');
      shapes.forEach(value=>shape.add(new Option(value,value)));
      shape.value=shapes.includes(currentShape)?currentShape:'All shapes';
      shape.onchange=()=>{
        vignetteShapeFilters.set(piece.slot,shape.value);
        if(shape.value!=='All shapes'&&tableShapeName(piece)!==shape.value){
          const best=matches.filter(p=>tableShapeName(p)===shape.value).sort((a,b)=>b.width*b.depth-a.width*a.depth)[0];
          if(best){apply(best);return;}
        }
        showVignetteOptions(index,true);
      };
      field.append(shape);
    }
    const select=document.createElement('select');select.setAttribute('aria-label',piece.name+' product');
    select.add(new Option(piece.custom?'Keep planning footprint':'Current · '+vignetteProductLabel(piece),''));
    const filtered=table&&currentShape!=='All shapes'?matches.filter(p=>tableShapeName(p)===currentShape):matches;
    filtered.forEach((p,j)=>select.add(new Option(vignetteProductLabel(p),j)));
    if(!filtered.length&&piece.custom)select.options[0].text='No catalog match · keep footprint';
    select.onchange=()=>{if(select.value!=='')apply(filtered[Number(select.value)]);};
    field.append(select);result.append(field);
  });
  $('vignette-place').disabled=false;render();
}
$('vignette-generate').onclick=async()=>{
  if(!vignetteRegion){$('vignette-message').textContent='Draw a rectangle to choose its location.';return;}
  const width=Number($('vignette-width').value),depth=Number($('vignette-depth').value);
  if(!(width>0&&width<=2400&&depth>0&&depth<=2400))return;
  vignetteRegion={...vignetteRegion,width,depth};
  clearVignetteResults();
  const generation=vignetteGeneration;
  const furniture=$('vignette-type').value==='dining'?'dining':$('vignette-furniture').value;
  const allowModular=$('vignette-modular').checked&&['sofa','sectional'].includes(furniture);
  if(!catalog.length){$('vignette-message').textContent='Waiting for the product catalog. Please try again.';return;}
  if(allowModular){
    $('vignette-generate').disabled=true;
    $('vignette-message').textContent='Loading modular configurations…';
    try{await loadVignetteComponents();}
    catch{
      if(generation===vignetteGeneration)$('vignette-message').textContent='Modular configurations could not load. Retry, or turn off Include modular configurations to use standard products.';
      return;
    }finally{$('vignette-generate').disabled=false;}
    if(generation!==vignetteGeneration)return;
  }
  vignetteAlternatives=solveVignette({region:vignetteRegion,anchor:$('vignette-anchor').value,profile:clearanceProfile,
    type:furniture,allowModular,seatDepth:$('vignette-seat-depth').value,
    diningClearance:$('vignette-dining-clearance').checked,coffee:$('vignette-coffee').checked,chairs:$('vignette-chairs-enabled').checked?Number($('vignette-chairs').value):0,sideTables:$('vignette-sides-enabled').checked?Number($('vignette-sides').value):0},state,allowModular?vignetteCatalog():catalog);
  $('vignette-message').textContent=vignetteAlternatives.length?'Choose an arrangement and optional catalog products.':'No arrangement fits this area with the selected furniture, spacing and modeled obstacles.';
  if(vignetteAlternatives.length)showVignetteOptions();
  render();
};
function syncVignetteControls(){
  const dining=$('vignette-type').value==='dining',chairsOnly=$('vignette-furniture').value==='chairs';
  $('vignette-seating').hidden=dining;$('vignette-dining-control').hidden=!dining;
  $('vignette-depth-control').hidden=chairsOnly;
  $('vignette-modular-control').hidden=chairsOnly;
  $('vignette-anchor-control').hidden=chairsOnly;
  $('vignette-profile').disabled=!$('vignette-coffee').checked;
  $('vignette-chairs-enabled').disabled=chairsOnly;
  if(chairsOnly)$('vignette-chairs-enabled').checked=true;
  $('vignette-chairs').disabled=!$('vignette-chairs-enabled').checked;
  $('vignette-sides').disabled=!$('vignette-sides-enabled').checked;
  const select=$('vignette-chairs');
  for(const option of select.options)option.disabled=chairsOnly?option.value==='0':Number(option.value)>2;
  if(select.selectedOptions[0]?.disabled)select.value=chairsOnly?'4':'2';
}
for(const id of ['vignette-width','vignette-depth','vignette-anchor','vignette-coffee','vignette-chairs','vignette-sides','vignette-type','vignette-furniture','vignette-seat-depth','vignette-dining-clearance','vignette-chairs-enabled','vignette-sides-enabled','vignette-modular']){
  $(id).onchange=()=>{if(id==='vignette-furniture'&&$('vignette-furniture').value==='chairs')$('vignette-chairs').value='4';syncVignetteControls();clearVignetteResults();render();};
}
syncVignetteControls();
loadVignetteComponents().catch(()=>{});

$('vignette-cancel').onclick=()=>setMode('select');
$('vignette-place').onclick=()=>{
  if(!vignettePieces.length)return;
  remember();
  for(const {slot,photos,...piece} of vignettePieces){
    const id=state.next++;
    state.pieces.push({...piece,id,color:piece.color||'#afc9bb',label:String(id).padStart(2,'0')});
  }
  setMode('select');update();
};

function setMode(next) {
  if(calibration)return;
  if(next!=='vignette')resetVignette();
  else setSidePanel(null);
  mode=next;start=curveEnd=hover=null;pathBrush=null;
  $('vignette-panel').hidden=mode!=='vignette'||!vignetteRegion;
  if(mode!=='select'){selected=segment=null;clearGroup();}
  for (const button of document.querySelectorAll('[data-mode]')) {
    button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
  }
  $('wall').hidden=mode!=='draw';
  for (const tool of ['curve','opening','measure','paths']) $(tool+'-options').hidden=mode!==tool;
  status.textContent=mode==='paths'?pathPrompt():prompts[mode]||'';
  if(mode==='opening')updateOpeningFields();
  render();
}
$('wall').addEventListener('submit',event=>{
  event.preventDefault();
  const length=inches($('length').value);
  if (!(length>0 && length<=2400)) { status.textContent='Enter a wall length such as 20′, 12′ 6″, or 144 inches.';return; }
  remember();
  const [x,y]=state.cursor,[dx,dy]=vector(angle);
  const end=[x+dx*length,y+dy*length];
  state.walls.push({a:state.cursor,b:end});
  state.cursor=end;
  $('length').value='';
  status.textContent=`Added a ${length}″ wall.`;
  update();$('length').focus({preventScroll:true});
});
for (const button of document.querySelectorAll('[data-direction]')) button.onclick=()=>{
  setAngle(directions[button.dataset.direction]);$('length').focus();
};
for (const button of document.querySelectorAll('[data-mode]')) button.onclick=()=>{
  setMode(button.dataset.mode);
  if (mode==='draw') $('length').focus();
};
$('wall-dimensions').checked=showWallDimensions;
$('wall-dimensions').onchange=()=>{
  showWallDimensions=$('wall-dimensions').checked;
  try{localStorage.setItem('txtur-wall-dimensions',showWallDimensions?'on':'off');}catch{}
  render();
};
new ResizeObserver(render).observe(plan);
$('undo').onclick=()=>{if(history.length){state=history.pop();for(const piece of state.pieces)reconcileModuleDimensions(piece);clearGroup();selected=null;start=curveEnd=hover=segment=null;update();renderQueue();}};
$('fit').onclick=fit;
$('zoom-in').onclick=()=>zoom(.8);
$('zoom-out').onclick=()=>zoom(1.25);
function setAngle(value) {
  angle=normalizeAngle(value);
  $('wall-angle').value=angle;
  $('wall-dial').value=Math.floor(angle);
  render();
}
$('wall-turn').onclick=()=>{setAngle(angle+45);$('length').focus();};
$('wall-angle').onchange=()=>{if(Number.isFinite($('wall-angle').valueAsNumber))setAngle($('wall-angle').valueAsNumber);};
$('wall-dial').oninput=()=>setAngle($('wall-dial').valueAsNumber);
$('wall-angle').onkeydown=event=>{
  if(event.key!=='Enter')return;
  event.preventDefault();
  if(Number.isFinite($('wall-angle').valueAsNumber))setAngle($('wall-angle').valueAsNumber);
  $('length').focus();
};
function key(event) {
  if(!staff||gate.open||calibration)return;
  const next=event.key.replace('Arrow','').toLowerCase();
  if (!Object.hasOwn(directions,next) || !event.key.startsWith('Arrow')) return;
  if (mode==='select' && selectedPieces().length) {
    event.preventDefault();
    remember();
    const [dx,dy]=vector(directions[next]);
    for(const piece of selectedPieces()){piece.x+=dx;piece.y+=dy;}update();
  }
}
plan.addEventListener('keydown',key);
function viewportOrigin(x,y) {
  const {width,height}=plan.viewBox.baseVal;
  plan.setAttribute('viewBox',`${x} ${y} ${width} ${height}`);
  syncGridToViewport();
}
function startCanvasPan(event,clearOnClick) {
  const matrix=plan.getScreenCTM();
  if(!matrix)return;
  const {x,y}=plan.viewBox.baseVal;
  canvasPan={pointerId:event.pointerId,screenX:event.clientX,screenY:event.clientY,
    inverse:matrix.inverse(),x,y,clearOnClick,moved:false};
  plan.setPointerCapture(event.pointerId);
  plan.focus({preventScroll:true});
  event.preventDefault();
}
let pinchScale=null;
function zoomAtPointer(event,factor){
  const {width}=plan.viewBox.baseVal;
  if(!plan.getScreenCTM()||!Number.isFinite(factor)||factor<=0)return;
  zoom(Math.max(Math.min(1,12/width),Math.min(factor,Math.max(1,20000/width))),point(event));
}
function panByWheel(event) {
  if(event.ctrlKey){
    if(!event.cancelable)return;
    event.preventDefault();
    if(pinchScale===null&&!drag&&!canvasPan&&event.deltaY){
      const unit=event.deltaMode===1?16:event.deltaMode===2?plan.clientHeight:1;
      zoomAtPointer(event,Math.exp(Math.max(-1,Math.min(1,event.deltaY*unit*.01))));
    }
    return;
  }
  if(event.metaKey||drag||canvasPan||!event.cancelable)return;
  const matrix=plan.getScreenCTM();
  if(!matrix)return;
  let {deltaX,deltaY}=event;
  if(event.shiftKey&&!deltaX)[deltaX,deltaY]=[deltaY,0];
  if(!deltaX&&!deltaY)return;
  const inverse=matrix.inverse();
  const unitX=event.deltaMode===1?16:event.deltaMode===2?plan.clientWidth:1;
  const unitY=event.deltaMode===1?16:event.deltaMode===2?plan.clientHeight:1;
  const dx=deltaX*unitX,dy=deltaY*unitY;
  const {x,y}=plan.viewBox.baseVal;
  event.preventDefault();
  viewportOrigin(x+inverse.a*dx+inverse.c*dy,y+inverse.b*dx+inverse.d*dy);
}
plan.addEventListener('wheel',panByWheel,{passive:false});
plan.addEventListener('gesturestart',event=>{
  event.preventDefault();
  pinchScale=1;
},{passive:false});
plan.addEventListener('gesturechange',event=>{
  if(pinchScale===null)return;
  event.preventDefault();
  if(!Number.isFinite(event.scale)||event.scale<=0)return;
  if(!drag&&!canvasPan)zoomAtPointer(event,pinchScale/event.scale);
  pinchScale=event.scale;
},{passive:false});
plan.addEventListener('gestureend',event=>{
  if(pinchScale===null)return;
  event.preventDefault();
  pinchScale=null;
},{passive:false});
function setSpaceHeld(value) {
  spaceHeld=value;
  plan.classList.toggle('space-pan',value);
}
window.addEventListener('keyup',event=>{if(event.code==='Space')setSpaceHeld(false);});
window.addEventListener('blur',()=>{pinchScale=null;setSpaceHeld(false);});
function point(event) {
  const p=new DOMPoint(event.clientX,event.clientY).matrixTransform(plan.getScreenCTM().inverse());
  return [p.x,p.y];
}
function beginCalibration(reference) {
  calibration={reference:{...reference,hidden:false},previousView:plan.getAttribute('viewBox')};
  const {x,y,width,height}=reference;
  const padding=Math.max(width,height)*.045;
  plan.setAttribute('viewBox',`${x-padding} ${y-padding} ${width+padding*2} ${height+padding*2}`);
  $('reference-distance').value='';
  status.textContent='Click the first end of a known distance on the reference plan.';
  render();plan.focus();
}
function stageReference(image) {
  const width=360;
  beginCalibration({...image,x:0,y:0,width,height:width*image.pixelsHigh/image.pixelsWide});
}
function cancelCalibration() {
  if(!calibration)return;
  plan.setAttribute('viewBox',calibration.previousView);
  calibration=null;
  status.textContent=prompts[mode];
  render();plan.focus();
}
$('reference-cancel').onclick=cancelCalibration;
$('reference-scale').onsubmit=event=>{
  event.preventDefault();
  if(!calibration?.second)return;
  const {reference,first,second}=calibration;
  const known=inches($('reference-distance').value);
  if(calibration.verify){
    if(!Number.isFinite(known)||known<=0){status.textContent='Enter a valid known distance.';return;}
    remember();state.reference.verification={known,measured:distance(first,second)};cancelCalibration();update();return;
  }
  const scaled=calibrateReference(reference,first,second,known);
  if(!scaled){status.textContent='Enter a valid distance such as 36″ or 3 ft.';return;}
  remember();state.reference={...scaled,knownDistance:known};delete state.reference.verification;calibration=null;
  setMode('select');
  update();fit();
  status.textContent='Reference plan is scaled. Draw walls or place furniture on top.';
  plan.focus();
};
$('reference-calibrate').onclick=()=>{if(state.reference&&!state.reference.locked)beginCalibration(state.reference);};
$('reference-check').onclick=()=>{if(state.reference){beginCalibration(state.reference);calibration.verify=true;status.textContent='Mark a second known distance to verify the scale.';}};
$('reference-lock').onchange=()=>{remember();state.reference.locked=$('reference-lock').checked;update();};
$('reference-visible').onchange=()=>{
  remember();state.reference.hidden=!$('reference-visible').checked;update();
};
$('reference-remove').onclick=()=>{
  if(state.reference?.locked)return;
  remember();delete state.reference;update();fit();
};
$('reference-import').onclick=()=>{
  if(calibration||state.reference?.locked)return;
  const input=document.createElement('input');
  input.type='file';input.accept='.jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf';
  const label=document.createElement('label');label.append('JPEG, PNG, WebP, or PDF',input);
  const help=document.createElement('p');
  help.textContent='Use a straight-on photo or a plan drawing with a known dimension.';
  const statusNode=document.createElement('p');statusNode.setAttribute('role','status');
  showDialog(state.reference?'Replace Reference Plan':'Import Floor Plan File',help,label,statusNode);
  input.onchange=async()=>{
    const file=input.files[0];
    if(!file)return;
    if(file.size>32000000){statusNode.textContent='Choose a file under 32 MB.';return;}
    input.disabled=true;statusNode.textContent='Opening reference plan…';
    let documentPdf;
    try{
      if(file.type==='application/pdf'||/\.pdf$/i.test(file.name)){
        documentPdf=await openReferencePdf(file);
        if(documentPdf.numPages>1&&dialog.open&&input.isConnected){
          const pdf=documentPdf;
          let rendering=false,closed=false;
          const release=()=>{
            if(!closed){closed=true;return pdf.destroy();}
          };
          fieldForm('Choose PDF Page',`Page 1–${pdf.numPages}`,
            {type:'number',min:'1',max:String(pdf.numPages),value:'1',required:''},'Use Page',async page=>{
              rendering=true;
              const picker=content.firstElementChild;
              try{
                const image=await pdfReference(pdf,Number(page));
                if(dialog.open&&picker.isConnected){dialog.close();stageReference(image);}
              } finally {rendering=false;if(!dialog.open||!picker.isConnected)await release();}
            });
          dialog.addEventListener('close',()=>{if(!rendering)void release();},{once:true});
          documentPdf=null;
          return;
        }
      }
      const image=documentPdf?await pdfReference(documentPdf,1):await rasterReference(file);
      if(dialog.open&&input.isConnected){dialog.close();stageReference(image);}
    }catch{
      statusNode.textContent='This file could not be opened. Try an unlocked PDF or a JPEG, PNG, or WebP.';
    }finally{
      input.disabled=false;
      if(documentPdf)await documentPdf.destroy();
    }
  };
};
function selectedPoint(event) {
  const at=point(event);
  if (mode==='measure' && !$('free-measure').checked) {
    return nearestPoint(at,state.pieces.flatMap(footprintPoints),snapRadius());
  }
  const rounded=at.map(value=>Math.round(value*2)/2);
  return mode==='measure' ? rounded : nearestPoint(at,endpoints(),snapRadius()) || rounded;
}
function finishWall(b,bow=0) {
  remember();
  const a=start;
  const existing=state.walls.findIndex(wall=>
    (distance(wall.a,a)<1e-6 && distance(wall.b,b)<1e-6) ||
    (distance(wall.a,b)<1e-6 && distance(wall.b,a)<1e-6));
  const wall=bow ? {a,b,bow} : {a,b};
  if (existing>=0) state.walls[existing]=wall;
  else state.walls.push(wall);
  state.cursor=b;start=curveEnd=hover=null;
  status.textContent=bow?'Curved wall added.':`Connected ${Number(distance(a,b).toFixed(1))}″.`;
  update();
}
function updateBow() {
  const bow=Number($('bow').value);
  $('bow-value').value=bow===0?'Straight':Math.abs(bow)===100?'Semicircle':`${Math.abs(bow)}% of semicircle bow`;
  render();
}
$('bow').oninput=updateBow;
$('apply-curve').onclick=()=>{if(start && curveEnd)finishWall(curveEnd,Number($('bow').value));};
$('free-measure').onchange=()=>{start=hover=null;status.textContent=$('free-measure').checked
  ? 'Click any two points to measure.' : prompts.measure;render();};
function radioValue(name) { return document.querySelector(`input[name="${name}"]:checked`).value; }
const elementDefaults={
  stairs:{name:'Stairs',shape:'rectangle',width:36,depth:96,color:'#d2dbd2'},
  column:{name:'Column',shape:'circle',width:12,depth:12,color:'#d6dcd7'},
  light:{name:'Light Fixture',shape:'circle',width:24,depth:24,color:'#eed16e'},
};
function elementTypeIsBasic(piece){return Boolean(piece.elementType);}
function updateElementDimensions(){
  const type=radioValue('opening-type');
  const shape=type==='stairs'?'rectangle':$('element-shape').value;
  $('element-shape-label').hidden=type==='stairs';
  $('element-width-name').textContent=shape==='circle'?'Diameter (in)':'Width (in)';
  $('element-depth-name').textContent=type==='stairs'?'Length (in)':'Depth (in)';
  $('element-depth-label').hidden=shape==='circle';
}
function updateOpeningFields(){
  const type=radioValue('opening-type'),fixed=elementDefaults[type],door=type==='door';
  $('element-footprint').hidden=!fixed;
  $('door-width-label').hidden=!door;
  $('opening-at-end').hidden=Boolean(fixed);
  $('opening-width-label').hidden=Boolean(fixed)||(door && radioValue('door-width')!=='custom');
  if(fixed){
    if($('element-footprint').dataset.type!==type){
      $('element-footprint').dataset.type=type;
      $('element-shape').value=fixed.shape;
      $('element-width').value=fixed.width;
      $('element-depth').value=fixed.depth;
    }
    updateElementDimensions();
  }else if(!$('opening-width-label').hidden&&!$('opening-width').value.trim())$('opening-width').value=door?'36″':'60″';
  if(mode==='opening')status.textContent=fixed?`Choose Add or click the plan to place the ${fixed.name.toLowerCase()}.`:prompts.opening;
}
$('element-shape').onchange=updateElementDimensions;
for(const control of document.querySelectorAll('input[name="opening-type"]')){
  control.onchange=()=>{$('opening-width').value='';updateOpeningFields();};
}
for(const control of document.querySelectorAll('input[name="door-width"]'))control.onchange=updateOpeningFields;
function addElementAt(type,at){
  const defaults=elementDefaults[type];
  const shape=type==='stairs'?'rectangle':$('element-shape').value;
  const width=inches($('element-width').value);
  const depth=shape==='circle'?width:inches($('element-depth').value);
  if(![width,depth].every(value=>value>0&&value<=1200)){
    status.textContent='Enter valid element dimensions.';return;
  }
  addToPlan({name:defaults.name,elementType:type,color:defaults.color,...customFootprint(shape,width,depth)},at);
}
function openingWidth() {
  const width=inches($('opening-width-label').hidden ? radioValue('door-width') : $('opening-width').value);
  if (!(width>0 && width<=2400)) { status.textContent='Enter a valid opening width.';return; }
  return width;
}
function insertOpening(a,b,width) {
  state.openings.push({a,b,type:radioValue('opening-type')});
  state.cursor=b;
  status.textContent=`Added a ${width}″ ${radioValue('opening-type')}. Click either end in Draw Walls to continue.`;
  update();fit();
}
$('opening-at-end').onclick=()=>{
  const width=openingWidth();
  if (!width) return;
  remember();
  const a=state.cursor,[dx,dy]=vector(angle);
  insertOpening(a,offset(a,dx*width,dy*width),width);
};
$('opening-options').addEventListener('submit',event=>{
  event.preventDefault();
  const type=radioValue('opening-type');
  if(elementDefaults[type]){
    addElementAt(type);
    return;
  }
  const width=openingWidth();
  if(!width)return;
  const viewport=plan.viewBox.baseVal;
  const x=viewport.x+viewport.width/2,y=viewport.y+viewport.height/2;
  remember();
  state.openings.push({a:[x-width/2,y],b:[x+width/2,y],type,freestanding:true});
  selected=null;
  segment={kind:'openings',index:state.openings.length-1};
  setMode('select');
  status.textContent='Drag the opening to position it.';
  update();plan.focus();
});
function placeOpening(at) {
  const width=openingWidth();
  if (!width) return;
  const placement=fitOpening(at,state.walls,width,snapRadius());
  if (!placement) { status.textContent='Choose a straight wall long enough for this opening, or use Add at Wall End.';return; }
  remember();
  const {index,a,b}=placement,wall=state.walls[index];
  const remaining=[{a:wall.a,b:a},{a:b,b:wall.b}].filter(part=>distance(part.a,part.b)>1e-6);
  state.walls.splice(index,1,...remaining);
  const [dx,dy]=[b[0]-a[0],b[1]-a[1]];
  angle=normalizeAngle(Math.atan2(dy,dx)*180/Math.PI);
  setAngle(angle);
  insertOpening(a,b,width);
}
plan.addEventListener('pointerdown',event=>{
  if(event.button!==0||canvasPan||drag)return;
  if(spaceHeld){startCanvasPan(event,false);return;}
  if(calibration){
    const at=point(event);
    const {x,y,width,height}=calibration.reference;
    if(at[0]<x||at[0]>x+width||at[1]<y||at[1]>y+height)return;
    if(!calibration.first||calibration.second){
      calibration.first=at;calibration.second=null;
      status.textContent='Click the other end of the same known distance.';
    }else if(distance(calibration.first,at)>0){
      calibration.second=at;
      status.textContent='Enter the real distance between the two points.';
    }
    calibration.preview=null;
    render();
    if(calibration.second)$('reference-distance').focus();
    return;
  }
  if(mode==='vignette'){
    vignetteDrag={origin:point(event),pointerId:event.pointerId};
    plan.setPointerCapture(event.pointerId);clearVignetteResults();return;
  }
  const hit=event.target.closest('[data-piece]');
  if (mode==='select' && hit) {
    const id=Number(hit.dataset.piece);
    if(event.shiftKey){
      const ids=selectedPieces().map(p=>p.id);
      selectPieces(ids.includes(id)?ids.filter(value=>value!==id):[...ids,id]);
      plan.focus();render();return;
    }
    if(!groupSelected.has(id))selectPieces([id]);
    const origin=point(event);
    if(groupSelected.size)drag={group:selectedPieces().map(p=>({id:p.id,x:p.x,y:p.y})),origin,moved:false};
    else{const piece=activePiece();drag={x:origin[0]-piece.x,y:origin[1]-piece.y,moved:false};}

    plan.setPointerCapture(event.pointerId);
    plan.focus();render();
  } else if(mode==='select'){
    const hitSegment=event.target.closest('[data-segment]');
    if(!hitSegment){
      const origin=point(event);
      marquee={origin,end:origin,pointerId:event.pointerId,base:event.shiftKey?selectedPieces().map(p=>p.id):[]};
      plan.setPointerCapture(event.pointerId);plan.focus({preventScroll:true});event.preventDefault();return;
    }
    clearGroup();selected=null;
    segment={kind:hitSegment.dataset.segment,index:Number(hitSegment.dataset.index)};
    const opening=segment?.kind==='openings' && state.openings[segment.index];
    if(opening?.freestanding){
      drag={opening,origin:point(event),a:opening.a,b:opening.b,moved:false};
      plan.setPointerCapture(event.pointerId);
    }
    render();plan.focus();
  } else if(mode==='opening') {
    const type=radioValue('opening-type');
    if(elementDefaults[type])addElementAt(type,point(event));
    else placeOpening(point(event));
  } else if(mode==='draw') {
    remember();state.cursor=selectedPoint(event);
    status.textContent=`Wall start set. Choose a direction and length.`;
    update();$('length').focus();
  } else if(mode==='paths'){
    const width=pathWidth();
    if(!width){status.textContent='Enter a valid clear width before drawing a path.';return;}
    const matrix=plan.getScreenCTM();
    if(!matrix)return;
    pathBrush={pointerId:event.pointerId,width,scale:Math.hypot(matrix.a,matrix.b),straight:radioValue('path-style')==='straight',points:[point(event)]};
    plan.setPointerCapture(event.pointerId);
    plan.focus({preventScroll:true});
    event.preventDefault();
  } else if(['measure','curve','connect'].includes(mode)) {
    const p=selectedPoint(event);
    if(!p){status.textContent='Choose a highlighted furniture point, or turn on Free Measure.';return;}
    if(!start || curveEnd){start=p;curveEnd=null;status.textContent='Choose the second point.';render();return;}
    if(distance(start,p)<1e-6) return;
    if(mode==='connect') finishWall(p);
    if(mode==='curve'){curveEnd=p;status.textContent='Adjust the bow and choose Apply Curve.';render();}
    if(mode==='measure'){
      remember();state.measures.push({a:start,b:p});start=hover=null;
      status.textContent=prompts.measure;update();
    }
  }
});
plan.addEventListener('pointermove',event=>{
  if(marquee?.pointerId===event.pointerId){marquee.end=point(event);render();return;}
  if(drag?.group){
    const [x,y]=point(event),dx=Math.round(x-drag.origin[0]),dy=Math.round(y-drag.origin[1]);
    if(!drag.moved){if(!dx&&!dy)return;remember();drag.moved=true;}
    for(const origin of drag.group){const piece=state.pieces.find(p=>p.id===origin.id);if(piece){piece.x=origin.x+dx;piece.y=origin.y+dy;}}
    render();return;
  }
  if(vignetteDrag?.pointerId===event.pointerId){
    const [x,y]=point(event),[a,b]=vignetteDrag.origin;
    vignetteRegion={x:Math.min(x,a),y:Math.min(y,b),width:Math.round(Math.abs(x-a)),depth:Math.round(Math.abs(y-b))};
    $('vignette-width').value=vignetteRegion.width;$('vignette-depth').value=vignetteRegion.depth;render();return;
  }
  if(canvasPan){
    if(event.pointerId!==canvasPan.pointerId)return;
    const {screenX,screenY,inverse,x,y}=canvasPan;
    const dx=event.clientX-screenX,dy=event.clientY-screenY;
    if(!canvasPan.moved&&Math.hypot(dx,dy)<3)return;
    canvasPan.moved=true;
    plan.classList.add('canvas-panning');
    viewportOrigin(x-inverse.a*dx-inverse.c*dy,y-inverse.b*dx-inverse.d*dy);
    return;
  }
  if(calibration){
    if(calibration.first&&!calibration.second){calibration.preview=point(event);render();}
    return;
  }
  if(drag?.opening){
    const [x,y]=point(event);
    const dx=Math.round(x-drag.origin[0]),dy=Math.round(y-drag.origin[1]);
    if(!drag.moved){
      if(!dx&&!dy)return;
      remember();drag.moved=true;
    }
    drag.opening.a=offset(drag.a,dx,dy);
    drag.opening.b=offset(drag.b,dx,dy);
    render();
  } else if(drag){
    const [x,y]=point(event),piece=activePiece();
    const next=[Math.round(x-drag.x),Math.round(y-drag.y)];
    if(next[0]===piece.x && next[1]===piece.y) return;
    if(!drag.moved){remember();drag.moved=true;}
    [piece.x,piece.y]=next;
    render();
  } else if(pathBrush?.pointerId===event.pointerId){
    const next=point(event);
    if(pathBrush.straight){
      pathBrush.points[1]=next;
      render();
    }else if(distance(pathBrush.points.at(-1),next)>=2/pathBrush.scale){
      pathBrush.points.push(next);render();
    }
  } else if(start&&!curveEnd){
    hover=selectedPoint(event);render();
  }
});
plan.addEventListener('pointerleave',()=>{if(hover){hover=null;render();}});
for(const type of ['pointerup','pointercancel','lostpointercapture'])plan.addEventListener(type,event=>{
  if(marquee?.pointerId===event.pointerId){
    const {origin,end,base}=marquee;marquee=null;
    if(type==='pointerup'){
      const [x,y]=origin,[ex,ey]=end;
      const ids=distance(origin,end)>2?state.pieces.filter(piece=>footprintOutlines(piece).flat().every(([px,py])=>
        px>=Math.min(x,ex)&&px<=Math.max(x,ex)&&py>=Math.min(y,ey)&&py<=Math.max(y,ey))).map(p=>p.id):[];
      selectPieces([...base,...ids]);render();
    }else render();
    return;
  }
  if(vignetteDrag?.pointerId===event.pointerId){vignetteDrag=null;if(type!=='pointerup')resetVignette();else if(vignetteRegion?.width&&vignetteRegion?.depth){$('vignette-panel').hidden=false;clearVignetteResults();}render();return;}
  if(canvasPan){
    if(event.pointerId!==canvasPan.pointerId)return;
    const clear=type==='pointerup'&&canvasPan.clearOnClick&&!canvasPan.moved;
    canvasPan=null;
    plan.classList.remove('canvas-panning');
    if(clear){clearGroup();selected=segment=null;render();}
    return;
  }
  if(pathBrush?.pointerId===event.pointerId){finishPath(event);return;}
  if(drag){if(drag.moved)dirty=true;drag=null;render();save();saveMetadata();}
});
$('rotate-opening').onclick=()=>{
  const opening=segment?.kind==='openings' && state.openings[segment.index];
  if(!opening?.freestanding)return;
  const {a,b}=opening;
  const center=[(a[0]+b[0])/2,(a[1]+b[1])/2];
  const dx=(b[0]-a[0])/2,dy=(b[1]-a[1])/2;
  remember();
  opening.a=offset(center,dy,-dx);
  opening.b=offset(center,-dy,dx);
  update();
};
$('flip-door').onclick=()=>{
  const door=segment && state.openings[segment.index];
  if(segment?.kind!=='openings'||door?.type!=='door')return;
  remember();door.swing=-(door.swing||1);update();
};
$('flip-hinge').onclick=()=>{
  const door=segment && state.openings[segment.index];
  if(segment?.kind!=='openings'||door?.type!=='door')return;
  remember();door.hinge=-(door.hinge||1);update();
};
function removeSegment(){
  if(!segment)return;
  remember();state[segment.kind].splice(segment.index,1);segment=null;update();
}
$('remove-segment').onclick=removeSegment;
function removePiece() {
  const ids=new Set(selectedPieces().map(p=>p.id));
  if(!ids.size)return;
  remember();state.pieces=state.pieces.filter(p=>!ids.has(p.id));selected=null;clearGroup();update();
}
$('group-remove').onclick=removePiece;
$('group-rotate').onclick=()=>{
  const pieces=selectedPieces();
  if(pieces.length<2)return;
  remember();
  const cx=pieces.reduce((sum,p)=>sum+p.x,0)/pieces.length,cy=pieces.reduce((sum,p)=>sum+p.y,0)/pieces.length;
  const [cos,sin]=vector(45);
  for(const piece of pieces){
    const x=piece.x-cx,y=piece.y-cy;
    piece.x=cx+x*cos-y*sin;piece.y=cy+x*sin+y*cos;
    piece.rotation=normalizeAngle(piece.rotation+45);
  }
  update();
};
const toolShortcuts=new Map([...document.querySelectorAll('.toolbar [aria-keyshortcuts]')].map(control=>
  [control.getAttribute('aria-keyshortcuts').split(' ')[0].toLowerCase(),control]));
document.addEventListener('keydown',event=>{
  if(!staff || gate.open || dialog.open || $('report-dialog').open || event.altKey || event.isComposing)return;
  const editing=event.target?.closest?.('input,textarea,select,[contenteditable]');
  const key=event.key.toLowerCase();
  // Line mode owns unmodified directional keys across the workbench. Keep
  // normal arrow navigation in unrelated customer and catalog input fields.
  if(mode==='draw'&&!calibration&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&
    event.key.startsWith('Arrow')&&Object.hasOwn(directions,key.slice(5))&&
    (!editing||editing.closest('#wall'))){
    event.preventDefault();setAngle(directions[key.slice(5)]);
    $('length').focus({preventScroll:true});return;
  }
  const undo=(event.metaKey||event.ctrlKey)&&!event.shiftKey&&key==='z';
  if(!editing&&!calibration&&!event.repeat){
    const shortcut=undo?$('undo'):!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&toolShortcuts.get(key);
    if(shortcut&&!shortcut.disabled){
      event.preventDefault();
      shortcut.click();
      return;
    }
  }
  if(event.metaKey||event.ctrlKey)return;
  if(event.code==='Space'&&!event.target?.closest?.('input,textarea,select,button,a,[contenteditable]')){
    event.preventDefault();setSpaceHeld(true);return;
  }
  if(event.key==='Escape'&&calibration){cancelCalibration();return;}
  if(calibration)return;
  if(event.key==='Escape'&&mode==='select'&&(groupSelected.size||marquee)){clearGroup();selected=null;render();return;}
  if(event.key==='Escape'){
    const openPanel=['browse','queue'].find(key=>!$(key+'-panel').hidden);
    if(openPanel){
      event.preventDefault();
      setSidePanel(null);
      $(openPanel+'-toggle').focus();
      return;
    }
  }
  if(mode==='paths'&&event.key==='Escape'&&pathBrush){
    pathBrush=null;render();return;
  }
  if(event.key==='Escape' && ['draw','measure','connect','curve'].includes(mode)){
    start=curveEnd=hover=null;
    if(mode==='draw')$('length').value='';
    status.textContent=prompts[mode];render();
    return;
  }
  if(editing)return;
  if(mode!=='select'||!['Delete','Backspace'].includes(event.key))return;
  if(segment){event.preventDefault();removeSegment();}
  else if(selectedPieces().length){event.preventDefault();removePiece();}
});
$('remove').onclick=removePiece;
$('clone-piece').onclick=()=>{
  const original=activePiece();
  if(!original||original.elementType||calibration)return;
  const copy=structuredClone(original);
  const [cos,sin]=vector(copy.rotation);
  const projectedWidth=Math.abs(cos)*copy.width+Math.abs(sin)*copy.depth;
  remember();
  copy.id=state.next++;
  copy.label=String(copy.id).padStart(2,'0');
  copy.x+=Math.ceil(projectedWidth+6);
  // A copied item uses its configured unit price, without duplicating an allocated POS discount.
  delete copy.posLineCents;
  delete state.posSale;
  state.pieces.push(copy);
  selected=copy.id;
  segment=null;
  update();
  plan.focus({preventScroll:true});
};

function rotate(value) {
  if (!activePiece() || !Number.isFinite(value)) return;
  remember();
  activePiece().rotation=normalizeAngle(value);
  update();
}
$('rotate').onclick=()=>rotate(activePiece().rotation+90);
$('rotate-45').onclick=()=>rotate(activePiece().rotation+45);
$('rotation-angle').onchange=()=>rotate($('rotation-angle').valueAsNumber);
$('rotation-dial').oninput=()=>rotate($('rotation-dial').valueAsNumber);
for(const field of ['label','color']) $(field).onchange=event=>{
  remember();
  activePiece()[field]=event.target.value || String(selected).padStart(2,'0');
  update();
};
function options(id, values, all) {
  $(id).replaceChildren(new Option(all,''),...values.map(value=>new Option(value,value)));
}
const isSeat=piece=>['Sofas & Loveseats','Lounge Chairs','Sectionals'].includes(piece.category) ||
  /\b(?:sofa|loveseat|lounge chair|sectional|chaise)\b/i.test(piece.name);
const isTable=piece=>piece.category==='Tables'||/\btable\b/i.test(piece.name);
const isDiningTable=piece=>!piece.elementType&&(/dining table/i.test(piece.name)||piece.family==='Dining Tables');
const hasTableLegs=piece=>isDiningTable(piece)||(!piece.elementType&&/\bdesk\b/i.test(piece.name));
$('table-shape').onchange=()=>{
  const piece=activePiece(),shape=$('table-shape').value;
  if(!piece||piece.custom||!isTable(piece)||!['','rectangle','oval','circle','pill'].includes(shape)||
      (shape==='circle'&&piece.width!==piece.depth))return;
  remember();
  if(shape)piece.tableShape=shape;
  else delete piece.tableShape;
  update();
};
const chairOption=item=>`${item.name} · ${item.width} × ${item.depth}`;
let chairCatalog=new Map();
const chairLayouts=new WeakMap();
function chairLayout(piece){
  const chair=chairCatalog.get(piece.chairs?.style)||piece.chairs?.footprint;
  const count=Math.min(16,piece.chairs?.count||0);
  if(!chair||!count)return {chairs:[],gap:Infinity};
  const key=[placedShape(piece),piece.width,piece.depth,chair.width,chair.depth,count].join('|');
  const cached=chairLayouts.get(piece);
  if(cached?.key===key)return cached.layout;
  const layout=diningChairLayout(piece,chair,count);
  chairLayouts.set(piece,{key,layout});
  return layout;
}
function chairsFor(piece){return chairLayout(piece).chairs;}
function customFootprint(type,width,depth){
  return {width,depth:type==='circle'?width:depth,
    shape:['circle','oval'].includes(type)?'ellipse':type,footprintType:type,custom:true};
}
function updateCustomFootprint(){
  const piece=activePiece();
  if(!piece?.custom||piece.modules?.length)return;
  const type=piece.elementType==='stairs'?'rectangle':$('piece-shape').value,width=inches($('piece-width').value);
  const depth=type==='circle'?width:inches($('piece-depth').value);
  if(![width,depth].every(value=>value>0&&value<=1200)){
    status.textContent='Enter a width and depth between 0 and 1,200 inches.';
    render();return;
  }
  remember();Object.assign(piece,customFootprint(type,width,depth));update();
}
for(const id of ['piece-shape','piece-width','piece-depth'])$(id).onchange=updateCustomFootprint;
$('custom-item').onclick=()=>{
  const form=document.createElement('form');
  form.innerHTML=`
    <label>Name<input name="name" maxlength="80" required placeholder="Existing armchair"></label>
    <label>Shape<select name="shape"><option value="rectangle">Rectangle / Square</option><option value="circle">Circle</option><option value="oval">Oval</option><option value="barrel">Rounded Back</option></select></label>
    <label><span>Width</span><input name="width" required inputmode="decimal" placeholder="36″"></label>
    <label>Depth<input name="depth" required inputmode="decimal" placeholder="32″"></label>
    <p role="status"></p><button>Add to Plan</button>`;
  const {name,shape,width,depth}=form.elements;
  shape.onchange=()=>{
    const circle=shape.value==='circle';
    depth.disabled=circle;depth.closest('label').hidden=circle;
    width.previousElementSibling.textContent=circle?'Diameter':'Width';
  };
  form.onsubmit=event=>{
    event.preventDefault();
    const w=inches(width.value),d=shape.value==='circle'?w:inches(depth.value);
    if(!name.value.trim()||![w,d].every(value=>value>0&&value<=1200)){
      form.querySelector('[role="status"]').textContent='Enter a name and valid dimensions.';return;
    }
    dialog.close();addToPlan({name:name.value.trim(),...customFootprint(shape.value,w,d)});
  };
  showDialog('Add Custom Item',form);name.focus();
};
for(const [id,field] of [['coffee-clearance','coffeeClearance'],['table-clearance','tableClearance']]){
  $(id).onchange=()=>{remember();activePiece()[field]=$(id).checked;update();};
}
function saveChairs(){
  const style=$('chair-style').value;
  const count=$('chair-count').valueAsNumber;
  if(!Number.isInteger(count)||count<0||count>16)return;
  const footprint=chairCatalog.get(style);
  remember();
  activePiece().chairs=footprint ? {style,count,footprint:{name:footprint.name,width:footprint.width,depth:footprint.depth}} : null;
  update();
}
$('chair-style').onchange=()=>{
  if($('chair-style').value && Number($('chair-count').value)===0)$('chair-count').value=4;
  saveChairs();
};
$('chair-count').onchange=saveChairs;
function seatConfigurations(piece){
  if(piece.custom||piece.modules?.length||piece.requiresOriginal||!piece.route)return [];
  return catalog.filter(item=>item.route===piece.route&&
    (item.orientation||item.depthOptions));
}
function currentSeating(piece,variants=seatConfigurations(piece)){
  return variants.find(item=>item.width===piece.width&&item.depth===piece.depth&&
    (!piece.orientation||item.orientation===piece.orientation)&&
    (piece.deepSeat==null||item.deepSeat===piece.deepSeat)&&
    (piece.chaiseExtension==null||item.chaiseExtension===piece.chaiseExtension));
}
function changeSeating(options){
  const piece=activePiece();
  if(!piece)return;
  const variants=seatConfigurations(piece);
  const current=currentSeating(piece,variants);
  if(!current)return;
  const target={orientation:current.orientation,deepSeat:current.deepSeat,chaiseExtension:current.chaiseExtension,...options};
  const next=variants.find(item=>item.orientation===target.orientation&&item.deepSeat===target.deepSeat&&
    item.chaiseExtension===target.chaiseExtension);
  if(!next)return;
  remember();
  const {photos,...product}=next;
  Object.assign(piece,product);
  delete piece.presentationPhoto;
  delete piece.unitPrice;
  delete piece.posLineCents;
  delete state.posSale;
  update();
}
$('seating-orientation').onchange=()=>changeSeating({orientation:$('seating-orientation').value});
$('seating-depth').onchange=()=>changeSeating({deepSeat:$('seating-depth').value==='deep'});
$('seating-extension').onchange=()=>changeSeating({chaiseExtension:Number($('seating-extension').value)});
function updateInspector(){
  $('inspector').hidden=['selected','selected-segment','selected-group'].every(id=>$(id).hidden);
}
function setSidePanel(panel){
  if(panel&&mode==='vignette')setMode('select');
  for(const key of ['browse','queue']){
    $(key+'-panel').hidden=key!==panel;
    $(key+'-toggle').setAttribute('aria-expanded',String(key===panel));
  }
  if(panel==='browse')$('search').focus();
  if(panel==='queue')$('queue-close').focus();
}
for(const key of ['browse','queue']){
  $(key+'-toggle').onclick=()=>setSidePanel($(key+'-panel').hidden?key:null);
  $(key+'-close').onclick=()=>{
    setSidePanel(null);
    $(key+'-toggle').focus();
  };
}
function addToPlan(item,at,queueIndex){
  if(calibration){status.textContent='Finish setting the reference scale before adding furniture.';return;}
  remember();
  if(Number.isInteger(queueIndex)){
    const queued=state.queue[queueIndex];
    if(!queued)return;
    if(Number.isSafeInteger(queued.posLineCents)){
      const unitCents=Math.round(queued.posLineCents/queued.quantity);
      item={...item,posLineCents:unitCents};
      queued.posLineCents-=unitCents;
    }
    if(queued.quantity>1)queued.quantity--;
    else state.queue.splice(queueIndex,1);
  }
  const {x,y,width,height}=plan.viewBox.baseVal;
  const [px,py]=at || [x+width/2,y+height/2];
  const id=state.next++;
  const {quantity,photos,...product}=item;
  state.pieces.push({...product,id,x:Math.round(px),y:Math.round(py),label:product.elementType?'':String(id).padStart(2,'0'),rotation:0,color:product.color||'#afc9bb'});
  clearGroup();selected=id;segment=null;setMode('select');update();renderQueue();plan.focus();
}
let draggingProduct;
function dragHandle(node,item,index) {
  node.draggable=true;
  node.ondragstart=event=>{
    draggingProduct={item,index};
    event.dataTransfer.setData('text/plain',item.name);event.dataTransfer.effectAllowed='copy';
  };
  node.ondragend=()=>{draggingProduct=null;};
}
plan.addEventListener('dragover',event=>{if(draggingProduct){event.preventDefault();event.dataTransfer.dropEffect='copy';}});
plan.addEventListener('drop',event=>{
  if(!draggingProduct)return;
  event.preventDefault();
  const {item,index}=draggingProduct;
  draggingProduct=null;addToPlan(item,point(event),index);
});
function productPhotos(piece){
  if(piece.custom||piece.modules?.length||piece.requiresOriginal||piece.elementType)return [];
  const match=catalog.find(item=>(piece.route?item.route===piece.route:item.name===piece.name)&&
    item.width===piece.width&&item.depth===piece.depth&&
    (!piece.orientation||item.orientation===piece.orientation)&&(!piece.size||item.size===piece.size));
  return match?.photos||[];
}
function seatLabel(item){
  return [item.depthOptions||item.deepSeat===true?item.deepSeat?'Deep':'Standard':'',
    Number.isFinite(item.chaiseExtension)?item.chaiseExtension+'″ chaise':''].filter(Boolean).join(' · ');
}
function productRow(item){
  const row=document.createElement('article'),title=document.createElement('strong'),meta=document.createElement('small');
  row.className='catalog-item';
  title.textContent=item.quantity>1?`${configuredProductTitle(item)} · Qty ${item.quantity}`:configuredProductTitle(item);
  meta.textContent=item.width?[item.depthOptions?'':item.size,seatLabel(item),item.orientation,`${item.width}″ W × ${item.depth}″ D`].filter(Boolean).join(' · '):'Footprint unavailable';
  const actions=document.createElement('div');actions.className='catalog-actions';
  const image=photoImage((item.photos||productPhotos(item))[0]);
  image.loading='lazy';
  row.append(image,title,meta,actions);
  return {row,actions};
}
function renderQueue(){
  $('queue-toggle').textContent=state.queue.length ? `Placement Queue (${state.queue.reduce((sum,item)=>sum+item.quantity,0)})` : 'Placement Queue';
  $('queue-results').replaceChildren(...state.queue.map((item,index)=>{
    const {row,actions}=productRow(item);
    if(item.width){
      actions.append(button('Place',()=>addToPlan(item,null,index)));
      dragHandle(row,item,index);
    }
    actions.append(button('Remove',()=>{remember();state.queue.splice(index,1);update();renderQueue();}));
    return row;
  }));
  if(!state.queue.length)$('queue-results').textContent='Browse products or import furniture from Spec.';
}
function renderCatalog() {
  const words=$('search').value.toLowerCase().replace(/['′″]/g,'').split(/\s+/).filter(Boolean);
  const category=$('category').value,family=$('family').value;
  const matches=catalog.filter(item=>(!category||category===item.category)&&(!family||family===item.family)&&
    words.every(word=>`${configuredProductTitle(item)} ${item.size} ${item.orientation||''} ${seatLabel(item)}`.toLowerCase().replace(/['′″]/g,'').includes(word)));
  $('results').replaceChildren(...matches.map(item=>{
    const {row,actions}=productRow(item);
    const place=button('Place',()=>addToPlan(item));
    place.setAttribute('aria-label',`Place ${configuredProductTitle(item)}`);
    const queue=button('Queue',()=>{
      remember();
      const existing=state.queue.find(entry=>!entry.modules&&entry.name===item.name&&entry.size===item.size&&entry.width===item.width&&entry.depth===item.depth&&
        entry.orientation===item.orientation&&entry.deepSeat===item.deepSeat&&entry.chaiseExtension===item.chaiseExtension);
      if(existing)existing.quantity++;
      else {
        const {photos,...product}=item;
        state.queue.push({...product,quantity:1});
      }
      update();renderQueue();
    });
    queue.setAttribute('aria-label',`Queue ${configuredProductTitle(item)}`);
    actions.append(place,queue);
    dragHandle(row,item);
    return row;
  }));
  if (!matches.length) $('results').textContent='No matching products.';
}
$('category').onchange=()=>{
  options('family',[...new Set(catalog.filter(item=>item.category===$('category').value).map(item=>item.family))],'All families');
  renderCatalog();
};
$('family').onchange=renderCatalog;
$('search').oninput=renderCatalog;
try {
  const response=await fetch('/catalog.json');
  if(!response.ok) throw Error('Catalog unavailable');
  catalog=await response.json();
  for(const piece of [...state.pieces,...state.queue]){
    if(piece.custom||piece.modules||!piece.width)continue;
    const matches=catalog.filter(item=>item.name===piece.name&&item.width===piece.width&&item.depth===piece.depth&&
      (item.size||'').toLowerCase()===(piece.size||'').toLowerCase()&&
      (!piece.route||item.route===piece.route)&&(!piece.orientation||item.orientation===piece.orientation)&&
      (piece.deepSeat==null||item.deepSeat===piece.deepSeat)&&
      (piece.chaiseExtension==null||item.chaiseExtension===piece.chaiseExtension));
    // Catalog placements saved before the Deep selector were necessarily Standard.
    // Imported POS drafts carry their actual depth flag from the original configuration.
    const compatible=piece.route&&piece.deepSeat==null&&matches.some(item=>item.deepSeat===false)
      ? matches.filter(item=>item.deepSeat===false):matches;
    const match=compatible.length===1&&compatible[0];
    if(match){
      piece.shape=match.shape;
      piece.startingPrice=match.startingPrice;
      piece.route=match.route;
      if(match.depthOptions){
        piece.depthOptions=true;
        piece.deepSeat=match.deepSeat;
        piece.chaiseExtension=match.chaiseExtension;
      }
    }
  }
  save();
  chairCatalog=new Map(catalog.filter(item=>item.category==='Dining Chairs').map(item=>[chairOption(item),item]));
  options('chair-style',[...chairCatalog.keys()],'Choose a dining chair');
  options('category',[...new Set(catalog.map(item=>item.category))],'All categories');
  options('family',[],'All families');
  renderCatalog();renderQueue();render();
} catch { $('results').textContent='The catalog could not load. Refresh to try again.'; }
$('print').onclick=()=>{
  state.report??={lines:{},extras:[],includeItems:true};
  const report=state.report;report.views=workbook.views;
  openReport({report,plan,drawing,pieces:()=>state.pieces.filter(piece=>!piece.elementType),details:metadata,fit,
    layouts:()=>workbook.tabs,activeLayout:()=>activeLayout(workbook),
    selectLayout:id=>{selectLayout(id);state.report??={lines:{},extras:[],includeItems:true};state.report.views=workbook.views;return state.report;},
    layoutBasis:tab=>layoutBasis(workbook,state,tab),
    checkpoint:()=>{checkpointLayouts(workbook,state);renderLayoutTabs();},
    save:()=>{dirty=true;save();saveMetadata();},chairsFor,productPhotos,staffName:staff?.name,
    chairPhotos:piece=>chairCatalog.get(piece.chairs?.style)?.photos||[],
    catalogPrice:piece=>!piece.custom && !piece.modules && !piece.requiresOriginal ? (piece.startingPrice ?? catalog.find(item=>
      item.name===piece.name && item.width===piece.width && item.depth===piece.depth &&
      (!piece.size || item.size===piece.size))?.startingPrice) : undefined,
    chairName:piece=>chairCatalog.get(piece.chairs?.style)?.name || piece.chairs?.footprint?.name || piece.chairs?.style,
    chairPrice:piece=>chairCatalog.get(piece.chairs?.style)?.startingPrice,
  });
};
for(const control of document.querySelectorAll('[name="path-width"],[name="path-style"]'))control.onchange=updatePathControls;
$('path-custom-width').oninput=updatePathControls;
updatePathControls();
updateBow();
updateOpeningFields();
renderQueue();renderLayoutTabs();
setMode('draw');
updateProjectContext();
if(session)api('status').then(result=>setStaff(result.staff,session,result.specUrl)).catch(()=>setStaff(null));
if(state.walls.length||state.pieces.length||state.openings.length||state.paths.length||state.reference) fit();
