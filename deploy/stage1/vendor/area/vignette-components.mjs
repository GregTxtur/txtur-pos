import {readFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const config=process.argv[2];
const {assembleLinear,runLimit}=await import(pathToFileURL(resolve(config,'linear-sofa.mjs')));
const {assemble}=await import(pathToFileURL(resolve(config,'sectional-engine.mjs')));
const {fitBlockSectional}=await import(pathToFileURL(resolve(config,'sectional-block.mjs')));
const catalog=JSON.parse(readFileSync(0,'utf8'));
const items=[];
function add(family,depth,result,sectional=false){
  items.push({name:family+(sectional?' Modular Sectional':' Modular Sofa'),
    category:sectional?'Sectionals':'Sofas & Loveseats',family,
    width:result.width,depth:result.totalDepth,deepSeat:family!=='Block'&&depth===40,
    bodyDepth:depth,shape:'rectangle',custom:true,modular:true,requiresOriginal:true,
    size:sectional?result.width+'″ × '+result.totalDepth+'″ modular':result.width+'″ modular',
    modules:result.modules});
}
const runSeats=count=>Array.from({length:Math.ceil(count/3)},(_,i)=>Math.min(3,count-i*3));
for(const family of ['Shelter','Sleek','Sway','Roll','Block']){
  const block=family==='Block';
  const bays=block?[32,40]:[25,29];
  for(const depth of block?[40]:[36,40]){
    for(const bay of bays){
      for(let count=2;count<=(block?7:8);count++){
        try{
          add(family,depth,assembleLinear(catalog,{block,family,depth,linear:{bay,count,chaise:'',extension:24}}));
        }catch{}
      }
    }
    // Enumerate the real component widths up to the same run limit as Spec.
    // The separate run widths may differ, just as in Spec's builder.
    for(const backBay of bays)for(const rightBay of bays){
      const limit=runLimit(catalog,{block,family});
      for(let back=1;back<=Math.ceil(limit/backBay);back++)for(let right=1;right<=Math.ceil(limit/rightBay);right++){
        const options={shape:'L',family,depth,corner:'tight',mirrored:false,mixWidths:backBay!==rightBay,
          runs:[{bay:backBay,seats:runSeats(back),chaise:0},{bay:rightBay,seats:runSeats(right),chaise:0}],enforceRunLimit:true};
        try{
          if(block){
            const width=48+back*backBay,returnDepth=48+right*rightBay;
            if(width>limit||returnDepth>limit)continue;
            const {result}=fitBlockSectional(catalog,options,{width,right:returnDepth},'under');
            add(family,depth,result,true);
          }else add(family,depth,assemble(catalog,options),true);
        }catch{}
      }
    }
  }
}
const seen=new Set();
process.stdout.write(JSON.stringify(items.filter(item=>{
  const key=JSON.stringify([item.name,item.width,item.depth,item.deepSeat,item.modules]);
  if(seen.has(key))return false;
  seen.add(key);return true;
})));
