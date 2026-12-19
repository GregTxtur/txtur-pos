(() => {
  const namespace = 'http://www.w3.org/2000/svg';
  function drawing(source, viewBox, className, artwork) {
    if (!source || source.classList.contains('study-illustration-source')) return;
    const svg = document.createElementNS(namespace, 'svg');
    svg.setAttribute('viewBox', viewBox);
    svg.setAttribute('class', 'study-illustration ' + className);
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    svg.innerHTML = artwork;
    source.before(svg);
    source.classList.add('study-illustration-source');
  }

  function insert(source) {
    if (!source) return;
    const coil = source.classList.contains('spring');
    const coils = Array.from({length:3}, (_, i) => {
      const x = 14 + i * 12;
      return `<path class="study-stroke" d="M${x} 29 c-5 2 -5 4 0 5 s5 3 0 5 -5 3 0 5"/>`;
    }).join('');
    drawing(source, '0 0 64 60', 'study-insert', `
      <path class="study-frame" d="M6 25 L49 25 59 19 59 42 49 49 6 49 Z"/>
      <path class="study-seat" d="M6 25 L16 18 59 18 49 25 Z"/>
      <path class="study-guide" d="M49 25 V49 M49 34 L59 28 M49 42 L59 36"/>
      ${coil ? coils : '<path class="study-guide" d="M9 33 H46 M9 40 H46"/><path class="study-stroke" d="M15 29 h3 m8 0 h3 m8 0 h3 M15 44 h3 m8 0 h3 m8 0 h3"/>'}
    `);
  }

  function leg(source) {
    if (!source) return;
    const round = /round/i.test(source.dataset.shape || '');
    const block = /block/i.test(source.dataset.shape || '');
    drawing(source, '0 0 42 64', 'study-leg', block ? `
      <path class="study-back" d="M5 26 L14 20 H37 L29 26 Z"/>
      <path class="study-frame" d="M5 26 H29 V50 H5 Z"/>
      <path class="study-seat" d="M29 26 L37 20 V44 L29 50 Z"/>
      <path class="study-guide" d="M11 31 V45 M22 31 V45"/>
    ` : round ? `
      <ellipse class="study-back" cx="21" cy="9" rx="12" ry="4"/>
      <path class="study-frame" d="M9 9 Q21 15 33 9 L25 55 Q21 59 17 55 Z"/>
      <path class="study-guide" d="M14 14 L19 53 M27 14 L23 53"/>
      <path class="study-stroke" d="M12 59 H30"/>
    ` : `
      <path class="study-back" d="M7 11 L16 5 H34 L27 11 Z"/>
      <path class="study-frame" d="M7 11 H27 L24 55 H12 Z"/>
      <path class="study-seat" d="M27 11 L34 5 30 49 24 55 Z"/>
      <path class="study-guide" d="M13 16 L16 51 M21 16 L20 49"/>
      <path class="study-stroke" d="M10 59 H31"/>
    `);
  }

  window.TXTURSpecIllustrations = {insert, leg, tabletop, tableSupport};

  const product = document.querySelector('.txtur-product-review .product');
  if (!product) return;

  const config = product.querySelector('.txtur-config');
  const continuousBack = /^clive-(?:studio|7-foot|8-foot)-sofa$/.test(config?.dataset.config || '');
  const shopPage = Boolean(product.closest('#main'));
  const options = product.querySelector('.txtur-options');
  if (!options) return;


  function plan(source) {
    if (!source || source.classList.contains('study-illustration-source')) return;
    const looseBacks = source.querySelectorAll('.txtur-back-row span').length;
    const backs = looseBacks || (continuousBack ? 1 : 0);
    const seats = [...source.querySelectorAll('.txtur-seat-row span')];
    if (!backs || !seats.length) return;
    const chaise = seats.findIndex(seat => seat.classList.contains('txtur-chaise-extension'));
    const left = chaise === 0;
    const long = seats[chaise]?.style.minHeight === '2.2rem';
    const end = chaise < 0 ? 68 : long ? 109 : 99;
    const gap = 3;
    const bayWidth = (164 - (backs - 1) * gap) / backs;
    const leftEdge = 27 + bayWidth + 4;
    const rightEdge = 191 - bayWidth - 4;
    const body = 'M15 18 Q15 13 21 13 H197 Q203 13 203 18 V';
    const frame = chaise < 0
      ? body + '64 Q203 69 197 69 H21 Q15 69 15 64 Z'
      : body + (left
        ? `64 Q203 69 197 69 H${leftEdge} V${end - 5} Q${leftEdge} ${end} ${leftEdge - 5} ${end} H21 Q15 ${end} 15 ${end - 5} Z`
        : `${end - 5} Q203 ${end} 197 ${end} H${rightEdge + 5} Q${rightEdge} ${end} ${rightEdge} ${end - 5} V69 H21 Q15 69 15 64 Z`);
    const cushions = (count, y, nominalHeight, baseClass) => Array.from({length:count}, (_, index) => {
      const isSeat = baseClass === 'study-seat';
      const isChaise = isSeat && index === chaise;
      const isBench = isSeat && chaise >= 0 && count === 2 && backs === 3;
      const width = isBench ? (isChaise ? bayWidth : 2 * bayWidth + gap)
        : (164 - (count - 1) * gap) / count;
      const x = isBench ? (index === 0 ? 27 : 191 - width) : 27 + index * (width + gap);
      const height = isChaise ? end - y - 5 : nominalHeight;
      return `<rect class="${baseClass}" x="${x}" y="${y}" width="${width}" height="${height}" rx="3"/>`;
    }).join('');
    drawing(source, chaise < 0 ? '0 0 218 82' : '0 0 218 120',
      chaise < 0 ? 'study-plan study-plan-flat' : 'study-plan', `
      <path class="study-frame" d="${frame}"/>
      <path class="study-guide" d="M21 23 V60 M197 23 V60 M27 17 H191"/>
      ${cushions(backs, 21, 15, 'study-back')}
      ${cushions(seats.length, 39, 25, 'study-seat')}
    `);
  }

  function tabletop(source) {
    if (!source) return;
    const {shape, scale, width, depth} = source.dataset;
    const factor = Math.min(66 / Number(scale), 36 / Number(source.dataset.maxDepth));
    const actualWidth = Number(width) * factor;
    const actualHeight = Number(depth) * factor;
    if (!Number.isFinite(actualWidth + actualHeight) || actualWidth <= 0 || actualHeight <= 0) return;
    const x = 36 - actualWidth / 2;
    const y = 20 - actualHeight / 2;
    const top = shape === 'round' || shape === 'oval'
      ? `<ellipse class="study-back" cx="36" cy="20" rx="${actualWidth / 2}" ry="${actualHeight / 2}"/>`
      : `<rect class="study-back" x="${x}" y="${y}" width="${actualWidth}" height="${actualHeight}" rx="1.7"/>`;
    drawing(source, '0 0 72 40', 'study-table-plan', top);
  }

  function tableSupport(source) {
    if (!source) return;
    const steel = source.dataset.leg === 'steel';
    drawing(source, '0 0 68 40', 'study-table-support', steel ? `
      <path class="study-seat study-steel-leg" d="M13 10 H19 L10 36 H7 Z M49 10 H54 L57 36 H54 Z"/>
      <path class="study-back" d="M5 7 H62 V11 H5 Z"/>
    ` : `
      <path class="study-back" d="M11 10 H16 L12 36 H9 Z M50 10 H55 L55 36 H52 Z"/>
      <path class="study-seat" d="M11 10 H55 V16 H11 Z"/>
      <path class="study-back" d="M5 7 H62 V11 H5 Z"/>
    `);
  }

  const live = document.createElement('aside');
  live.className = 'study-live-preview';
  live.setAttribute('aria-label', 'Live configuration preview');
  live.hidden = true;
  live.innerHTML = `<div class="study-live-title"><strong></strong><span data-live-price></span><p class="study-live-dimensions" hidden></p></div>
    <div class="study-live-cells">
      <div class="study-live-cell" data-cell="layout"><div></div><span></span></div>
      <div class="study-live-cell" data-cell="insert"><div></div><span></span></div>
      <div class="study-live-cell" data-cell="legs"><div></div><span></span></div>
      <div class="study-live-cell" data-cell="belt" hidden><div></div><span></span></div>
      <div class="study-live-cell" data-cell="upholstery"><div></div><span></span><button type="button" class="txtur-swatch-expand" aria-label="View larger" title="View larger" aria-haspopup="dialog" hidden>View larger</button></div>
    </div><button type="button" class="study-live-specs-link">View / Print Full Specs</button>`;
  options.before(live);
  const legDetail = document.createElement('small');
  legDetail.className = 'study-live-leg-detail';
  if (shopPage) live.querySelector('[data-cell="legs"]').append(legDetail);
  const productTitle = product.querySelector('h1').textContent;
  const liveTitle = live.querySelector('.study-live-title strong');
  const kind = productTitle.toLowerCase().match(/\b(loveseat|sofa|sectional|chair|ottoman|bench|stool|desk|table|bed)\b/)?.[1] || 'piece';
  const marker = document.createElement('div');
  marker.className = 'study-live-marker';
  live.before(marker);
  function updateTitle() {
    const pinned = getComputedStyle(live).position === 'sticky' &&
      marker.getBoundingClientRect().bottom <= parseFloat(getComputedStyle(live).top);
    const title = pinned ? productTitle : `Configure your ${kind}`;
    if (liveTitle.textContent !== title) liveTitle.textContent = title;
  }
  addEventListener('scroll', updateTitle, {passive:true});
  addEventListener('resize', updateTitle);
  updateTitle();
  const price = product.querySelector('.txtur-price');
  const livePrice = live.querySelector('[data-live-price]');
  const basePrice = price.textContent.trim();
  const liveDimensions = live.querySelector('.study-live-dimensions');
  const print = live.querySelector('.study-live-specs-link');
  print.addEventListener('click', () => product.querySelector('.txtur-print-trigger')?.click());
  const cells = Object.fromEntries(Array.from(live.querySelectorAll('[data-cell]'), cell =>
    [cell.dataset.cell, {art:cell.firstElementChild, caption:cell.querySelector(':scope > span')}]));
  const expandSwatch = live.querySelector('.txtur-swatch-expand');
  expandSwatch.addEventListener('click', () => {
    const image = cells.upholstery.art.querySelector('img');
    if (image) window.TXTURViewSwatch(image, cells.upholstery.caption.textContent, expandSwatch);
  });
  function updateCell(cell, artwork, caption) {
    const signature = artwork.map(node => node.outerHTML).join('');
    if (cell.signature !== signature) {
      cell.signature = signature;
      cell.art.replaceChildren(...artwork.map(node => node.cloneNode(true)));
    }
    if (cell.caption.textContent !== caption) cell.caption.textContent = caption;
  }
  const header = document.querySelector('.site-header');
  if (header) {
    const measure = () => live.style.setProperty('--study-header-height', header.offsetHeight + 'px');
    new ResizeObserver(measure).observe(header);
    measure();
  }
  function refreshLive(specs) {
    const plan = specs.querySelector('.study-plan,.txtur-sectional-plan');
    const tablePlan = specs.querySelector('.txtur-layout .study-table-plan');
    const tabletopSwatch = specs.querySelector('.txtur-layout .txtur-leg-visuals img');
    live.classList.toggle('study-table-live', Boolean(tablePlan));
    const depthLabel = specs.querySelector('.txtur-depth-spec:not([hidden]) strong')?.textContent;
    const chosen = key => options.querySelector(`[name="txtur-${key}"]:checked`)?.value;
    const orientation = chosen('orientation');
    const deep = chosen('depth') === 'deep';
    const cushion = options.querySelector('[name="txtur-layout"]:checked')?.parentElement.textContent.trim();
    const size = options.querySelector('.txtur-table-controls select')?.selectedOptions[0]?.textContent ||
      (product.querySelector('.txtur-table-material') && options.querySelector('select')?.selectedOptions[0]?.textContent);
    const geometry = [cushion, orientation, deep ? 'Deep (+4″)' : depthLabel, size].filter(Boolean).join(' · ');
    if (live.dataset.depth !== (deep ? 'deep' : 'standard')) live.dataset.depth = deep ? 'deep' : 'standard';
    cells.layout.art.parentElement.hidden = !plan && !geometry;
    updateCell(cells.layout, tablePlan ? [tablePlan] : plan ? [plan] : [],
      geometry || 'Cushion layout');
    const insert = specs.querySelector('.study-insert');
    cells.insert.art.parentElement.hidden = !insert;
    updateCell(cells.insert, insert ? [insert] : [],
      specs.querySelector('.txtur-feel-detail strong')?.textContent || 'Seat insert');
    const legs = Array.from(specs.querySelectorAll('.txtur-leg-spec .study-leg, .txtur-leg-spec .study-table-support, .txtur-leg-spec .txtur-leg-visuals img'));
    const legStyle = options.querySelector('[name="txtur-tableLeg"]:checked')?.parentElement.textContent.trim();
    cells.legs.art.parentElement.hidden = !legs.length && !legStyle;
    const legCaption = specs.querySelector('.txtur-leg-spec figcaption')?.textContent || legStyle || 'Leg finish';
    const [legName, species, finish] = legCaption.split(' · ');
    const splitLegCaption = shopPage && Boolean(specs.querySelector('.txtur-leg-spec .txtur-leg-drawing') && species && finish);
    updateCell(cells.legs, legs, splitLegCaption ? legName : legCaption);
    if (shopPage) {
      const detail = splitLegCaption ? [species === 'German Beech' ? 'Beech' : species, finish].join(' · ') : '';
      if (legDetail.textContent !== detail) legDetail.textContent = detail;
    }
    const belt = specs.querySelector('.txtur-belt-swatch');
    cells.belt.art.parentElement.hidden = !belt;
    updateCell(cells.belt, belt ? [belt] : [], belt ? belt.parentElement.textContent.trim() + ' belt' : '');
    const swatch = tabletopSwatch || specs.querySelector('.txtur-sample:not([hidden]) img');
    if (expandSwatch.hidden === Boolean(swatch)) expandSwatch.hidden = !swatch;
    const upholstered = options.querySelector('.txtur-upholstery-controls');
    cells.upholstery.art.parentElement.hidden = !upholstered && !tabletopSwatch;
    updateCell(cells.upholstery, swatch ? [swatch] : [], tabletopSwatch
      ? [tabletopSwatch.alt, options.querySelector('.txtur-table-varnish-trigger')?.textContent ||
        (tabletopSwatch.alt === 'German Beech LVL' ? 'Osmo Clear' : '')].filter(Boolean).join(' · ')
      : swatch ? specs.querySelector('.txtur-sample strong')?.textContent || swatch.alt : 'Choose a swatch');
    live.querySelector('.study-live-cells').hidden = Object.values(cells).every(cell => cell.art.parentElement.hidden);
    const currentPrice = price.hidden ? 'Pricing pending' : price.textContent.trim() || basePrice;
    const printButton = product.querySelector('.txtur-print-trigger');
    const disabled = !printButton || printButton.disabled;
    if (print.disabled !== disabled) print.disabled = disabled;
    if (livePrice.textContent !== currentPrice) livePrice.textContent = currentPrice;
    const dimensions = specs.dataset.overallDimensions;
    const dimensionsText = dimensions ? `Overall dimensions · ${dimensions}` : '';
    if (liveDimensions.textContent !== dimensionsText) liveDimensions.textContent = dimensionsText;
    if (liveDimensions.hidden === Boolean(dimensionsText)) liveDimensions.hidden = !dimensionsText;
    if (live.hidden) { live.hidden = false; updateTitle(); }
  }

  function refreshIllustrations() {
    const specs = product.querySelector('.txtur-spec');
    if (!specs) return;
    plan(specs.querySelector('.txtur-cushions'));
    insert(specs.querySelector('.txtur-insert'));
    leg(specs.querySelector('.txtur-leg-drawing'));
    tabletop(specs.querySelector('.txtur-table-footprint'));
    tableSupport(specs.querySelector('.txtur-table-supports'));
    refreshLive(specs);
  }
  new MutationObserver(refreshIllustrations).observe(product, {childList:true, subtree:true});
  refreshIllustrations();
})();
