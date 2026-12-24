window.TXTURDrawingSnapshot = function (svg) {
  if(!svg) return undefined;
  const copy=svg.cloneNode(true);
  const paint=document.createElementNS('http://www.w3.org/2000/svg','style');
  paint.textContent=`
    .unit{fill:#e7efe9;stroke:#3d4643;stroke-width:1.25;vector-effect:non-scaling-stroke}
    .corner{fill:#d6ded7}.arm{fill:#b5cdc2}
    .seam,.dimension-line{fill:none;stroke:#53615b;stroke-width:1;vector-effect:non-scaling-stroke}
    .seam{opacity:.65}.arc-center-seam{opacity:.9}
    .dimension-text{fill:#3d4643;font:650 var(--dimension-font) system-ui,sans-serif}
    .dimension-secondary{fill:#53615b;font-size:calc(var(--dimension-font)*.75);font-weight:500}
  `;
  copy.prepend(paint);
  // Use the geometry's viewBox to keep the same proportions in print and PNG.
  const {width,height}=svg.viewBox.baseVal;
  copy.setAttribute('width',String(width));
  copy.setAttribute('height',String(height));
  return new XMLSerializer().serializeToString(copy);
};

function txturDrawingSource(line) {
  const svg=line.customDrawing;
  return typeof svg==='string'&&svg.startsWith('<svg')&&svg.length<=40000
    ? 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg) : null;
}

window.TXTURDownloadDrawing = async function (line,index) {
  const source=txturDrawingSource(line);
  if(!source) throw Error('No drawing is saved for this item.');
  const image=new Image();
  image.src=source;
  await image.decode();
  const canvas=document.createElement('canvas');
  const scale=1600/Math.max(image.naturalWidth,image.naturalHeight);
  canvas.width=Math.round(image.naturalWidth*scale);
  canvas.height=Math.round(image.naturalHeight*scale);
  const context=canvas.getContext('2d');
  context.fillStyle='#fff';
  context.fillRect(0,0,canvas.width,canvas.height);
  context.drawImage(image,0,0,canvas.width,canvas.height);
  const link=document.createElement('a');
  link.href=canvas.toDataURL('image/png');
  const kind=line.consoleBuild?'bridge-console':'sectional-or-sofa';
  link.download=`TXTUR-${kind}-drawing-${index+1}.png`;
  link.click();
};

const txturQuoteLibraries = new Map();
function txturQuoteSwatch(folder, name) {
  if (!txturQuoteLibraries.has(folder)) {
    txturQuoteLibraries.set(folder,fetch('/configurator/' + ({leathers:'leathers',carroll:'carroll-swatches',burch:'burch-swatches'}[folder] || 'swatches') + '.json')
      .then(response => response.ok ? response.json() : []).catch(()=>[]));
  }
  return txturQuoteLibraries.get(folder).then(samples => samples.find(sample =>
    [sample.pattern,sample.color].filter(Boolean).join(' · ').toLowerCase() === name.toLowerCase()));
}

