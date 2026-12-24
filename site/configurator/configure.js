(async () => {
  const panel = document.querySelector('[data-config]');
  if (!panel) return;
  async function loadPricing() {
    const response = await fetch('/configurator/matrix.json?v=upholstery-quantities');
    if (!response.ok) throw new Error('Pricing data unavailable');
    return response.json();
  }
  let pricing;
  try {
    pricing = await loadPricing();
  } catch {
    try {
      pricing = await loadPricing();
    } catch {
      panel.querySelector('.txtur-note').textContent = 'Options could not load. Refresh to try again.';
      return;
    }
  }
  const artwork = await fetch('/configurator/phase-one-artwork.json?v=sleek-divided-seat')
    .then(response => response.ok ? response.json() : {})
    .catch(() => ({}));
  const {products} = pricing;
  const catalogProduct = products[panel.dataset.config];
  if (!catalogProduct || catalogProduct.shopHidden || panel.closest('[data-txtur-unavailable]')) return;
  const staffMode = document.body.hasAttribute('data-staff-register');
  const emailQuoteLine=staffMode ? window.TXTUREmailQuote?.selection(panel.dataset.productPath) : null;
  let product = catalogProduct;
  if (catalogProduct.tableVariants && (!staffMode || catalogProduct.default.leg === 'steel')) {
    const existing = catalogProduct.tableVariants.map(build => ({...build, leg:build.leg || 'wood'}));
    const alternatives = [...new Set(existing.map(build => build.size))].flatMap(size => {
      const builds = existing.filter(build => build.size === size);
      return ['wood','steel'].filter(leg => !builds.some(build => build.leg === leg))
        .map(leg => ({...builds[0], leg, sku:null}));
    });
    product = {...catalogProduct, default:{...catalogProduct.default, leg:catalogProduct.default.leg || 'wood'},
      tableVariants:[...existing,...alternatives]};
  }
  // The Shop card can show a different orderable build from the register default.
  if (!staffMode && panel.hasAttribute('data-shop-brave-seat-pair')) {
    // Both Side Chair seat SKUs have the same base price in the pricing workbook.
    const variants = product.variants.map(build => ({
      ...build,
      seatStyle: build.sku === '80174W' ? 'belted' : 'upholstered',
      price: product.price,
    }));
    product = {...product, seatStyles:true, variants,
      default:variants.find(build => build.sku === product.default.sku)};
  }
  const shopDefault = !staffMode && panel.dataset.shopDefaultSku
    ? product.variants.find(build => build.sku === panel.dataset.shopDefaultSku)
    : null;
  if (shopDefault) {
    product = {...product, default:shopDefault,
      variants:[shopDefault, ...product.variants.filter(build => build !== shopDefault)]};
  }
  const start = product.default;
  const tableMaterials = [
    ['beech','German Beech'],
    ['lvl','Beech LVL'],
    ['white-oak','White Oak'],
  ];
  const tableFamily = panel.dataset.config.match(
    /^custom-(?:beech|lvl|white-oak)-(dining-table|coffee-table|side-table|desk)$/);
  const plannerLine = staffMode ? window.TXTURCart?.plannerLine() : null;
  const tableTransfer = tableFamily ? new URLSearchParams(location.search) : null;

  const productPageControls = Boolean(panel.closest('.product') || staffMode);
  if (productPageControls) panel.classList.add('txtur-product-controls');
  const frameWood = product.frameWood || product.frameFinish || product.woodDetailFinish;
  const controls = panel.querySelector('.txtur-options');
  const price = panel.querySelector('.txtur-price');
  const note = panel.querySelector('.txtur-note');
  const staffUpholstery = staffMode && (product.fabric || product.leatherAvailable || product.leatherQuote ||
    [start, ...product.variants].some(build => build.fabricYards > 0 || build.leatherArea > 0))
    ? document.createElement('dl') : null;
  if (staffUpholstery) {
    staffUpholstery.className = 'staff-upholstery-quantities';
    staffUpholstery.setAttribute('aria-label', 'Upholstery requirements');
    staffUpholstery.innerHTML = '<div><dt>Fabric</dt><dd></dd></div><div><dt>Leather</dt><dd></dd></div>';
    price.after(staffUpholstery);
  }
  const armSwitch = document.querySelector('[data-arm-style-switch]');
  const staffDimensions = armSwitch && document.body.hasAttribute('data-staff-register')
    ? document.createElement('p') : null;
  if (staffDimensions) {
    staffDimensions.className = 'staff-live-dimensions';
    price.after(staffDimensions);
  }
  if (product.sizeLinks) {
    const sizeNav = document.createElement('p');
    sizeNav.setAttribute('aria-label','Ottoman size');
    sizeNav.append('Size: ');
    for (const [label, path] of Object.entries(product.sizeLinks)) {
      const link = document.createElement('a');
      link.textContent = label;
      if (staffMode) {
        const target = new URL(location.href);
        target.searchParams.set('product',path);
        target.hash = '';
        link.href = target.href;
      } else link.href = path;
      if (label === product.sizeLabel) link.setAttribute('aria-current','page');
      link.style.marginInlineEnd = '.75rem';
      sizeNav.append(link);
    }
    controls.before(sizeNav);
  }
  const fields = {};
  const money = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD',maximumFractionDigits:0});
  let controlGroup = controls;
  const exactMoney = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'});
  function hardwareIcon(key, finish) {
    const icon = document.createElement('span');
    icon.className = 'txtur-' + key + '-icon';
    icon.dataset.finish = finish.toLowerCase();
    icon.setAttribute('aria-hidden', 'true');
    return icon;
  }
  function toggle(key, name, choices) {
    const group = document.createElement('fieldset');
    group.className = 'txtur-toggle';
    const legend = document.createElement('legend');
    legend.textContent = name;
    const track = document.createElement('div');
    track.className = 'txtur-segment';
    if (productPageControls && ['legWood','wood'].includes(key) && choices.length === 3) {
      track.classList.add('txtur-wood-segment');
    } else if (productPageControls && choices.length === 3) {
      track.classList.add('txtur-three-segment');
    }
    for (const [index, [value, label]] of choices.entries()) {
      const item = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = 'txtur-'+key;
      input.value = value;
      if (['legWood','wood'].includes(key)) input.setAttribute('aria-label', value === 'Oak' ? 'White Oak' : value);
      input.checked = index === 0;
      item.append(input, label);
      track.append(item);
    }
    group.append(legend, track);
    group.addEventListener('change', refresh);
    controlGroup.append(group);
    fields[key] = {
      get choices() {
        return choices.filter(([value]) => Array.from(track.querySelectorAll('input'))
          .some(input => input.value === value && !input.disabled));
      },
      addEventListener: (...args) => group.addEventListener(...args),
      get value() { return group.querySelector(':checked').value; },
      get label() { return group.querySelector(':checked').parentElement.textContent; },
      set value(value) {
        const choice = Array.from(group.querySelectorAll('input')).find(input => input.value === value);
        if (choice) choice.checked = true;
      },
    };
  }
  const layoutLabel = value => {
    const seats = value.match(/^0 back \/ (\d+) seat$/);
    return seats ? `${seats[1]} Seat Cushion${seats[1] === '1' ? '' : 's'}`
      : value.replace(' back', ' Back').replace(' seat', ' Seat');
  };
  function add(key, name, choices) {
    const label = document.createElement('label');
    label.append(name);
    const select = document.createElement('select');
    for (const [value, text] of choices) select.add(new Option(text,value));
    select.addEventListener('change', refresh);
    label.append(select);
    controlGroup.append(label);
    fields[key] = select;
  }
  const variantFields = {wood:'Wood Species',layout:'Cushion Layout',orientation:'Orientation'};
  if (product.legs) delete variantFields.wood;
  if (product.seatStyles) {
    toggle('seatStyle','Seat',[['belted','Belted'],['upholstered','Upholstered']]);
    fields.seatStyle.value = start.seatStyle;
    variantFields.seatStyle = 'Seat';
  }
  for (const [key,label] of Object.entries(variantFields)) {
    if (fields[key]) continue;
    const values = [...new Set([start[key], ...product.variants.map(item => item[key])].filter(value => value && value !== 'N/A'))];
    if (key === 'layout') {
      const counts = value => value.match(/\d+/g).map(Number);
      values.sort((a,b) => {
        const [backA,seatA] = counts(a), [backB,seatB] = counts(b);
        return backB-backA || seatB-seatA;
      });
    }
    if (start[key] && values.length > 1) {
      const control = productPageControls && (['layout','orientation'].includes(key) || (key === 'wood' && (staffMode || values.length <= 3))) ? toggle : add;
      control(key,label,values.map(value => [value,
        key === 'layout' && productPageControls ? value.replace(/ back \/ (\d+) seat$/, ' over $1') :
          key === 'layout' ? layoutLabel(value) : key === 'wood' && value === 'Oak' ? 'White Oak' : value]));
    }
    if (fields[key]) {
      const preferLeft = !staffMode && key === 'orientation' && product.chaiseExtensions &&
        values.includes('Left Chaise');
      fields[key].value = preferLeft ? 'Left Chaise' : start[key];
    }
  }
  let tableLegNote;
  if (product.tableVariants) {
    panel.classList.add('txtur-table-controls');
    const sizes = [...new Set(product.tableVariants.map(build => build.size))];
    add('top','Tabletop Size',sizes.map(size => [size,size]));
    const requestedTop = window.TXTURPricing.normalizeTabletopSize(product,plannerLine?.size || tableTransfer?.get('tabletop'));
    fields.top.value = sizes.includes(requestedTop) ? requestedTop : start.size;
    fields.top.closest('label').classList.add('txtur-table-size-field');
    if (product.tableVariants.some(build => build.leg)) {
      toggle('tableLeg','Leg Style',[['steel','Matte Black Steel'],['wood','Wood']]);
      const legGroup = controls.lastElementChild;
      if (!staffMode) legGroup.classList.add('txtur-table-leg-field');
      const inputs = Array.from(legGroup.querySelectorAll('input'));
      tableLegNote = document.createElement('p');
      tableLegNote.className = 'txtur-table-leg-note';
      controls.append(tableLegNote);
      function updateTableLegs() {
        const choices = product.tableVariants.filter(build => build.size === fields.top.value);
        for (const input of inputs) input.disabled = !choices.some(({leg}) => leg === input.value);
        const selected = inputs.find(input => input.checked && !input.disabled) || inputs.find(input => !input.disabled);
        if (selected) selected.checked = true;
      }
      fields.top.addEventListener('change', () => { updateTableLegs(); refresh(); });
      const requestedLeg = tableTransfer?.get('tableLeg');
      fields.tableLeg.value = ['wood','steel'].includes(requestedLeg) ? requestedLeg : start.leg;
      updateTableLegs();
    }
  }
  const tabletopMaterial = product.tabletopMaterial || (product.tableSizes && product.title.startsWith('LVL ')
    ? 'German Beech LVL' : '');
  const lvlTable = tabletopMaterial === 'German Beech LVL';
  if (tabletopMaterial) {
    const material = document.createElement('p');
    material.className = 'txtur-table-material';
    material.textContent = 'Tabletop · ' + tabletopMaterial;
    controls.before(material);
  }
  if (product.tableSizes) {
    add('top','Tabletop',product.tableSizes.map(({name}) => [name,name]));
    const requestedTop = window.TXTURPricing.normalizeTabletopSize(product,plannerLine?.size);
    if (product.tableSizes.some(({name})=>name===requestedTop)) fields.top.value=requestedTop;
  }
  if (lvlTable) {
    toggle('finish','Finish',[['clear','Osmo Clear'],['white','Osmo White']]);
    for (const [index,label] of Array.from(controlGroup.lastElementChild.querySelectorAll('.txtur-segment label')).entries()) {
      const swatch=tableSwatch(tabletopMaterial,index===0?'Osmo Clear':'Osmo White');
      swatch.alt='';
      swatch.className='txtur-osmo-swatch';
      label.insertBefore(swatch,label.lastChild);
    }
  }
  if (product.chaiseDeep || (Number.isFinite(start.deepPrice) &&
      (start.deepSku || product.allowManualFactoryIdentification)) ||
      (product.sharedPriceFrom && product.allowManualFactoryIdentification &&
       Number.isFinite(window.TXTURPricing.quote(product, pricing, {depth:'deep'}).amount)))
    toggle('depth','Seat Depth',[['standard','Standard'],['deep','Deep']]);
  if (product.chaiseExtensions) {
    const control = productPageControls ? toggle : add;
    control('chaiseExtension','Chaise Extension',product.chaiseExtensions.map(value => [String(value), `${value}″`]));
    fields.chaiseExtension.value = String(start.verifiedChaiseExtension ?? product.chaiseExtensions.at(-1));
  }
  if (!staffMode && panel.dataset.initialLayout && fields.layout) {
    fields.layout.value = panel.dataset.initialLayout;
  }
  if (plannerLine?.deepSeat != null && fields.depth)
    fields.depth.value = plannerLine.deepSeat ? 'deep' : 'standard';
  for (const key of ['orientation','layout','chaiseExtension']) {
    if (plannerLine?.[key] != null && fields[key]) fields[key].value = String(plannerLine[key]);
  }
  if (product.inserts)
    toggle('insert','Seat Feel',[['foam','High-Tech Foam (Supportive)'],['spring','Spring Core (Plush)']]);
  const woodFinishes = ['Clear Coat','3AM Black','Lager','Log Cabin','Matte Black','Nightcap','Sandalwood','Stout'];
  function groupControls(name, className) {
    const group = document.createElement('fieldset');
    group.className = 'txtur-control-group ' + className;
    const legend = document.createElement('legend');
    legend.textContent = name;
    group.append(legend);
    controls.append(group);
    return group;
  }
  const woodFinishFile = (species,finish) => `${finish} ${species === 'German Beech' ? 'Beech' : species}.JPG`;
  let customCutControls;
  if (fields.top && window.TXTURPricing.tabletopCutOptions(product, pricing).length) {
    const section = document.createElement('details');
    section.className = 'txtur-custom-cut';
    section.innerHTML = `<summary>Custom Cut</summary>
      <div class="txtur-cut-dimensions">
        <label><span>Length (inches)</span><input name="cut-length" type="number" min=".5" step=".5"></label>
        <label>Width (inches)<input name="cut-width" type="number" min=".5" step=".5"></label>
      </div>
      <p class="txtur-cut-bracket" aria-live="polite"></p>
      <details class="txtur-cut-help"><summary>How is this priced?</summary>
        <p>Your price stays in the smallest size bracket that fits your cut. Finished dimensions are recorded with your order.</p>
      </details>`;
    const [length, width] = section.querySelectorAll('input');
    const bracket = section.querySelector('.txtur-cut-bracket');
    customCutControls = {section,length,width,bracket};
    fields.top.closest('label').after(section);
    fields.top.addEventListener('change', () => {
      section.open = false;
      length.value = width.value = '';
      refresh();
    });
    section.addEventListener('toggle', () => {
      if (section.open && !length.value && !width.value) {
        const blanks = window.TXTURPricing.tabletopCutOptions(product, pricing, fields.tableLeg?.value);
        const standard = blanks.find(({build}) => (build.size || build.name) === fields.top.value) || blanks[0];
        length.value = standard?.width ?? '';
        width.value = standard?.depth ?? '';
      }
      refresh();
    });
    section.addEventListener('input', refresh);
    if (staffMode && tableTransfer?.has('cutLength') && tableTransfer.has('cutWidth')) {
      const dimensions={width:Number(tableTransfer.get('cutLength')),depth:Number(tableTransfer.get('cutWidth'))};
      const selections={top:fields.top.value,tableLeg:fields.tableLeg?.value,customCut:dimensions};
      if (window.TXTURPricing.quote(product,pricing,selections).customCut) {
        length.value=dimensions.width;
        width.value=dimensions.depth;
        section.open=true;
      }
    }
  }
  let updateTableWoodLinks, syncTableVarnish;
  if (tableFamily && !plannerLine) {
    const nav = document.createElement('nav');
    nav.className = 'txtur-arm-switch txtur-table-wood-switch';
    nav.setAttribute('aria-label','Tabletop wood');
    const title = document.createElement('h2');
    title.textContent = 'Tabletop Wood';
    const links = document.createElement('div');
    updateTableWoodLinks = () => {
      for (const link of links.children) {
        const url = new URL(staffMode ? location.href : link.dataset.path, location.origin);
        if (staffMode) {
          url.hash = '';
          url.searchParams.set('product',link.dataset.path);
          for (const key of ['tabletop','tableLeg','cutLength','cutWidth','tableVarnish','finish']) url.searchParams.delete(key);
        }
        if (!link.hasAttribute('aria-current')) {
          url.searchParams.set('tabletop',fields.top.value);
          if (fields.tableLeg) url.searchParams.set('tableLeg',fields.tableLeg.value);
          if (fields.tableVarnish && /custom-(?:beech|white-oak)-/.test(link.dataset.path)) url.searchParams.set('tableVarnish',fields.tableVarnish.value);
          if (staffMode && customCutControls?.section.open) {
            const {length,width}=customCutControls;
            if (length.value && width.value) {
              url.searchParams.set('cutLength',length.value);
              url.searchParams.set('cutWidth',width.value);
            }
          }
        }
        link.href = url.pathname + url.search;
      }
    };
    for (const [wood, label] of tableMaterials) {
      const key = 'custom-' + wood + '-' + tableFamily[1];
      if (!products[key] || products[key].shopHidden) continue;
      const link = document.createElement('a');
      link.dataset.path = '/collections/' + key + '/';
      if (key === panel.dataset.config) link.setAttribute('aria-current','page');
      link.textContent = label;
      links.append(link);
    }
    nav.append(title,links);
    if (staffMode) controls.before(nav);
    else panel.before(nav);
    controls.addEventListener('change',updateTableWoodLinks);
    if (staffMode) {
      controls.addEventListener('input',updateTableWoodLinks);
      customCutControls?.section.addEventListener('toggle',updateTableWoodLinks);
    }
    updateTableWoodLinks();
  }
  if (product.tableVariants && ['German Beech','White Oak'].includes(tabletopMaterial)) {
    add('tableVarnish','Varnish',woodFinishes.map(finish => [finish,finish]));
    const field = fields.tableVarnish;
    const requestedVarnish = new URLSearchParams(location.search).get('tableVarnish');
    if (woodFinishes.includes(requestedVarnish)) field.value = requestedVarnish;
    field.closest('label').hidden = true;
    panel.classList.add('txtur-table-varnish');
    const finishControl = document.createElement('div');
    finishControl.className = 'txtur-table-varnish-field';
    const label = document.createElement('span');
    label.textContent = 'Varnish';
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = 'txtur-table-varnish-trigger';
    trigger.setAttribute('aria-haspopup','dialog');
    const picker = document.createElement('dialog');
    picker.className = 'txtur-swatches txtur-table-varnish-picker';
    picker.setAttribute('aria-labelledby','txtur-table-varnish-title');
    picker.innerHTML = '<header><h2 id="txtur-table-varnish-title">Varnish Options</h2><button type="button">Close</button></header><div class="txtur-swatch-grid"></div>';
    const grid = picker.querySelector('.txtur-swatch-grid');
    for (const finish of woodFinishes) {
      const option = document.createElement('button');
      option.type = 'button';
      option.dataset.finish = finish;
      const photo = new Image();
      photo.src = '/configurator/woods/' + encodeURIComponent(woodFinishFile(tabletopMaterial,finish));
      photo.alt = '';
      photo.loading = 'lazy';
      option.append(photo,finish);
      option.addEventListener('click', () => {
        field.value = finish;
        field.dispatchEvent(new Event('change',{bubbles:true}));
        picker.close();
      });
      grid.append(option);
    }
    picker.querySelector('header button').addEventListener('click', () => picker.close());
    picker.addEventListener('close', () => trigger.focus());
    trigger.addEventListener('click', () => {
      for (const option of grid.children) {
        option.setAttribute('aria-pressed',String(option.dataset.finish === field.value));
      }
      picker.showModal();
    });
    syncTableVarnish = () => {
      trigger.textContent = field.value;
      trigger.setAttribute('aria-label','Browse varnish options, selected ' + field.value);
    };
    trigger.addEventListener('focus',syncTableVarnish);
    syncTableVarnish();
    finishControl.append(label,trigger);
    controls.append(finishControl);
    panel.append(picker);

  }
  let varnishButton, varnishPicker;
  let finishSpecies;
  if (product.legs) {
    controlGroup = groupControls('Legs','txtur-leg-controls');
    if (product.legs.shapes.length > 1)
      toggle('legShape','Leg Shape',product.legs.shapes.map(shape => [shape,shape]));
    const woodControl = productPageControls ? toggle : add;
    woodControl('legWood','Wood Species',['German Beech','White Oak','Walnut'].map(wood =>
      [wood, productPageControls ? wood.split(' ').at(-1) : wood]));
    add('legFinish','Finish',woodFinishes.map(finish => [finish,finish]));
  }
  const fixedSpecies = start.wood === 'Oak' ? 'White Oak' : start.wood;
  const compactWoodFinish = staffMode && frameWood && !fields.wood && !product.legs &&
    ['German Beech','White Oak'].includes(fixedSpecies);
  let fixedFinishSwatch;
  if (frameWood && !fields.wood) {
    const species = document.createElement('p');
    if (compactWoodFinish) {
      controlGroup = groupControls(product.woodDetailFinish ? 'Wood detail finish' : 'Wood finish', 'staff-fixed-wood');
      species.className = 'staff-fixed-wood-species';
      species.textContent = fixedSpecies;
      controlGroup.append(species);
    } else {
      species.className = 'txtur-table-material';
      species.textContent = (product.woodDetailFinish ? 'Wood detail · ' : 'Wood species · ') + fixedSpecies;
      controls.append(species);
    }
  }
  if (frameWood) {
    add('legFinish', !compactWoodFinish && product.woodDetailFinish ? 'Wood Detail Finish' : 'Varnish',
      woodFinishes.map(finish => [finish,finish]));
    if (compactWoodFinish) {
      const row = document.createElement('div');
      row.className = 'staff-fixed-wood-picker';
      fixedFinishSwatch = new Image();
      fixedFinishSwatch.alt = '';
      row.append(fixedFinishSwatch, fields.legFinish.closest('label'));
      controlGroup.append(row);
    }
  }
  if (productPageControls && !staffMode && fields.legFinish) {
    const finishField = fields.legFinish;
    finishField.closest('label').hidden = true;
    varnishButton = document.createElement('button');
    varnishButton.type = 'button';
    varnishButton.className = 'txtur-varnish-trigger';
    varnishButton.textContent = 'Browse Varnish Options';
    varnishButton.setAttribute('aria-haspopup', 'dialog');
    const picker = document.createElement('dialog');
    varnishPicker = picker;
    picker.className = 'txtur-swatches';
    picker.setAttribute('aria-labelledby', 'txtur-varnish-title');
    picker.innerHTML = '<header><h2 id="txtur-varnish-title">Varnish Options</h2><button type="button">Close</button></header><p data-oak-preview hidden>Tinted White Oak swatches are rendered previews.</p><div class="txtur-swatch-grid"></div>';
    const grid = picker.querySelector('.txtur-swatch-grid');
    for (const finish of woodFinishes) {
      const option = document.createElement('button');
      option.type = 'button';
      option.dataset.finish = finish;
      const photo = new Image();
      photo.loading = 'lazy';
      photo.alt = '';
      option.append(photo, finish);
      option.addEventListener('click', () => {
        finishField.value = finish;
        refresh();
        picker.close();
      });
      grid.append(option);
    }
    picker.querySelector('header button').addEventListener('click', () => picker.close());
    picker.addEventListener('close', () => varnishButton.focus());
    varnishButton.addEventListener('click', () => {
      for (const option of grid.children) {
        option.firstElementChild.src = '/configurator/woods/' +
          encodeURIComponent(woodFinishFile(finishSpecies,option.dataset.finish));
        option.setAttribute('aria-pressed', String(option.dataset.finish === finishField.value));
      }
      const notice = picker.querySelector('[data-oak-preview]');
      notice.hidden = finishSpecies !== 'White Oak';
      picker.showModal();
    });
    document.body.append(picker);
    controlGroup.append(varnishButton);
  }
  if (product.kickplates?.length) {
    controlGroup = controls;
    toggle('kickplate','Kickplate',product.kickplates.map(finish => [finish,finish]));
  }
  if (product.beltColors?.length) {
    controlGroup = controls;
    toggle('belt','Belt color',product.beltColors.map(color => [color,color]));
  }
  if (product.fabric) {
    controlGroup = groupControls('Upholstery','txtur-upholstery-controls');
    if (productPageControls && (product.leatherQuote || product.leatherAvailable)) {
      toggle('material','Material',[['crypton','Fabric'],['leather','Leather']]);
    } else {
      add('material','Material',(product.leatherQuote || product.leatherAvailable)
        ? [['crypton','Crypton Home Performance Fabric'],['leather','Moore & Giles Leather']]
        : [['crypton','Crypton Home Performance Fabric']]);
      if (productPageControls) fields.material.closest('label').hidden = true;
    }
  }
  const spec = document.createElement('section');
  const pairedMaterials = frameWood && product.fabric &&
    !fields.depth && !fields.insert && !fields.layout && !start.layout && !fields.orientation;
  const sectionalPlan = /^(sleek|sway|shelter|roll)-(?:large-|long-)?sectional(?:-standard)?$/.test(panel.dataset.config);
  spec.className = sectionalPlan ? 'txtur-spec txtur-sectional-spec' : pairedMaterials ? 'txtur-spec txtur-material-pair' : 'txtur-spec';
  spec.hidden = true;
  spec.innerHTML = '<h3>Configuration Specs</h3>';
  const specs = document.createElement('dl');
  const depthSpec = document.createElement('section');
  depthSpec.className = 'txtur-depth-spec';
  depthSpec.hidden = true;
  const dimensionsLine = document.querySelector('.product-info .dims');
  const originalDimensions = dimensionsLine ? [...dimensionsLine.childNodes].map(node => node.cloneNode(true)) : [];
  function formatOverallDimension(key, value, label) {
    const inchesLabel = `${value}″ ${label}`;
    if (key !== 'width' || value < 48) return inchesLabel;
    const feet = Math.floor(value / 12);
    const inches = value % 12;
    return `${inchesLabel} (${feet}′${inches ? ` ${inches}″` : ''})`;
  }
  function updateDimensions(build, deep) {
    const dims = deep ? build?.deepDimensions : build?.dimensions;
    if (armSwitch) {
      const labels = armSwitch.dataset.dimensionLabels === 'runs' ? ['back', 'return', 'H'] : ['W', 'D', 'H'];
      const measures = ['width', 'depth', 'height'].flatMap((key, index) =>
        Number.isFinite(dims?.[key]) && dims[key] > 0 ? [`${dims[key]}″ ${labels[index]}`] : []);
      spec.dataset.overallDimensions = measures.join(' · ');
      if (staffDimensions) {
        staffDimensions.hidden = !measures.length;
        staffDimensions.textContent = measures.length ? `Overall dimensions · ${measures.join(' · ')}` : '';
      }
    }
    depthSpec.hidden = !fields.depth || sectionalPlan;
    if (!fields.depth && !staffMode && !product.tableVariants && !product.tableSizes) return;
    const shape = deep ? 'Deep' : 'Standard';
    const floorSpace = sectionalPlan && dims?.width && dims?.depth
      ? `${dims.width}″ × ${dims.depth}″ Overall` : null;
    const values = floorSpace ? [floorSpace] : [dims?.seatDepth && `${dims.seatDepth}″ Seat Depth`, dims?.depth && `${dims.depth}″ Overall Depth`].filter(Boolean);
    const label = document.createElement('strong');
    label.textContent = `${shape} Seat`;
    depthSpec.replaceChildren(label,document.createTextNode(values.join(' · ')));
    if (!dimensionsLine) return;
    if (!dims?.depth && !deep) {
      dimensionsLine.replaceChildren(...originalDimensions.map(node => node.cloneNode(true)));
      return;
    }
    const header = document.createElement('strong');
    header.textContent = 'Dimensions';
    const overall = ['height','width','depth'].map((k,i) => dims?.[k] && formatOverallDimension(k, dims[k], 'HWD'[i])).filter(Boolean);
    const seat = [dims?.seatHeight && `Seat height ${dims.seatHeight}″`,dims?.seatDepth && `Seat depth ${dims.seatDepth}″`].filter(Boolean);
    dimensionsLine.replaceChildren(header,document.createTextNode(' — '+[overall.join(' × '),...seat].filter(Boolean).join(' · ')));
  }
  spec.append(specs,depthSpec);
  const gallery = document.querySelector('.gallery');
  gallery?.closest('.product')?.classList.add('txtur-product');
  const photoLabel = document.createElement('p');
  photoLabel.className = 'txtur-reference';
  photoLabel.textContent = 'Reference Image · Selected Options Shown Below';
  gallery?.querySelector('img.main')?.after(photoLabel);
  const websiteGallery = gallery && !staffMode && gallery.closest('.product');
  function loadArtworkStyles() {
    if (document.querySelector('link[data-gallery-artwork-styles]')) return;
    const style = document.createElement('link');
    style.rel = 'stylesheet';
    style.href = '/configurator/phase-one-artwork.css?v=variant-image-continuity';
    style.dataset.galleryArtworkStyles = '';
    document.head.append(style);
  }
  let referenceDisclosure;
  if (websiteGallery) {
    loadArtworkStyles();
    gallery.classList.add('txtur-website-gallery');
    gallery.querySelectorAll('.thumbs, .study-photo-sequence').forEach(sequence => sequence.remove());
    photoLabel.hidden = true;
    const reference = referenceDisclosure = document.createElement('details');
    reference.className = 'txtur-image-disclosure';
    reference.innerHTML = `<summary><span class="eyebrow">Reference image</span><span class="txtur-image-help" aria-hidden="true">?</span></summary>
      <div class="txtur-image-disclosure-copy">
        <p>Across our website, we aim to show our furniture through real photography wherever possible. The product reference images in this configurator are AI-generated to give you a consistent view as you compare options. Use them as a guide. Details such as color, grain, and finish may vary from the finished piece.</p>
        <p><a href="/showrooms/">Visit a showroom</a> to see our furniture in person, or ask a TXTUR representative for real product photos and help planning your visit.</p>
        <a href="/contact/">Contact a TXTUR representative</a>
      </div>`;
    gallery.append(reference);
  }
  (gallery || panel).append(spec);
  const staffPreview = staffMode && gallery ? document.createElement('section') : null;
  if (staffPreview) {
    staffPreview.className = 'staff-product-spec';
    staffPreview.setAttribute('aria-label','Configuration specs');
    gallery.append(staffPreview);
  }
  const layout = document.createElement('figure');
  layout.className = 'txtur-layout';
  layout.hidden = true;
  spec.append(layout);
  function drawSectional(variant, backs, seats, deep) {
    const large = panel.dataset.config.includes('-large-');
    const orientation = fields.orientation?.value || variant?.orientation;
    const horizontal = large || orientation ? 3 : 2;
    const returnBays = large ? 3 : 2;
    const mirrored = orientation === 'Long Right';
    // The open seats face down: the horizontal run is on the viewer's
    // left before mirroring. The corner has its own space on the plan.
    const leftRun = horizontal;
    const rightRun = returnBays;
    const unit = 25, arm = panel.dataset.config.startsWith('roll-') ? 7 : 4, cornerSize = deep ? 40 : 36;
    const width = leftRun*unit+cornerSize+arm;
    const height = rightRun*unit+cornerSize+arm;
    const board = document.createElement('div');
    board.className = 'txtur-sectional-plan';
    board.style.aspectRatio = `${width}/${height}`;
    const corner = leftRun*unit+arm;
    function block(x,y,w,h,kind) {
      const tile = document.createElement('span');
      tile.className = 'txtur-plan-'+kind;
      tile.style.left = `${(mirrored ? width-x-w : x)/width*100}%`;
      tile.style.top = `${y/height*100}%`;
      tile.style.width = `${w/width*100}%`;
      tile.style.height = `${h/height*100}%`;
      board.append(tile);
    }
    block(0,0,arm,cornerSize,'arm');
    block(corner,height-arm,cornerSize,arm,'arm');
    if (large && seats === 3) {
      block(arm,0,leftRun*unit,cornerSize,'cushion');
      block(corner,0,cornerSize,cornerSize,'cushion');
      block(corner,cornerSize,cornerSize,rightRun*unit,'cushion');
    } else if (seats === 2) {
      block(arm,0,leftRun*unit,cornerSize,'cushion');
      block(corner,0,cornerSize,cornerSize+rightRun*unit,'cushion');
    } else {
      for (let i=0;i<leftRun;i++) block(arm+i*unit,0,unit,cornerSize,'cushion');
      block(corner,0,cornerSize,cornerSize,'cushion');
      for (let i=0;i<rightRun;i++) block(corner,cornerSize+i*unit,cornerSize,unit,'cushion');
    }
    const caption = document.createElement('figcaption');
    caption.textContent = `${orientation || 'Symmetric'} · ${backs} Back / ${seats} Seat`;
    const dimensions = document.createElement('span');
    dimensions.className = 'txtur-sectional-dimensions';
    const buildDimensions = deep ? variant?.deepDimensions : variant?.dimensions;
    dimensions.textContent = `${deep ? 'Deep' : 'Standard'} Seat` +
      (buildDimensions?.width && buildDimensions?.depth
        ? ` · ${buildDimensions.width}″ × ${buildDimensions.depth}″ Overall`
        : '');
    caption.append(dimensions);
    board.setAttribute('aria-hidden','true');
    layout.replaceChildren(board,caption);
  }
  function updateLayout(variant, deep) {
    const selected = fields.layout?.value || variant?.layout || start.layout;
    const counts = selected?.match(/^(\d+) back \/ (\d+) seat$/);
    if (!counts) { layout.hidden = true; return; }
    layout.hidden = false;
    if (sectionalPlan) { drawSectional(variant,Number(counts[1]),Number(counts[2]),deep); return; }
    const illustration = document.createElement('div');
    illustration.className = 'txtur-cushions';
    illustration.setAttribute('aria-hidden', 'true');
    for (const [index, count] of [counts[1], counts[2]].entries()) {
      const row = document.createElement('div');
      row.className = index ? 'txtur-seat-row' : 'txtur-back-row';
      const facing = fields.orientation?.value || variant?.orientation;
      const joinedChaiseSeat = index === 1 && counts[1] === '3' && count === '2' &&
        ['Left Chaise','Right Chaise'].includes(facing);
      if (joinedChaiseSeat) row.classList.add('txtur-joined-chaise-seat');
      for (let n = 0; n < Number(count); n++) {
        const cushion = document.createElement('span');
        if (index && ((facing === 'Left Chaise' && n === 0) ||
            (facing === 'Right Chaise' && n === Number(count) - 1))) {
          cushion.className = 'txtur-chaise-extension';
          if (fields.chaiseExtension) {
            cushion.style.minHeight = fields.chaiseExtension.value === '24' ? '1.85rem' : '2.2rem';
          }
        }
        row.append(cushion);
      }
      if (row.childElementCount) illustration.append(row);
    }
    const caption = document.createElement('figcaption');
    caption.textContent = 'Cushion Layout · '+ layoutLabel(selected);
    layout.replaceChildren(illustration, caption);
  }
  const feel = document.createElement('div');
  feel.className = 'txtur-feel-detail';
  feel.hidden = !fields.insert && !product.fixedFoam;
  const sample = document.createElement('div');
  sample.className = 'txtur-sample';
  const legSpec = document.createElement('figure');
  legSpec.className = 'txtur-leg-spec';
  legSpec.hidden = !product.legs && !frameWood;
  spec.append(feel, legSpec, sample);
  if (staffMode) spec.prepend(sample);
  const printButton = document.createElement('button');
  printButton.type = 'button';
  printButton.className = 'txtur-print-trigger';
  printButton.textContent = 'Print Specs';
  printButton.disabled = true;
  spec.after(printButton);
  let printBuild;
  const cartButton = document.createElement('button');
  cartButton.type = 'button';
  cartButton.className = 'txtur-add-cart';
  cartButton.textContent = 'Add to Cart';
  cartButton.disabled = true;
  note.after(cartButton);
  if (staffMode && window.TXTURCompare?.supports(product)) {
    const compareButton=document.createElement('button');
    compareButton.type='button';compareButton.className='txtur-compare-add';compareButton.textContent='Add to Compare';
    compareButton.addEventListener('click',()=>window.TXTURCompare.add(panel.dataset.config,panel.dataset.productPath));
    cartButton.after(compareButton);
  }
  const staffItemNote = window.TXTURCart?.staffNote(cartButton);
  const cartQuantity = window.TXTURCart?.quantity(cartButton);
  if (plannerLine && cartQuantity) cartQuantity.value = plannerLine.quantity;

  const productLayout = panel.closest('.product');
  if (productPageControls && productLayout && gallery) {
    productLayout.classList.add('txtur-configured-layout');
    const visualSpecs = document.createElement('div');
    visualSpecs.className = 'txtur-visual-specs';
    if (dimensionsLine) visualSpecs.append(dimensionsLine);
    visualSpecs.append(spec, printButton);
    gallery.append(visualSpecs);
  }

  let cartLine;
  let addingEmailLine=false;
  cartButton.addEventListener('click', async () => {
    if (addingEmailLine) return;
    if (product.skuHold || !cartQuantity?.reportValidity()) return;
    const photo = gallery?.querySelector('img.main');
    const plan = layout.querySelector('.txtur-sectional-plan');
    const rows = layout.querySelectorAll('.txtur-cushions > div');
    const fabricSample = printBuild?.swatch?.[1];
    const finishSample = legSpec.querySelector('img');
    const tabletopSample = tabletopMaterial && layout.querySelector('.txtur-leg-visuals img');
    const thumbnails = [
      fabricSample && {label:printBuild.swatch[0],src:fabricSample.currentSrc || fabricSample.src},
      finishSample && {label:'Leg finish',src:finishSample.currentSrc || finishSample.src},
      tabletopSample && {label:'Tabletop finish',src:tabletopSample.currentSrc || tabletopSample.src},
    ].filter(Boolean);
    const added=window.TXTURCart.add({
      ...cartLine,
      quantity:cartQuantity.valueAsNumber,
      photo: photo?.classList.contains('phase-one-hero') ? photo.src : photo?.currentSrc || photo?.src,
      thumbnails,
      details: printBuild?.dimensionsText
        ? [...cartLine.details, ['Overall dimensions',printBuild.dimensionsText]]
        : cartLine.details,
      diagram: plan ? {
        ratio: plan.style.aspectRatio,
        tiles: Array.from(plan.children, tile => ({
          arm: tile.classList.contains('txtur-plan-arm'),
          bounds: ['left', 'top', 'width', 'height'].map(side => parseFloat(tile.style[side])),
        })),
      } : {rows: Array.from(rows, row => row.childElementCount)},
    }, staffItemNote);
    if (added && emailQuoteLine) {
      addingEmailLine=true;
      cartButton.disabled=true;
      window.TXTUREmailQuote.added(panel.dataset.productPath);
      try {
        await window.TXTURCart.syncEmailQuoteCart();
        location.assign('/configurator/staff-study.html?emailQuote=1');
      } catch {
        const notice=document.createElement('p');
        notice.setAttribute('role','status');
        notice.textContent='Item added in this tab. Spec could not sync the cart. Check Review Sale before continuing.';
        cartButton.after(notice);
      }
    }
  });

  function tableSwatch(material, varnish) {
    const filename = material === 'German Beech LVL' ? (varnish==='Osmo White'?'Osmo White LVL.JPG':'Osmo Clear LVL.JPG') : varnish ? woodFinishFile(material,varnish) : {'German Beech LVL':'Osmo Clear LVL.JPG', 'German Beech':'Clear Coat Beech.JPG',
      'White Oak':'Clear Coat White Oak.JPG', 'Walnut':'Clear Coat Walnut.JPG',
      'Matte Black Steel':'matte-black-steel.jpg'}[material];
    if (!filename) return null;
    const image = new Image();
    image.src = '/configurator/woods/' + encodeURIComponent(filename);
    image.alt = material;
    return image;
  }

  const tableSizes = product.tableVariants || product.tableSizes;
  const cutBlanks = staffMode && tableSizes ? window.TXTURPricing.tabletopCutOptions(product, pricing) : [];
  const tableDimensions = [...(tableSizes || []).map(build => build.dimensions), ...cutBlanks];
  const tableScale = Math.max(...tableDimensions.map(({width,depth}) => Math.max(width,depth)));
  const tableMaxDepth = Math.max(...tableDimensions.map(({depth}) => depth));
  function updateTableIllustrations(variant, varnish, customCut) {
    layout.hidden = legSpec.hidden = !variant;
    layout.replaceChildren();
    legSpec.replaceChildren();
    if (!variant) return;
    const name = variant.size || variant.name;
    const shape = name.match(/\b(round|oval|square)\b/i)?.[0].toLowerCase() || 'rectangular';
    const {width, depth} = variant.dimensions;
    const footprint = document.createElement('div');
    footprint.className = 'txtur-table-footprint';
    Object.assign(footprint.dataset, {shape, width, depth, scale:tableScale, maxDepth:tableMaxDepth});
    const topCaption = document.createElement('figcaption');
    topCaption.textContent = [customCut ? window.TXTURPricing.formatTabletopCut(customCut) : name, tabletopMaterial, varnish].filter(Boolean).join(' · ');
    const top = document.createElement('div');
    top.className = 'txtur-leg-visuals';
    const surface = tableSwatch(tabletopMaterial, varnish);
    top.append(footprint);
    if (surface) top.append(surface);
    layout.append(top, topCaption);
    if (staffMode) window.TXTURSpecIllustrations?.tabletop?.(footprint);
    if (!product.tableVariants) {
      legSpec.hidden = true;
      return;
    }
    const supports = document.createElement('span');
    supports.className = 'txtur-table-supports';
    supports.dataset.leg = variant.leg;
    const style = variant.leg === 'steel' ? 'Matte Black Steel' : product.tableLegWood;
    const finish = variant.leg === 'steel' ? tableSwatch(style) :
      lvlTable ? tableSwatch(tabletopMaterial,varnish) : tableSwatch(style,varnish);
    const visuals = document.createElement('div');
    visuals.className = 'txtur-leg-visuals';
    visuals.append(supports);
    if (finish) visuals.append(finish);
    const caption = document.createElement('figcaption');
    caption.textContent = variant.leg === 'steel' ? style : `Wood · ${style}`;
    legSpec.append(visuals, caption);
    if (staffMode) window.TXTURSpecIllustrations?.tableSupport?.(supports);
  }

  const artworkConfig = artwork[panel.dataset.config];
  const artworkRoute = staffMode ? panel.dataset.productPath : location.pathname;
  const galleryArtwork = gallery && !(staffMode && artworkConfig?.websiteOnly) &&
    artworkConfig?.routes.includes(artworkRoute) ? artworkConfig : null;
  let lastArtwork = null, lastReference = null;
  let hero, legacyHero, artworkButtons, stage, missingArtwork, imageReference;
  const visualFields = ['layout', 'orientation', 'seatStyle'];
  function matchesVisualBuild(a, b) {
    return visualFields.every(key => (a[key] ?? null) === (b[key] ?? null));
  }
  if (websiteGallery) {
    missingArtwork = gallery.querySelector('.product-image-pending');
  }
  function updateArtwork(sku, variant, selections) {
    if (!galleryArtwork && !websiteGallery) return;
    const tableArtwork = galleryArtwork?.byTable;
    const reference = !tableArtwork && galleryArtwork?.referenceBySku?.[sku];
    const sameBuild = !tableArtwork && fields.wood && variant && !reference &&
      [start, ...product.variants].find(build => matchesVisualBuild(build, variant) &&
        galleryArtwork?.bySku[build.sku]);
    const availableArtwork = galleryArtwork?.bySku[reference?.sku || sameBuild?.sku || sku];
    const referenceLabel = reference?.label || '';
    const bySize = tableArtwork && (product.tableSizes
      ? tableArtwork[selections.top + '|' + selections.finish]
      : variant && (tableArtwork[variant.size + '|' + (variant.leg || '')] ||
        (variant.leg === 'wood' ? tableArtwork[variant.size + '|'] : undefined)));
    const skuArtwork = staffMode && availableArtwork?.websiteOnly && !availableArtwork.posPrimary
      ? null : availableArtwork;
    const candidate = tableArtwork ? bySize || (staffMode ? skuArtwork : null) : skuArtwork;
    const entry = !websiteGallery || candidate?.primary?.startsWith('/img/phase-one/') ? candidate : undefined;
    if (entry === lastArtwork && reference === lastReference) return;
    lastArtwork = entry;
    lastReference = reference;
    if (!entry) {
      delete gallery.dataset.phaseOneRatio;
      if (websiteGallery) {
        const original = legacyHero || gallery.querySelector('img.main:not(.phase-one-hero)');
        const hasReference = original?.hasAttribute('data-photo-mockup') ||
          (!galleryArtwork && original?.getAttribute('src')?.startsWith('/img/phase-one/'));
        if (original) {
          original.hidden = !hasReference;
          if (hasReference) original.classList.add('main');
        }
        if (hasReference) {
          if (missingArtwork) missingArtwork.hidden = true;
        } else {
          if (!missingArtwork) {
            missingArtwork = document.createElement('div');
            missingArtwork.className = 'product-image-pending';
            gallery.prepend(missingArtwork);
          }
          missingArtwork.textContent = 'Product image coming soon';
          missingArtwork.hidden = false;
        }
        referenceDisclosure.hidden = !hasReference;
      } else if (legacyHero) {
        legacyHero.hidden = false;
        legacyHero.classList.add('main');
      }
      hero?.remove();
      artworkButtons?.remove();
      stage?.remove();
      imageReference?.remove();
      hero = artworkButtons = stage = imageReference = null;
      return;
    }
    if (missingArtwork) missingArtwork.hidden = true;
    if (referenceDisclosure) referenceDisclosure.hidden = false;
    loadArtworkStyles();
    if (!hero) {
      legacyHero = gallery.querySelector('img.main');
      if (legacyHero) {
        legacyHero.hidden = true;
        legacyHero.classList.remove('main');
        legacyHero.dataset.phaseOneLegacy = '';
      }
      hero = new Image();
      hero.className = 'main phase-one-hero';
      if (!websiteGallery) {
        hero.addEventListener('click', () => window.open(hero.dataset.detail || hero.src, '_blank', 'noopener'));
      }
      if (websiteGallery) {
        stage = document.createElement('div');
        stage.className = 'phase-one-stage';
        stage.append(hero);
        gallery.prepend(stage);
      } else {
        gallery.prepend(hero);
      }
      artworkButtons = document.createElement('div');
      artworkButtons.className = 'phase-one-views';
      (stage || hero).after(artworkButtons);
      imageReference = document.createElement('p');
      imageReference.className = 'txtur-artwork-reference-note';
      artworkButtons.after(imageReference);
    }
    gallery.dataset.phaseOneRatio = entry.ratio;
    imageReference.hidden = !referenceLabel;
    imageReference.textContent = referenceLabel;
    hero.classList.toggle('phase-one-image-mirrored', Boolean(reference?.mirrored));
    const views = [[(staffMode && entry.posPrimary) || ((websiteGallery || staffMode && bySize) && entry.pagePrimary) || entry.primary, entry.secondary ? 'Closed sleeper' : entry.label || 'Product view']];
    if (entry.secondary) views.push([(staffMode && entry.posSecondary) || entry.secondary, 'Mattress deployed']);
    if (galleryArtwork.openTray) views.push([galleryArtwork.openTray, 'Tray open']);
    const buttons = views.map(([url,label]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => show(url,label,button));
      return button;
    });
    function show(url, label, active) {
      hero.src = url;
      if (stage) {
        const frame = galleryArtwork.websiteFrames?.[url];
        stage.classList.toggle('is-framed', Boolean(frame));
        if (frame) {
          stage.style.setProperty('--image-width', frame.width + '%');
          stage.style.setProperty('--image-left', frame.left + '%');
          stage.style.setProperty('--image-top', frame.top + '%');
        }
      }
      hero.dataset.detail = !reference?.mirrored && (url === entry.primary || url === entry.posPrimary) ? entry.detail || '' : '';
      hero.alt = product.title + ' · ' + (referenceLabel || label);
      for (const button of buttons) button.setAttribute('aria-pressed', String(button === active));
    }
    artworkButtons.replaceChildren(...buttons);
    artworkButtons.hidden = buttons.length === 1;
    show(...views[0],buttons[0]);
  }

  let swatchButton, customUpholstery, inventoryBuild;
  const selectedSwatches = {};
  function refresh() {
    const selections = Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
    if (selections.material === 'crypton' && selectedSwatches.fabric?.burchFile) {
      selections.burchSwatch = selectedSwatches.fabric.burchFile;
    }
    if (selections.material === 'leather' && selectedSwatches.leather?.carrollFile) {
      selections.carrollSwatch = selectedSwatches.leather.carrollFile;
    }
    const belted = selections.seatStyle === 'belted';
    const noBacklessBelt = panel.dataset.config.startsWith('brave-backless-') && selections.seatStyle === 'upholstered';
    const beltControl = controls.querySelector('input[name="txtur-belt"]')?.closest('fieldset');
    if (beltControl) beltControl.hidden = noBacklessBelt;
    if (noBacklessBelt) delete selections.belt;
    if (belted) {
      for (const key of ['material','fabricSwatch','leatherSwatch','burchSwatch','carrollSwatch']) delete selections[key];
    }
    if (product.seatStyles) controls.querySelector('.txtur-upholstery-controls').hidden = belted;
    const chosenLibrary = selections.material === 'leather' ? 'leather' : 'fabric';
    const chosenFile = selectedSwatches[chosenLibrary]?.file;
    if (!belted && chosenFile && !selections.burchSwatch && !selections.carrollSwatch)
      selections[chosenLibrary + 'Swatch'] = chosenFile;
    if (!belted && customUpholstery) {
      for (const key of ['fabricSwatch','leatherSwatch','burchSwatch','carrollSwatch']) delete selections[key];
      selections.customUpholstery = customUpholstery;
      selections.material = window.TXTURPricing.customUpholsteryRate(customUpholstery,pricing).unit === 'sq ft'
        ? 'leather' : 'crypton';
    }
    if (customCutControls) {
      const {section,length,width} = customCutControls;
      const blanks = window.TXTURPricing.tabletopCutOptions(product,pricing,selections.tableLeg);
      length.max = Math.max(0,...blanks.map(blank => blank.width));
      width.max = Math.max(0,...blanks.map(blank => blank.depth));
      if (section.open) selections.customCut = {
        width:length.valueAsNumber,depth:width.valueAsNumber,
      };
    }
    const {amount, detail, variant, deep, leather, wood, factoryPending, customCut} =
      window.TXTURPricing.quote(product, pricing, selections);
    inventoryBuild={variant,deep};
    const configuredTitle = deep ? product.title + ', Deep Seat' : product.title;
    const productHeading = panel.closest('[data-product], .product')?.querySelector('h1');
    if (productHeading && fields.depth) productHeading.textContent = configuredTitle;
    if (staffUpholstery) {
      staffUpholstery.hidden = belted || !variant;
      const fabricYards = deep ? variant?.deepFabricYards : variant?.fabricYards;
      const leatherArea = deep ? variant?.deepLeatherArea : variant?.leatherArea;
      const [fabric, leatherQuantity] = staffUpholstery.querySelectorAll('dd');
      fabric.textContent = fabricYards > 0 ? `${fabricYards} yd` : 'Not listed';
      leatherQuantity.textContent = leatherArea > 0 ? `${leatherArea} sq ft` : 'Not listed';
    }
    if (customCutControls?.section.open) {
      customCutControls.bracket.textContent = customCut ? 'Price bracket · ' + customCut.bracket : detail;
    }
    if (customCut) selections.top = customCut.top;
    if (gallery?.dataset.referenceOrientation && selections.orientation) {
      const mirror = selections.orientation !== gallery.dataset.referenceOrientation;
      gallery.classList.toggle('txtur-reference-mirrored', mirror);
      photoLabel.textContent = 'Reference photo · ' + selections.orientation;
    }
    if (product.legs || frameWood) {
      const frameSpecies = fields.wood?.value || start.wood;
      const selectedWood = frameWood ? (frameSpecies === 'Oak' ? 'White Oak' : frameSpecies) : wood;
      const clearOnly = !['German Beech','White Oak'].includes(selectedWood);
      const finishField = fields.legFinish;
      if (clearOnly || (finishSpecies && finishSpecies !== selectedWood)) finishField.value = 'Clear Coat';
      finishSpecies = selectedWood;
      selections.legFinish = finishField.value;
      finishField.disabled = clearOnly;
      if (varnishButton) {
        varnishButton.hidden = clearOnly;
        varnishPicker.querySelector('h2').textContent = `${selectedWood} Varnish Options`;
      } else {
        finishField.closest('label').hidden = clearOnly;
      }
      const shape = fields.legShape?.value || product.legs?.shapes[0];
      const finish = finishField.value;
      const filename = woodFinishFile(selectedWood,finish);
      const finishSrc = '/configurator/woods/' + encodeURIComponent(filename);
      if (fixedFinishSwatch && fixedFinishSwatch.getAttribute('src') !== finishSrc) {
        fixedFinishSwatch.src = finishSrc;
      }
      const drawing = document.createElement('span');
      drawing.className = 'txtur-leg-drawing';
      drawing.dataset.shape = shape;
      drawing.setAttribute('aria-hidden','true');
      const image = new Image();
      image.src = finishSrc;
      image.alt = `${finish} ${selectedWood}`;
      const caption = document.createElement('figcaption');
      caption.textContent = [shape || 'Frame', selectedWood, finish].join(' · ') +
        (selectedWood === 'White Oak' && finish !== 'Clear Coat' ? ' · Rendered swatch' : '');
      const visuals = document.createElement('div');
      visuals.className = 'txtur-leg-visuals';
      if (shape) visuals.append(drawing);
      visuals.append(image);
      legSpec.replaceChildren(visuals,caption);
    }
    updateTableWoodLinks?.();
    syncTableVarnish?.();
    if (varnishButton) varnishButton.textContent = 'Browse Varnish Options · ' + fields.legFinish.value;
    if (tableLegNote) {
      tableLegNote.hidden = selections.tableLeg !== 'wood';
      tableLegNote.textContent = `Wood legs · ${product.tableLegWood}`;
    }
    price.hidden = !Number.isFinite(amount);
    price.textContent = price.hidden ? '' : (Number.isInteger(amount) ? money : exactMoney).format(amount);
    note.textContent = detail;
    // The standard 24-inch reference remains available when the selected build
    // has no orderable SKU for its extension length or depth.
    const chaiseReference = !staffMode && product.chaiseExtensions && variant &&
      product.variants.find(build => build.layout === variant.layout && build.orientation === variant.orientation);
    updateArtwork(chaiseReference?.sku || variant?.sku ||
      ((product.variants?.length ?? 0) <= 1 ? start.sku || 'fixed-route' : null), variant, selections);
    const tabletopBuilds = product.tableVariants || product.tableSizes;
    const tabletopSize = product.tableVariants ? variant?.size : selections.top ?? product.tableSizes?.[0]?.name;
    const tabletopCodes = tabletopBuilds && new Set(tabletopBuilds
      .filter(build => (build.size || build.name) === tabletopSize).map(build => build.sku).filter(Boolean));
    panel.dataset.factorySku = factoryPending ? '' : tabletopCodes
      ? (tabletopCodes.size === 1 && (!customCut || customCut.bracket === customCut.top) ? [...tabletopCodes][0] : '')
      : (deep ? variant?.deepSku || '' : variant?.sku || '');
    const selectedTableSize = product.tableSizes?.find(option => option.name === selections.top)
      ?? product.tableSizes?.[0];
    const displayBuild = selectedTableSize ?? variant;
    const finishedBuild = customCut && displayBuild ? {...displayBuild,dimensions:{
      ...displayBuild.dimensions,width:customCut.width,depth:customCut.depth,
    }} : displayBuild;
    if (product.tableVariants || (staffMode && product.tableSizes)) {
      updateTableIllustrations(staffMode ? finishedBuild : variant,
        lvlTable ? (selections.finish==='white'?'Osmo White':'Osmo Clear') : selections.tableVarnish,
        staffMode ? customCut : null);
    } else if (variant) updateLayout(variant,deep);
    updateDimensions(finishedBuild,deep);
    specs.replaceChildren();
    for (const [key, label] of Object.entries({...variantFields, top:'Tabletop', tableLeg:'Leg Style', tableVarnish:'Tabletop Varnish', finish:'Finish', kickplate:'Kickplate', belt:'Belt color', material:'Upholstery'})) {
      if (sectionalPlan && (key === 'layout' || key === 'orientation')) continue;
      const field = fields[key];
      if (!field || (belted && key === 'material') || (noBacklessBelt && key === 'belt')) continue;
      const heading = document.createElement('dt');
      heading.textContent = label;
      const value = document.createElement('dd');
      value.textContent = (field.label || field.selectedOptions[0].text).replace(/ \(\+.*\)$/, '');
      if (key === 'belt') {
        const swatch = new Image();
        swatch.className = 'txtur-belt-swatch';
        swatch.alt = '';
        swatch.src = '/configurator/belts/' + field.value.toLowerCase() + '.webp';
        value.append(swatch);
      }
      specs.append(heading,value);
    }
    feel.replaceChildren();
    if (fields.insert || product.fixedFoam) {
      const spring = fields.insert?.value === 'spring';
      const icon = document.createElement('span');
      icon.className = spring ? 'txtur-insert spring' : 'txtur-insert foam';
      icon.setAttribute('aria-hidden','true');
      for (let i=0; i<3; i++) icon.append(document.createElement('i'));
      const description = document.createElement('div');
      const label = document.createElement('strong');
      label.textContent = spring ? 'Spring Core' : 'High-Tech Foam';
      const blurb = document.createElement('p');
      blurb.textContent = spring ? 'Pocketed steel springs in a high-tech foam chassis with a synthetic down foam topper.' : 'High-resilience, high-density microcellular foam.';
      description.append(label);
      if (!product.looseSeatFoam) description.append(blurb);
      feel.append(icon,description);
    }
    if (swatchButton) {
      swatchButton.textContent = leather ? 'Browse Leathers' : 'Browse Fabrics';

    }
    const custom = selections.customUpholstery;
    const customDescription = custom && [custom.vendor,custom.type,custom.color].join(' · ');
    const chosen = !custom && selectedSwatches[leather ? 'leather' : 'fabric'];
    if (staffMode && !belted && (chosen || custom)) selections.materialSourcing = custom ? {mode:'purchase'} : chosen.sourcing || {mode:'purchase'};
    printButton.disabled = !Number.isFinite(amount) && !document.body.classList.contains('txtur-product-review');
    printBuild = {
      title: configuredTitle,
      price: price.textContent || 'Pricing pending',
      dimensions: deep ? variant?.deepDimensions : finishedBuild?.dimensions,
      dimensionsText: dimensionsLine?.textContent.replace(/^Dimensions\s*[—–-]?\s*/, ''),
      swatch: chosen && [chosen.caption.textContent, chosen.image],
      rows: [
        printRow('Orientation', 'orientation', variant?.orientation),
        printRow('Cushion layout', 'layout', variant?.layout && layoutLabel(variant.layout)),
        printRow('Seat feel', 'insert', product.fixedFoam && 'High-Tech Foam'),
        printRow('Kickplate', 'kickplate'),
        printRow('Belt color', 'belt'),
        printRow('Seat depth', 'depth', variant?.dimensions?.seatDepth && 'Standard'),
        staffMode && selections.materialSourcing && {name:'Material source',selected:selections.materialSourcing.mode==='inventory' ? selections.materialSourcing.tu : 'Purchase new'},
        printRow('Chaise extension', 'chaiseExtension'),
        custom
          ? {name:'Custom upholstery',selected:customDescription,
              detail:window.TXTURPricing.customUpholsteryRate(custom,pricing).label}
          : selections.burchSwatch
          ? {name:'Upholstery',selected:'Burch Fabric',detail:chosen?.caption.textContent}
          : selections.carrollSwatch
            ? {name:'Upholstery',selected:'Carroll Leather',detail:chosen?.caption.textContent}
            : printRow('Upholstery', 'material', null, chosen?.caption.textContent),
        customCut ? {name:'Tabletop', selected:customCut.top} : printRow('Tabletop', 'top'),
        customCut && {name:'Custom cut', selected:window.TXTURPricing.formatTabletopCut(customCut)},
        tabletopMaterial && {name:'Tabletop material', selected:tabletopMaterial},
        (product.tableVariants || product.tableSizes) && displayBuild?.dimensions?.height &&
          {name:'Finished height', selected:`${displayBuild.dimensions.height}″`},
        printRow('Leg style', 'tableLeg'),
        printRow('Tabletop varnish', 'tableVarnish'),
        printRow('Leg shape', 'legShape', product.legs?.shapes[0]),
        printRow('Wood species', fields.legWood ? 'legWood' : 'wood',
          variant?.wood && variant.wood !== 'N/A' && variant.wood),
        printRow('Finish', fields.legFinish ? 'legFinish' : 'finish'),
      ].filter(Boolean),
    };
    const dimensions = deep ? finishedBuild?.deepDimensions : finishedBuild?.dimensions;
    const wrongPlanSize = plannerLine && (dimensions?.width !== plannerLine.width || dimensions?.depth !== plannerLine.depth ||
      (plannerLine.deepSeat!=null&&deep!==plannerLine.deepSeat) ||
      (plannerLine.chaiseExtension!=null&&Number(selections.chaiseExtension)!==plannerLine.chaiseExtension));
    const wrongPlanOrientation = plannerLine?.orientation && variant?.orientation !== plannerLine.orientation;
    const incomplete = staffMode && product.fabric && !belted && !chosen && !custom;
    const factoryHold = factoryPending && !(product.allowManualFactoryIdentification && variant);
    cartButton.disabled = !Number.isFinite(amount) || !window.TXTURCart || factoryHold || incomplete || wrongPlanSize || wrongPlanOrientation || Boolean(product.skuHold);
    if (incomplete && Number.isFinite(amount)) {
      note.textContent = 'Choose an upholstery swatch to add this item.';
    }
    if (wrongPlanSize) note.textContent = 'Choose the size shown in Planner Sale before adding this item.';
    if (wrongPlanOrientation) note.textContent = 'Choose the orientation shown in Planner Sale before adding this item.';
    if (product.skuHold) note.textContent = product.skuHold;
    cartLine = {
      product: panel.dataset.config,
      ...(staffMode && panel.dataset.productPath && {productPath:panel.dataset.productPath}),
      title: configuredTitle,
      amount,
      selections,
      swatch: chosen?.caption.textContent || '',
      details: printBuild.rows.map(({name, selected, detail}) =>
        [name, detail ? `${selected} · ${detail}` : selected]),
      ...(staffMode && {
        tagChoices: printBuild.rows.filter(({name,alternatives}) => alternatives?.length ||
          (product.fabric && !belted && ['Upholstery','Custom upholstery'].includes(name)))
          .map(({name}) => name),
        tagSizing: panel.dataset.config === '8-foot-block-sofa' ? 'Ask about sizing'
          : panel.dataset.config === 'sleek-wide-lounge-chair' ? 'Ask about width/depth'
          : (Object.keys(product.sizeLinks || {}).length > 1 ||
            new Set(product.tableVariants?.map(({size}) => size)).size > 1 ||
            product.tableSizes?.length > 1) ? 'Other sizes available' : '',
      }),
    };
    sample.hidden = !custom && !chosen && !pairedMaterials;
    if (custom) sample.textContent = 'Custom upholstery · ' + customDescription;

    if (!custom && !chosen && pairedMaterials) {
      const placeholder = document.createElement('div');
      placeholder.className = 'txtur-sample-placeholder';
      placeholder.textContent = leather ? 'Choose a leather swatch' : 'Choose a fabric swatch';
      const caption = document.createElement('strong');
      caption.textContent = 'Upholstery';
      sample.replaceChildren(placeholder, caption);
    }
    if (chosen && sample.firstChild !== chosen.image)
      sample.replaceChildren(chosen.image, chosen.caption);
    spec.hidden = Boolean(staffPreview) || (!specs.childElementCount && feel.hidden && sample.hidden && layout.hidden && legSpec.hidden);
    if (staffPreview) {
      staffPreview.replaceChildren();
      appendSpecVisuals(staffPreview, currentSpecVisuals());
      appendSpecRows(staffPreview, printBuild.rows);
    }
  }
  function printRow(name, key, fallback, detail) {
    const field = fields[key];
    const selected = field?.selectedOptions?.[0]?.text || field?.label || fallback;
    if (!selected) return null;
    const choices = field?.disabled ? [] : field?.choices ||
      Array.from(field?.options || [], option => [option.value, option.text]);
    const alternatives = choices.filter(([value]) => value !== field?.value).map(([, label]) => label);
    return {name, selected, detail, alternatives};
  }

  function openPrintSpecs(build) {
    const dialog = document.createElement('dialog');
    dialog.className = 'txtur-print-dialog';
    dialog.setAttribute('aria-label', 'Print Specs');
    dialog.dataset.format = 'sheet';
    dialog.innerHTML = `<div class="txtur-print-toolbar">
      <button type="button" data-print>Print / Save PDF</button>
      <button type="button" data-close>Close</button>
    </div><article class="txtur-print-page"></article>`;
    const page = dialog.querySelector('article');
    const paper = document.createElement('style');
    paper.textContent = '@page { size: letter; margin: 0; }';
    document.head.append(paper);
    const append = (parent, tag, value) => {
      const element = document.createElement(tag);
      element.textContent = value;
      parent.append(element);
      return element;
    };
    const header = document.createElement('header');
    page.append(header);
    append(header, 'h1', build.title);
    append(header, 'p', 'As shown');
    append(header, 'strong', build.price);
    if (build.photo) {
      const reference = append(page, 'figure', '');
      reference.className = 'txtur-print-reference';
      const image = append(reference, 'img', '');
      image.src = build.photo;
      image.alt = build.title;
      append(reference, 'figcaption', 'Reference photo');
    }
    const dimensions = build.dimensions || {};
    const width = dimensions.width;
    const feet = width && Math.floor(width / 12);
    const remainder = width && width % 12;
    const overall = [
      ['Height', dimensions.height && `${dimensions.height}″`],
      ['Width', width && `${width}″${feet ? ` (${feet}′${remainder ? ` ${remainder}″` : ''})` : ''}`],
      ['Depth', dimensions.depth && `${dimensions.depth}″`],
      ['Seat height', dimensions.seatHeight && `${dimensions.seatHeight}″`],
      ['Seat depth', dimensions.seatDepth && `${dimensions.seatDepth}″`],
    ].filter(([, value]) => value);
    const dimensionSummary = overall.map(([label, value]) => `${label} ${value}`).join(' · ') ||
      build.dimensionsText;
    if (dimensionSummary) {
      append(page, 'h2', 'Dimensions');
      append(page, 'p', dimensionSummary);
    }
    appendSpecVisuals(page,build.visuals);
    appendSpecRows(page,build.rows,true);
    append(page, 'footer', 'TXTUR.COM');
    dialog.querySelector('[data-print]').addEventListener('click', () => window.print());
    dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      paper.remove();
      dialog.remove();
      (productLayout?.querySelector('.study-live-specs-link') || printButton).focus();
    }, {once:true});
    document.body.append(dialog);
    dialog.showModal();
  }
  function appendSpecVisuals(container, visuals) {
    if (!visuals.length) return;
    const strip = document.createElement('div');
    strip.className = 'txtur-print-visuals';
    for (const [label, visual, kind] of visuals) {
      const figure = document.createElement('figure');
      if (kind) figure.dataset.visual = kind;
      const artwork = document.createElement('div');
      artwork.append(visual.cloneNode(true));
      const caption = document.createElement('figcaption');
      caption.textContent = label;
      figure.append(artwork,caption);
      if (container === staffPreview && kind === 'upholstery') {
        const swatch = artwork.querySelector('img');
        if (swatch) {
          const preview = document.createElement('button');
          preview.type = 'button';
          preview.className = 'txtur-swatch-expand';
          preview.textContent = 'View larger';
          preview.setAttribute('aria-haspopup','dialog');
          preview.addEventListener('click', () => window.TXTURViewSwatch(swatch, label, preview));
          figure.append(preview);
        }
      }
      strip.append(figure);
    }
    container.append(strip);
  }
  function appendSpecRows(container, rows, showAlternatives = false) {
    if (!rows.length) return;
    const heading = document.createElement('h2');
    heading.textContent = 'Configuration';
    const list = document.createElement('dl');
    for (const row of rows) {
      const entry = document.createElement('div');
      const name = document.createElement('dt');
      name.textContent = row.name;
      const selected = document.createElement('dd');
      selected.textContent = row.selected;
      if (row.detail) {
        const detail = document.createElement('b');
        detail.textContent = row.detail;
        selected.append(detail);
      }
      if (showAlternatives && row.alternatives?.length) {
        const alternatives = document.createElement('small');
        alternatives.textContent = `Also available: ${row.alternatives.join(', ')}`;
        selected.append(alternatives);
      }
      entry.append(name,selected);
      list.append(entry);
    }
    container.append(heading,list);
  }
  function currentSpecVisuals() {
    const legs = legSpec.querySelector('.txtur-leg-visuals')?.cloneNode(true);
    legs?.querySelectorAll('.study-illustration-source').forEach(source => source.remove());
    const tabletop = layout.querySelector('.txtur-leg-visuals')?.cloneNode(true);
    tabletop?.querySelectorAll('.study-illustration-source').forEach(source => source.remove());
    return [
      ['Tabletop', tabletop],
      ['Cushion layout', layout.querySelector('.study-plan') || layout.querySelector('.txtur-sectional-plan, .txtur-cushions')],
      ['Seat insert', feel.querySelector('.study-insert') || feel.querySelector('.txtur-insert')],
      ['Leg and finish', legs, 'finish'],
      fields.kickplate && [fields.kickplate.value + ' kickplate', hardwareIcon('kickplate',fields.kickplate.value)],
      fields.belt && [fields.belt.value + ' belt', specs.querySelector('.txtur-belt-swatch'), 'belt'],
      ...(printBuild.swatch ? [[...printBuild.swatch, 'upholstery']] : []),
    ].filter(entry => entry?.[1]);
  }
  printButton.addEventListener('click', () => {
    const photo = gallery?.querySelector('img.main');
    openPrintSpecs({...printBuild, visuals:currentSpecVisuals(), photo: photo?.currentSrc || photo?.src});
  });

  function openCustomUpholstery(trigger) {
    const dialog = document.createElement('dialog');
    dialog.className = 'txtur-swatches txtur-custom-upholstery';
    dialog.setAttribute('aria-label','Custom Upholstery');
    dialog.innerHTML = `<header><h2>Custom Upholstery</h2><button type="button">Cancel</button></header>
      <form><div class="txtur-options">
      <label>Vendor<input name="vendor" required maxlength="100"></label>
      <label>Type<input name="type" required maxlength="100"></label>
      <label>Color<input name="color" required maxlength="100"></label>
      <label>Grade or paid cost<select name="grade">
      <option value="crypton">Crypton Home</option><option value="burch">Burch</option>
      <option value="carroll">Carroll Leather</option><option value="moore">Moore &amp; Giles</option>
      <option value="paid">Custom paid cost</option></select></label>
      <label data-paid hidden>Paid cost ($)<input name="cost" type="number" min="0" step="0.01"></label>
      <label data-paid hidden>Cost unit<select name="unit"><option value="yard">Per yard</option>
      <option value="sq ft">Per square foot</option></select></label>
      </div>
      <button class="txtur-add-cart">Apply custom upholstery</button></form>`;
    const form = dialog.querySelector('form');
    for (const [key,value] of Object.entries(customUpholstery || {}))
      if (form.elements[key]) form.elements[key].value = value;
    function updateCostFields() {
      const paid = form.elements.grade.value === 'paid';
      for (const field of form.querySelectorAll('[data-paid]')) field.hidden = !paid;
      form.elements.cost.required = paid;
    }
    form.elements.grade.addEventListener('change',updateCostFields);
    updateCostFields();
    dialog.querySelector('header button').addEventListener('click',()=>dialog.close());
    dialog.addEventListener('close',()=>{dialog.remove(); trigger.focus();},{once:true});
    form.addEventListener('submit',event=>{
      event.preventDefault();
      const {vendor,type,color,grade,unit,cost} = Object.fromEntries(new FormData(form));
      if (![vendor,type,color].every(value => value.trim())) return;
      customUpholstery = {vendor:vendor.trim(),type:type.trim(),color:color.trim(),grade,
        ...(grade === 'paid' && {unit,cost:Number(cost)})};
      refresh();
      dialog.close();
    });
    document.body.append(dialog);
    dialog.showModal();
  }
  if (product.fabric) {
    swatchButton = document.createElement('button');
    swatchButton.type = 'button';
    controlGroup.append(swatchButton);
    if (staffMode) {
      const customButton = document.createElement('button');
      customButton.type = 'button';
      customButton.textContent = 'Custom Upholstery';
      customButton.setAttribute('aria-haspopup','dialog');
      customButton.addEventListener('click', () => openCustomUpholstery(customButton));
      swatchButton.after(customButton);
    }
    window.TXTURSwatchPicker(swatchButton,
      () => fields.material?.value === 'leather' ? (selectedSwatches.leather?.carrollFile ? 'carroll' : 'leather') : selectedSwatches.fabric?.burchFile ? 'burch' : 'fabric',
      (library, swatch, name, image, sourcing) => {
        customUpholstery = undefined;
        const selected = image.cloneNode();
        selected.alt = name;
        selected.loading = 'eager';
        const caption = document.createElement('strong');
        caption.textContent = name;
        selectedSwatches[library === 'burch' ? 'fabric' : library === 'carroll' ? 'leather' : library] = {
          image:selected,caption,file:swatch.file,sourcing,...(library === 'burch' && {burchFile:swatch.file}),
          ...(library === 'carroll' && {carrollFile:swatch.file}),
        };
        refresh();
      },{burch:true,carroll:true,...(staffMode&&{inventoryContext:library=>{
        const variant=inventoryBuild?.variant,deep=inventoryBuild?.deep;
        const leather=['leather','carroll'].includes(library);
        const key=leather?'leatherArea':'fabricYards';
        const perUnit=variant?.[deep?(leather?'deepLeatherArea':'deepFabricYards'):key];
        return {perUnit,quantity:cartQuantity?.valueAsNumber??1,pricing,quote:window.TXTURPricing.quote};
      }})});
  }
  if (armSwitch) {
    for (const photo of gallery?.querySelectorAll('img.main, .study-photo-sequence > img') || []) {
      const showUnavailable = () => {
        const placeholder = document.createElement('div');
        placeholder.className = 'product-image-pending';
        placeholder.textContent = 'Reference photo unavailable';
        photo.replaceWith(placeholder);
      };
      if (photo.complete && !photo.naturalWidth) showUnavailable();
      else photo.addEventListener('error', showUnavailable, {once:true});
    }
    const key = 'txtur-sofa-system-arm-transfer';
    let transfer;
    try {
      transfer = JSON.parse(sessionStorage.getItem(key));
      sessionStorage.removeItem(key);
    } catch {}
    if (transfer?.target === location.pathname + location.search) {
      const skipped = [];
      for (const [name, value] of Object.entries(transfer.options || {})) {
        const field = fields[name];
        const valid = field?.choices?.some(([candidate]) => candidate === value) ||
          (field?.options && Array.from(field.options).some(option => option.value === value));
        if (valid) field.value = value;
        else if (value) skipped.push(name);
      }
      for (const [library, swatch] of Object.entries(transfer.swatches || {})) {
        const base = library === 'leather' ? (swatch.carrollFile ? '/configurator/carroll/' : '/configurator/leathers/') : swatch.burchFile ? '/configurator/burch/' : '/configurator/fabrics/';
        if (!['leather', 'fabric'].includes(library) || !swatch.src.startsWith(base)) continue;
        const image = new Image();
        image.src = swatch.src;
        image.alt = swatch.name;
        const caption = document.createElement('strong');
        caption.textContent = swatch.name;
        selectedSwatches[library] = {image, caption,file:swatch.file,sourcing:swatch.sourcing,...(swatch.burchFile && {burchFile:swatch.burchFile}),...(swatch.carrollFile && {carrollFile:swatch.carrollFile})};
      }
      if (skipped.length) {
        const warning = armSwitch.querySelector('[data-arm-transfer-note]');
        const labels = {depth:'seat depth', layout:'cushion layout', orientation:'orientation',
          legShape:'leg shape', legWood:'wood species', legFinish:'finish', chaiseExtension:'chaise extension',
          material:'upholstery', insert:'seat feel'};
        warning.textContent = `Review ${skipped.map(name => labels[name] || name).join(', ')}. ` +
          'The previous selection is unavailable in this arm style.';
        warning.hidden = false;
      }
    }
    armSwitch.addEventListener('click', event => {
      const target = event.target.closest('a');
      if (!target || target.getAttribute('aria-current') === 'page' ||
          event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const options = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value]));
      const swatches = Object.fromEntries(Object.entries(selectedSwatches).map(([library, item]) =>
        [library, {src:new URL(item.image.src).pathname, name:item.caption.textContent,file:item.file,burchFile:item.burchFile,carrollFile:item.carrollFile,sourcing:item.sourcing}]));
      try {
        sessionStorage.setItem(key, JSON.stringify({target:target.pathname + target.search, options, swatches}));
      } catch {}
    });
  }
  if (emailQuoteLine || location.hash.startsWith('#showroom=')) {
    const options = emailQuoteLine?.options ||
      (await import('./showroom-qr/configured-tag.mjs')).readConfiguration(location.hash);
    if (emailQuoteLine && cartQuantity) cartQuantity.value=emailQuoteLine.quantity;
    if (options) {
      const skipped = [];
      function restore(name,value) {
        const field = fields[name];
        const valid = field?.choices?.some(([candidate]) => candidate === value) ||
          Array.from(field?.options || []).some(option => option.value === value);
        if (valid) field.value = value;
        else skipped.push(name);
      }
      // Table leg choices depend on the selected tabletop.
      if (options.top) {
        restore('top',options.top);
        if (product.tableVariants) {
          fields.top?.dispatchEvent?.(new Event('change'));
        }
      }
      const swatchKeys = ['fabricSwatch','leatherSwatch','burchSwatch','carrollSwatch'];
      for (const [name,value] of Object.entries(options)) {
        if (name !== 'top' && name !== 'materialSourcing' && !swatchKeys.includes(name)) restore(name,value);
      }
      const libraries = [
        ['burchSwatch','fabric','burch','burch-swatches.json'],
        ['carrollSwatch','leather','carroll','carroll-swatches.json'],
        ['fabricSwatch','fabric','fabrics','swatches.json'],
        ['leatherSwatch','leather','leathers','leathers.json'],
      ];
      if (fields.legFinish) finishSpecies = undefined;
      const activeLibrary = fields.material?.value === 'leather' ? 'leather' : 'fabric';
      const requested = libraries.find(([key,kind]) => kind === activeLibrary && options[key]);
      if (!requested && swatchKeys.some(key => options[key])) skipped.push('upholstery swatch');
      if (requested && product.fabric) {
        const [key,kind,directory,file] = requested;
        try {
          const catalog = await fetch('/configurator/' + file).then(response => response.json());
          const swatch = catalog.find(sample => sample.file === options[key]);
          if (!swatch) throw Error('Swatch unavailable');
          const image = new Image();
          const caption = document.createElement('strong');
          caption.textContent = `${swatch.pattern} · ${swatch.color}`;
          image.alt = caption.textContent;
          image.src = '/configurator/' + directory + '/' + swatch.file.split('/').map(encodeURIComponent).join('/');
          selectedSwatches[kind] = {image,caption,file:swatch.file,sourcing:emailQuoteLine ? options.materialSourcing : undefined,
            ...(key === 'burchSwatch' && {burchFile:swatch.file}),
            ...(key === 'carrollSwatch' && {carrollFile:swatch.file})};
        } catch {
          skipped.push('upholstery swatch');
        }
      }
      if (skipped.length) {
        const notice = document.createElement('p');
        notice.textContent = emailQuoteLine ?
          'Some choices from the email are unavailable. Review the selected options below.' :
          'Some choices from this showroom tag are unavailable. Review the selected options below.';
        notice.setAttribute('role','status');
        controls.before(notice);
      }
    }
  }
  refresh();
})().catch(console.error);
