import test from 'node:test';
import assert from 'node:assert/strict';
import {openWorkbook,activeLayout,serializeWorkbook,switchLayout,duplicateLayout,removeLayout,checkpointLayouts,layoutBasis} from './layout-workbook.mjs';
import {footprintGap} from './geometry.mjs';
const rect=(x,y,extra={})=>({x,y,width:20,depth:20,rotation:0,...extra});
const fixture=()=>({walls:[{a:[0,0],b:[240,0]}],pieces:[rect(30,40)],measures:[{a:[0,0],b:[240,0]}],openings:[],paths:[],queue:[],importedDrafts:['draft'],cursor:[0,0],next:2,reference:{url:'fictional',x:0,y:0,width:240,height:180,knownDistance:240,locked:true},salesOpportunityId:'fictional',posSale:'live-link',report:{views:[{title:'Earlier shot'}],lines:{},extras:[]}});
test('legacy plan opens as layout one; independent copies, save and reopen',()=>{
  let book=openWorkbook(fixture()),state=book.state;
  const original=activeLayout(book);checkpointLayouts(book,state);
  const duplicate=duplicateLayout(book,state);state=switchLayout(book,state,duplicate.id);
  assert.equal(state.posSale,undefined);assert.equal(state.salesOpportunityId,'fictional');
  assert.equal(state.reference.knownDistance,240);assert.equal(state.reference.locked,true);
  assert.equal(layoutBasis(book,state,duplicate),layoutBasis(book,state,original));
  state.pieces[0].x=90;state.walls[0].b[0]=200;
  checkpointLayouts(book,state);state=switchLayout(book,state,original.id);
  assert.equal(state.pieces[0].x,30);assert.equal(state.walls[0].b[0],240);assert.equal(state.posSale,'live-link');
  const third=duplicateLayout(book,state);state=switchLayout(book,state,third.id);state.pieces.push(rect(120,90));
  checkpointLayouts(book,state);state.reference.width=260;checkpointLayouts(book,state);
  assert.equal(third.revision,2);assert.equal(third.revisions[0].workspace.reference.width,240);
  assert.notEqual(layoutBasis(book,state,third),layoutBasis(book,state,original));
  book=openWorkbook(JSON.parse(JSON.stringify(serializeWorkbook(book,state))));state=book.state;
  assert.equal(book.tabs.length,3);assert.equal(book.views.length,1);assert.equal(state.pieces.length,2);
  state=switchLayout(book,state,duplicate.id);assert.equal(state.pieces[0].x,90);assert.equal(state.walls[0].b[0],200);
  state=switchLayout(book,state,original.id);assert.equal(state.pieces[0].x,30);
});
test('gap uses outlines for clear, close, touching, overlapping and rotated pieces',()=>{
  assert.equal(footprintGap(rect(0,0),rect(36,0)).distance,16);
  assert.equal(footprintGap(rect(0,0),rect(50,0)).distance,30);
  assert.equal(footprintGap(rect(0,0),rect(20,0)).distance,0);
  assert.equal(footprintGap(rect(0,0),rect(19,0)).overlapping,true);
  // Corners of the square bounding boxes overlap, but circular outlines don't.
  const near=footprintGap(rect(0,0,{shape:'ellipse'}),rect(18,18,{shape:'ellipse'}));
  assert(near.distance>5&&near.distance<6);assert.equal(near.overlapping,false);
  const rotated=footprintGap(rect(0,0,{rotation:45}),rect(40,0));
  assert(Math.abs(rotated.distance-(30-Math.sqrt(200)))<1e-6);
});
test('arc footprint preserves the open inside corner',()=>{
  const arc={x:0,y:0,width:40,depth:40,rotation:0,modules:[{x:0,y:0,width:40,depth:40,cornerStyle:'arc',cornerSide:'right',bodyDepth:10}]};
  const inside=rect(-15,15,{width:5,depth:5});
  assert.equal(footprintGap(arc,inside).overlapping,false);
  assert(footprintGap(arc,inside).distance>0);
});

test('delete one layout without removing other plans or captured views',()=>{
  let book=openWorkbook(fixture()),state=book.state;
  const original=activeLayout(book),alternative=duplicateLayout(book,state);
  state=switchLayout(book,state,alternative.id);state.pieces[0].x=90;
  checkpointLayouts(book,state);book.views.push({layoutId:alternative.id,title:'Snapshot of deleted layout'});
  assert.throws(()=>removeLayout(book,alternative.id),/Select another layout/);
  state=switchLayout(book,state,original.id);removeLayout(book,alternative.id);
  assert.equal(book.tabs.length,1);assert.equal(state.pieces[0].x,30);assert.equal(book.views.length,2);
  assert.throws(()=>removeLayout(book,original.id),/at least one layout/);
  book=openWorkbook(JSON.parse(JSON.stringify(serializeWorkbook(book,state))));
  assert.equal(book.tabs.length,1);assert.equal(book.active,original.id);assert.equal(book.views[1].layoutId,alternative.id);
});