window.TXTURQuoteVisuals = function (line) {
  const visuals = document.createElement('div');
  visuals.className = 'staff-quote-visuals';
  function addIcon(drawing,label) {
    const figure = document.createElement('figure');
    const caption = document.createElement('figcaption');
    caption.textContent = label;
    drawing.setAttribute('aria-hidden','true');
    figure.append(drawing,caption);
    visuals.append(figure);
    return figure;
  }
  function addImage(source,label,kind) {
    if (!source) return;
    let url;
    try { url = new URL(source,location.href); } catch { return; }
    if (url.origin !== location.origin || !['http:','https:'].includes(url.protocol)) return;
    const figure = document.createElement('figure');
    figure.className = kind;
    const image = new Image();
    image.src = url.href;
    image.alt = '';
    image.addEventListener('error',()=>{
      if (figure.querySelector('.txtur-leg-drawing')) image.remove();
      else figure.remove();
    },{once:true});
    const caption = document.createElement('figcaption');
    caption.textContent = label;
    figure.append(image,caption);
    visuals.append(figure);
    return figure;
  }
  const customSource=txturDrawingSource(line);
  if(customSource) {
    const image=new Image();
    image.alt='Configured product drawing';
    image.src=customSource;
    addIcon(image,'Configured drawing').className='staff-quote-photo';
    image.removeAttribute('aria-hidden');
  } else addImage(line.photo,'Reference image','staff-quote-photo');
  const details = new Map(line.details || []);
  for (const [label, key, finishes] of [
    ['Kickplate','kickplate',['Silver','Brass']],
    ['Belt color','belt',['Black','Tan']],
  ]) {
    const finish = details.get(label);
    if (!finishes.includes(finish)) continue;
    const icon = document.createElement('span');
    icon.className = 'txtur-' + key + '-icon';
    icon.dataset.finish = finish.toLowerCase();
    addIcon(icon,`${finish} ${key}`);
  }
  const thumbnails = Array.isArray(line.thumbnails) ? line.thumbnails : [];
  const finishSample = thumbnails.find(thumb => thumb.label === 'Leg finish');
  const fabricSample = thumbnails.find(thumb => thumb.src && !['Leg finish','Tabletop finish'].includes(thumb.label));
  const tabletopSample = thumbnails.find(thumb => thumb.label === 'Tabletop finish');
  const sectional = line.sectional;
  const seat = details.get('Seat feel') || details.get('Seat insert') || (sectional?.insert === 'spring' ? 'Spring Core' : '');
  if (seat && /spring|foam/i.test(seat)) {
    const icon = document.createElement('span');
    icon.className = 'txtur-insert ' + (/spring/i.test(seat) ? 'spring' : 'foam');
    for (let i=0; i<3; i++) icon.append(document.createElement('i'));
    addIcon(icon,'Seat insert');
  }
  const shape = details.get('Leg shape') || details.get('Leg style') || sectional?.leg;
  const wood = details.get('Wood species') || details.get('Wood') || sectional?.wood;
  const finish = details.get('Tabletop varnish') || details.get('Finish') || sectional?.finish || 'Clear Coat';
  const tabletopMaterial = details.get('Tabletop material') || (line.consoleBuild && details.get('Material'));
  let tabletopFile;
  if (tabletopMaterial) {
    tabletopFile = /LVL/i.test(tabletopMaterial) ? (finish === 'Osmo White' ? 'Osmo White LVL.JPG' : 'Osmo Clear LVL.JPG') :
      tabletopMaterial === 'German Beech' ? finish + ' Beech.JPG' :
      tabletopMaterial === 'White Oak' ? finish + ' White Oak.JPG' :
      tabletopMaterial === 'Walnut' ? 'Clear Coat Walnut.JPG' : '';
    addImage((tabletopFile && '/configurator/woods/' + encodeURIComponent(tabletopFile)) || tabletopSample?.src,
      'Tabletop finish','staff-quote-swatch');
  }
  const species = typeof wood === 'string' ? wood.replace(/^German Beech$/i,'Beech') : '';
  const woodFile = shape === 'Matte Black Steel' ? 'matte-black-steel.jpg' :
    tabletopFile && /wood/i.test(shape || '') ? tabletopFile :
    /LVL/i.test(species) ? (finish === 'Osmo White' ? 'Osmo White LVL.JPG' : 'Osmo Clear LVL.JPG') :
    species === 'Beech' ? finish + ' Beech.JPG' :
    species === 'White Oak' ? finish + ' White Oak.JPG' :
    species === 'Walnut' ? 'Clear Coat Walnut.JPG' : '';
  const woodSource = woodFile && '/configurator/woods/' + encodeURIComponent(woodFile);
  const woodFigure = addImage((tabletopMaterial && woodSource) || finishSample?.src || woodSource,
    'Leg & finish','staff-quote-swatch');
  if (shape) {
    const icon = document.createElement('span');
    icon.className = 'txtur-leg-drawing';
    icon.dataset.shape = shape;
    icon.setAttribute('aria-hidden','true');
    if (woodFigure) {
      const pair = document.createElement('div');
      pair.className = 'staff-quote-leg-pair';
      const sample = woodFigure.querySelector('img');
      woodFigure.prepend(pair);
      pair.append(icon,sample);
    } else addIcon(icon,'Leg style');
  }
  const upholstery = details.get('Upholstery') || '';
  const folder = sectional?.cover === 'carroll' || /Carroll Leather/i.test(upholstery) ? 'carroll'
    : sectional?.cover === 'burch' || /Burch Fabric/i.test(upholstery) ? 'burch'
    : sectional?.cover === 'leather' || /leather/i.test(upholstery) ? 'leathers' : 'fabrics';
  if (fabricSample) addImage(fabricSample.src,fabricSample.label,'staff-quote-swatch');
  else if (sectional?.swatchFile) {
    addImage('/configurator/' + folder + '/' + sectional.swatchFile.split('/').map(encodeURIComponent).join('/'),
      details.get('Swatch') || 'Selected upholstery','staff-quote-swatch');
  } else {
    const parts = upholstery.split(' · ');
    const name = details.get('Swatch') || (parts.length >= 3 ? parts.slice(-2).join(' · ') : '');
    if (name) txturQuoteSwatch(folder,name).then(sample => {
      if (sample) addImage('/configurator/' + folder + '/' + sample.file.split('/').map(encodeURIComponent).join('/'),name,'staff-quote-swatch');
    });
  }
  const diagram = line.diagram;
  if (diagram?.tiles?.length || diagram?.rows?.length) {
    const figure = document.createElement('figure');
    const drawing = document.createElement('div');
    drawing.setAttribute('aria-hidden','true');
    if (diagram.tiles?.length) {
      drawing.className = 'txtur-cart-plan';
      drawing.style.aspectRatio = diagram.ratio;
      for (const {arm,bounds} of diagram.tiles.slice(0,60)) {
        if (!Array.isArray(bounds) || bounds.length !== 4 || !bounds.every(Number.isFinite)) continue;
        const tile = document.createElement('span');
        if (arm) tile.className = 'arm';
        ['left','top','width','height'].forEach((side,index)=>{tile.style[side] = bounds[index] + '%';});
        drawing.append(tile);
      }
    } else {
      drawing.className = 'txtur-cart-cushions';
      for (const count of diagram.rows.slice(0,3)) {
        const row = document.createElement('div');
        for (let index=0; index<Math.min(count,12); index++) row.append(document.createElement('span'));
        drawing.append(row);
      }
    }
    const caption = document.createElement('figcaption');
    caption.textContent = 'Configuration';
    figure.append(drawing,caption);
    visuals.append(figure);
  }
  return visuals;
};

