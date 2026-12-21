// An Area workbook owns the sales association and capture tray. Each layout
// has its own editable plan, revision sequence, and unsaved undo history.
const clone=value=>structuredClone(value);

function workspace(state){
  const {layoutWorkbook,salesOpportunityId,...plan}=state;
  if(plan.report){const {views,...settings}=plan.report;plan.report=settings;}
  const copy=clone(plan);
  return copy;
}

export function openWorkbook(saved){
  const stored=saved.layoutWorkbook;
  const {layoutWorkbook,...state}=saved;
  const views=stored?.views||state.report?.views||[];
  if(state.report)delete state.report.views;
  const tabs=stored?.tabs||[{id:crypto.randomUUID(),title:'Layout 1',revision:1,revisions:[]}];
  const active=stored?.active||tabs[0].id;
  return {active,tabs,views,state};
}

export function activeLayout(book){return book.tabs.find(tab=>tab.id===book.active);}

export function serializeWorkbook(book,state){
  const tabs=book.tabs.map(tab=>{
    const {undo,...saved}=tab;
    if(tab.id===book.active)delete saved.workspace;
    return saved;
  });
  const report=state.report?{...state.report}:undefined;
  if(report)delete report.views;
  return {...state,...(report&&{report}),layoutWorkbook:{active:book.active,tabs,views:book.views}};
}

export function switchLayout(book,state,id,undo=[]){
  if(id===book.active)return state;
  const next=book.tabs.find(tab=>tab.id===id);
  if(!next?.workspace)throw Error('Layout is unavailable.');
  const current=activeLayout(book);
  current.workspace=workspace(state);current.undo=undo;
  const nextState=clone(next.workspace);
  if(state.salesOpportunityId)nextState.salesOpportunityId=state.salesOpportunityId;
  book.active=id;
  return nextState;
}

export function duplicateLayout(book,state){
  const current=activeLayout(book);
  const copy=workspace(state);
  delete copy.posSale;delete copy.posSaleRevision;
  delete copy.linkedDraft;copy.importedDrafts=[];
  let number=book.tabs.length+1;
  while(book.tabs.some(tab=>tab.title===`Layout ${number}`))number++;
  const tab={id:crypto.randomUUID(),title:`Layout ${number}`,revision:1,revisions:[],workspace:copy,basis:current.basis||current.id};
  current.basis??=current.id;
  book.tabs.push(tab);
  return tab;
}

export function removeLayout(book,id){
  if(book.tabs.length<=1)throw Error('Keep at least one layout in the workbook.');
  if(id===book.active)throw Error('Select another layout before deleting this layout.');
  book.tabs=book.tabs.filter(tab=>tab.id!==id);
}

export function checkpointLayouts(book,state){
  for(const tab of book.tabs){
    const plan=workspace(tab.id===book.active?state:tab.workspace);
    delete plan.posSale;delete plan.posSaleRevision;delete plan.report;delete plan.linkedDraft;
    const latest=tab.revisions.at(-1);
    if(latest&&JSON.stringify(latest.workspace)===JSON.stringify(plan))continue;
    if(latest)tab.revision++;
    tab.revisions.push({revision:tab.revision,workspace:clone(plan),savedAt:new Date().toISOString()});
  }
}

export function layoutBasis(book,state,tab){
  const plan=tab.id===book.active?state:tab.workspace;
  const reference=plan.reference;
  return JSON.stringify([tab.basis||tab.id,reference?.url,reference?.x,reference?.y,reference?.width,reference?.height]);
}
