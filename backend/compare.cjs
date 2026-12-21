const fs = require('node:fs');
const {join} = require('node:path');
const {quote} = require('./pricing.js');
const {pricingSource} = require('./matrix-release.cjs');

const libraries = [
  ['fabric','Crypton Home','swatches.json','fabrics',{material:'fabric'}],
  ['burch','Burch','burch-swatches.json','burch',{material:'fabric',burchSwatch:true}],
  ['carroll','Carroll Leather','carroll-swatches.json','carroll',{material:'leather',carrollSwatch:true}],
  ['leather','Moore & Giles','leathers.json','leathers',{material:'leather'}],
];
const read = (root,name) => JSON.parse(fs.readFileSync(join(root,name),'utf8'));

function comparisonMaterials(root) {
  const ids = read(root,'material-ids.json');
  return libraries.flatMap(([key,tier,file,folder]) => read(root,file).map(swatch => ({
    id:ids[key]?.[swatch.file],library:key,tier,pattern:swatch.pattern,color:swatch.color,
    image:'/configurator/'+folder+'/'+swatch.file.split('/').map(encodeURIComponent).join('/'),
  })).filter(swatch=>swatch.id));
}
function comparisonItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 20) throw Error('Add between one and twenty products to the comparison.');
  const normalized=items.map(item=>{
    if(!item||typeof item.product!=='string'||item.product.length>100)throw Error('Choose a product from the approved Spec catalog.');
    const route=typeof item.route==='string'&&/^\/collections\/[a-z0-9-]+\/$/.test(item.route)?item.route:'';
    const materials=item.materials||[];
    if(!Array.isArray(materials)||materials.length>40||materials.some(id=>typeof id!=='string'||!/^MAT-[A-F0-9]{16}$/.test(id)))throw Error('Choose materials from the approved Spec catalog.');
    return {product:item.product,route,materials:[...new Set(materials)]};
  });
  if(new Set(normalized.map(item=>item.product)).size!==normalized.length)throw Error('Each product can appear once in a comparison.');
  return normalized;
}
function comparison(configPath, items) {
  items=comparisonItems(items);
  const source=pricingSource(configPath), pricing=source.read('matrix.json');
  const materials=comparisonMaterials(configPath), artwork=read(configPath,'phase-one-artwork.json');
  const pages=items.map(item=>{
    const product=pricing.products[item.product];
    if (!product?.fabric || product.shopHidden || product.tableVariants || product.tableSizes || product.seatStyles || product.chaiseExtensions || product.skuHold)
      throw Error('Compare currently supports standard upholstered furniture. Choose another product for this prototype.');
    const start=product.default;
    const base={...(start.layout&&{layout:start.layout}),...(start.orientation&&{orientation:start.orientation}),
      ...(!product.legs&&start.wood&&start.wood!=='N/A'&&{wood:start.wood}),
      ...(product.legs&&{legWood:'German Beech'}),depth:'standard',insert:'foam'};
    const evaluate=selection=>selection.material==='leather'&&!product.leatherQuote&&!product.leatherAvailable?null:quote(product,pricing,selection).amount;
    const tiers=libraries.map(([key,name,,,selection])=>({key,name,selection,amount:evaluate({...base,...selection})}));
    const ids=item.materials||[];
    if (!Array.isArray(ids) || ids.length>40 || ids.some(id=>!materials.some(swatch=>swatch.id===id))) throw Error('Choose materials from the approved Spec catalog.');
    const shortlist=[...new Set(ids)].map(id=>materials.find(swatch=>swatch.id===id));
    const groups=[];
    function group(label,key,choices) {
      if (choices.length<2) return;
      const entries=choices.map(([value,name])=>{
        const selections={...base,...tiers[0].selection,[key]:value};
        const quoted=quote(product,pricing,selections);
        const nominalPremium=key==='depth'?quoted.deepPremium:key==='legWood'?quoted.legPremium:undefined;
        return {name,amounts:tiers.map(tier=>evaluate({...base,...tier.selection,[key]:value})),
          ...(Number.isFinite(nominalPremium)&&{nominalPremium})};
      });
      groups.push({label,entries,included:entries.every(entry=>entry.amounts.every((amount,i)=>amount===tiers[i].amount))});
    }
    const deepQuote=quote(product,pricing,{...base,depth:'deep'});
    const deepAvailable=Number.isFinite(deepQuote.amount)&&deepQuote.variant?.deepDimensions?.depth>0;
    if(deepAvailable)group('Seat depth','depth',[['standard','Standard'],['deep','Deep']]);
    if(product.legs)group('Leg species','legWood',[['German Beech','German Beech'],['White Oak','White Oak'],['Walnut','Walnut']]);
    if(product.inserts)group('Seat feel','insert',[['foam','High-Tech Foam'],['spring','Spring Core']]);
    for(const [key,label] of [['layout','Cushion layout'],['orientation','Orientation'],['wood','Frame species']]){
      if(key==='wood'&&product.legs)continue;
      const choices=[...new Set(product.variants.map(v=>v[key]).filter(v=>v&&v!=='N/A'))];
      group(label,key,choices.map(value=>[value,key==='layout'?value.replace(' back / ',' over ').replace(' seat',''):value]));
    }
    const included=groups.filter(group=>group.included).map(group=>({label:group.label,choices:group.entries.map(entry=>entry.name)}));
    if(product.legs?.shapes?.length>1)included.push({label:'Leg shape',choices:product.legs.shapes});
    if(product.legs||product.frameWood||product.frameFinish||product.woodDetailFinish)included.push({label:'Wood finish',choices:['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout']});
    const options=groups.filter(group=>!group.included);
    // Display combinations of depth and leg species using the real engine, including rounding.
    const depth=options.find(group=>group.label==='Seat depth');
    const legs=options.find(group=>group.label==='Leg species');
    if(depth&&legs)options.push({label:'Deep + premium legs',entries:[{name:'Deep + White Oak or Walnut',amounts:tiers.map(tier=>evaluate({...base,...tier.selection,depth:'deep',legWood:'White Oak'}))}]});
    const photo=artwork[item.product]?.bySku?.[start.sku]?.primary;
    const route=artwork[item.product]?.routes?.[0] || (typeof item.route==='string'&&/^\/collections\/[a-z0-9-]+\/$/.test(item.route)?item.route:'');
    return {product:item.product,title:product.title,route,photo:photo||null,dimensions:start.dimensions,
      ...(deepAvailable&&{deepDimensions:deepQuote.variant.deepDimensions}),
      base:[start.layout?.replace(' back / ',' over ').replace(' seat',''),start.orientation,product.legs?'German Beech legs':start.wood!=='N/A'?start.wood:null,
        product.legs||product.frameWood||product.frameFinish||product.woodDetailFinish?'Clear Coat':null,
        deepAvailable?'Standard seat depth':null,product.inserts?'High-Tech Foam':null].filter(Boolean),
      tiers:tiers.map(({key,name,amount})=>({key,name,amount,materials:shortlist.filter(swatch=>swatch.library===key)})),options,included};
  });
  return {pricingVersion:source.version,pages};
}
module.exports={comparison,comparisonMaterials,comparisonItems};