window.TXTURQuoteLine = function (line, price, {staff = false, action} = {}) {
  const row = document.createElement('li');
  row.className = 'staff-spec-line';
  const heading = document.createElement('div');
  heading.className = 'staff-spec-heading';
  const name = document.createElement('strong');
  name.textContent = line.title;
  const amount = document.createElement('span');
  amount.className = 'staff-quote-price';
  amount.textContent = price;
  if ((line.quantity ?? 1) > 1) name.append(document.createTextNode(` · Qty ${line.quantity}`));
  heading.append(name,amount);
  row.append(heading);

  const details = (line.details || []).filter(([label,value]) => value && (staff || label !== 'Item note'));
  const dimensions = details.find(([label]) => label === 'Overall dimensions' || label === 'Dimensions');
  const visuals = window.TXTURQuoteVisuals(line);
  const specs = document.createElement('dl');
  specs.className = 'staff-spec-details';
  for (const [label,value] of details) {
    if (dimensions?.[0] === label) continue;
    const detail = document.createElement('div');
    const key = document.createElement('dt');
    const description = document.createElement('dd');
    key.textContent = label;
    description.textContent = value;
    detail.append(key,description);
    specs.append(detail);
  }

  const photo = visuals.querySelector('.staff-quote-photo');
  if (photo || specs.childElementCount || dimensions) {
    const body = document.createElement('div');
    body.className = 'staff-spec-body';
    const copy = document.createElement('div');
    copy.className = 'staff-spec-copy';
    if (dimensions) {
      const size = document.createElement('p');
      size.className = 'staff-spec-dimensions';
      size.textContent = dimensions[1];
      copy.append(size);
    }
    if (specs.childElementCount) copy.append(specs);
    if (photo) body.append(photo);
    if (copy.childElementCount) body.append(copy);
    row.append(body);
  }
  row.append(visuals);
  if (action) row.append(action);
  return row;
};
