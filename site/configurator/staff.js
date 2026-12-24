(async () => {
  const status = document.querySelector('[data-status]');
  const results = document.querySelector('[data-results]');
  const breadcrumb = document.querySelector('[data-breadcrumb]');
  const search = document.querySelector('[data-search]');
  const current = new URL(location.href);
  const params = current.searchParams;
  const catalogHome=!params.has('category')&&!params.has('product')&&!params.has('sofaSystem')&&!params.has('plan');
  if(catalogHome){document.querySelector('.staff-catalog-home')?.setAttribute('aria-current','page');document.querySelector('[data-catalog] > h1')?.classList.add('staff-visually-hidden');}
  if(params.has('plan')){
    await window.TXTURCart?.plannerReady;
    if(!window.TXTURCart?.plannerLine())return;
  }
  if (params.has('product') && current.hash.startsWith('#showroom=') && !window.TXTURStaffAuthenticated) {
    const main = document.querySelector('.staff-main');
    main.hidden = true;
    await new Promise(resolve => document.addEventListener('txtur:staff-authenticated', resolve, {once:true}));
    main.hidden = false;
  }
  const normalize = value => value.toLowerCase().replace(/(\d+)\s*(?:′|'|[- ]?(?:foot|feet|ft))/g, '$1 ')
    .replace(/[^a-z0-9]+/g, ' ').trim();
  function link(values) {
    const url = new URL(current.pathname, current.origin);
    for (const [key, value] of Object.entries(values)) if (value) url.searchParams.set(key, value);
    return url.href;
  }
  function tile(name, values, photo, price, photoMockup) {
    const card = document.createElement('a');
    card.href = link(values);
    if (photo) {
      const image = document.createElement('img');
      image.src = photo;
      image.alt = '';
      image.loading = 'lazy';
      const productPath = values.product || '';
      const framing = /^\/collections\/custom-(?:beech|lvl|white-oak)-(coffee-table|side-table|desk)\/$/.exec(productPath);
      if (framing) {
        const frame = document.createElement('div');
        frame.className = 'staff-table-preview staff-table-preview--' + (framing[1] === 'side-table' ? 'side' : 'wide');
        frame.append(image);
        card.append(frame);
      } else {
        card.append(image);
      }
    }
    const title = document.createElement('strong');
    title.textContent = name;
    card.append(title);
    if (photoMockup) card.append(mockupNote());
    if (price) {
      const detail = document.createElement('span');
      detail.textContent = price;
      card.append(detail);
    }
    return card;
  }
  function mockupNote() {
    const note = document.createElement('small');
    note.textContent = 'Product mockup · Final render pending';
    return note;
  }
  const categoryArt = {
    sofas: '<path d="M25 43V27h110v16M80 27v25M25 62V43l-8 4v29h126V47l-8-4v19M25 62h110M29 76l-1 9m103-9 1 9"/><path d="M28 62v-4q0-6 8-6h88q8 0 8 6v4m-52-9v9"/>',
    sleepers: '<path d="M42 62h17L42 79h17m7-38h23L66 64h23m8-50h27L97 41h27" stroke-width="5"/>',
    sectionals: '<path d="M31 10h98v76H97V42H31zM31 20h88v66M53 20v22m22-22v22m22-22v22m0 0h22m-22 22h22"/>',
    lounge: '<path d="M55 45V24h50v21m-50 15v-8h50v8M55 45l-14-5v32h78V40l-14 5v15H55zM49 72l-2 12m64-12 2 12"/>',
    ottomans: '<rect x="35" y="31" width="90" height="29" rx="9"/><path d="M38 60h84v10H38zm8 10v14m68-14v14"/>',
    dining: '<g transform="translate(0,-8)"><path d="M52 34q0-8 9-11 19-9 38 0 9 3 9 11l-2 8H54Zm12 8-3 11m35-11 3 11M51 61q0-8 29-8t29 8H51Zm6 1-4 33m50-33 4 33m-49-16h44"/></g>',
    stools: '<rect x="49" y="17" width="62" height="13" rx="6"/><path d="m56 30-9 55m57-55 9 55m-62-23h58"/>',
    tables: '<path d="m28 34 86-8 27 10-87 10zm0 0v7l26 12 87-10v-7M35 45l-8 34m35-27-3 32m60-39 5 35m9-35 9 28"/>',
    bedroom: '<path d="M31 55V23h98v32M51 24v13m29-13v13m29-13v13M26 70l7-17h94l7 17zm0 0v10h108V70M32 80v7m96-7v7M40 53v-9h34v9m12 0v-9h34v9"/>',
    outdoor: '<path d="M89 31a20 20 0 1 1 31 25M104 10V5m21 12 5-5m5 20h7m-10 16 6 3"/><path d="M44 74a13 13 0 1 1 3-26 21 21 0 0 1 39 1 13 13 0 1 1 3 25Z"/>',
  };
  function categoryTile(key, name) {
    const card = tile(name, {category:key});
    const art = categoryArt[key];
    if (art) {
      card.classList.add('staff-category-tile');
      const panel = document.createElement('span');
      panel.className = 'staff-category-art';
      panel.setAttribute('aria-hidden','true');
      panel.innerHTML = `<svg viewBox="0 0 160 96" focusable="false">${art}</svg>`;
      card.prepend(panel);
    }
    return card;
  }
  async function readPage(url) {
    const response = await fetch(url);
    if (!response.ok) throw Error('Could not load the catalog. Refresh to try again.');
    return new DOMParser().parseFromString(await response.text(), 'text/html');
  }
  try {
    const fromSofaSystem = params.get('sofaSystem') === '1';
    if (fromSofaSystem && !params.has('product')) {
      const response = await fetch('/configurator/sofa-system-menu.json');
      if (!response.ok) throw Error('Could not load Sofa System. Refresh to try again.');
      const menu = await response.json();
      const view = document.querySelector('[data-catalog]');
      view.querySelector('h1').textContent = 'Sofa System';
      search.closest('label').hidden = true;
      breadcrumb.hidden = true;
      document.querySelector('[data-sofa-system]')?.setAttribute('aria-current', 'page');
      results.className = 'staff-system-menu';
      for (const group of menu) {
        const section = document.createElement('section');
        const title = document.createElement('h2');
        title.textContent = group.title;
        const grid = document.createElement('div');
        grid.className = 'staff-grid';
        grid.append(...group.items.map(item => tile(item.label, {product:item.path, sofaSystem:'1'})));
        section.append(title, grid);
        results.append(section);
      }
      status.textContent = '';
      return;
    }
    const shop = await readPage('/collections/');
    const categories = new Map();
    const catalog = [];
    for (const section of shop.querySelectorAll('.shop-category')) {
      const category = section.id;
      categories.set(category, section.querySelector('h2').textContent.trim());
      let family;
      for (const item of section.querySelectorAll('.shop-group-title, a.product-card')) {
        if (item.matches('.shop-group-title')) {
          family = item.textContent.trim();
          continue;
        }
        const title = item.querySelector('h4').textContent.trim();
        catalog.push({
          path:item.getAttribute('href'), title, category, family:family || categories.get(category),
          width:Number(item.dataset.width) || undefined,
          photo:item.querySelector('img')?.getAttribute('src'),
          photoMockup:Boolean(item.querySelector('[data-photo-mockup]')),
          productPhoto:item.querySelector('img')?.dataset.productPhoto,
          price:item.querySelector('.price')?.textContent,
        });
      }
    }
    const staffOnlyResponse = await fetch('/configurator/staff-only-products.json');
    if (!staffOnlyResponse.ok) throw Error('Could not load the full register catalog. Refresh to try again.');
    const {products: staffOnly, armLinks} = await staffOnlyResponse.json();
    // Introduction needs the complete register taxonomy, including staff-only collections.
    window.TXTURIntroduction?.(categories, [...catalog, ...staffOnly]);
    catalog.push(...staffOnly);
    const betaJson = url => fetch(url).then(response => response.ok ? response.json() : {}).catch(() => ({}));
    const [artwork, matrix] = await Promise.all([
      betaJson('/configurator/phase-one-artwork.json'),
      betaJson('/configurator/matrix.json?v=steel-defaults'),
    ]);
    const loungeWidth = item => item.width ?? matrix.products?.[item.config]?.default?.dimensions?.width ?? Infinity;
    const byRoute = new Map();
    for (const [config, entry] of Object.entries(artwork)) {
      const sku = matrix.products?.[config]?.default?.sku || 'fixed-route';
      const defaults = matrix.products?.[config]?.default;
      const tableImage = entry.byTable?.[defaults?.size + '|' + defaults?.leg];
      const image = tableImage || entry.bySku[sku];
      const photo = image?.posPrimary || image?.primary;
      if (photo) for (const route of entry.routes) byRoute.set(route, photo);
    }
    for (const item of catalog) if (byRoute.has(item.path)) item.photo = byRoute.get(item.path);
    const bridgeConsole = catalog.find(item => item.path === '/collections/lvl-bridge-console/');
    if (bridgeConsole && !bridgeConsole.photo) bridgeConsole.photo = '/img/bridge-console/catalog.webp';

    if (!catalog.length) throw Error('The product catalog is empty.');
    if (window.TXTUREmailQuote?.active) {
      const ready=await window.TXTUREmailQuote.mount(catalog,matrix.products || {},artwork);
      if (!ready || !params.has('product')) { status.textContent=''; return; }
    }
    const category = params.get('category');
    const family = params.get('family');
    const product = catalog.find(item => item.path === params.get('product'));
    if (product) {
      const page = product.config ? null : await readPage(product.path);
      const config = product.config || page?.querySelector('[data-config]')?.dataset.config;
      if (!config) throw Error('This product does not have an online configuration.');
      const view = document.querySelector('[data-product]');
      const heading = document.createElement('h1');
      heading.textContent = product.title;
      const back = fromSofaSystem ? tile('Back to Sofa System', {sofaSystem:'1'})
        : tile('Back to catalog', {category, family});
      back.className = 'staff-back';
      const content = document.createElement('div');
      content.className = 'staff-build';
      const gallery = document.createElement('div');
      gallery.className = 'gallery';
      if (product.productPhoto || product.photo) {
        const photo = document.createElement('img');
        photo.className = 'main';
        photo.src = product.productPhoto || product.photo;
        photo.alt = product.title;
        gallery.append(photo);
      }
      if (product.photoMockup) gallery.append(mockupNote());
      const panel = document.createElement('section');
      panel.className = 'txtur-config';
      panel.dataset.config = config;
      panel.dataset.productPath = product.path;
      panel.innerHTML = '<p class="txtur-price" aria-live="polite"></p><div class="txtur-options"></div><p class="txtur-note" aria-live="polite"></p>';
      content.append(gallery, panel);
      const dimensions = document.createElement('p');
      dimensions.className = 'dims';
      view.classList.add('product-info');
      gallery.append(dimensions);
      view.append(back, heading);
      const extraArms = armLinks[product.path] || [];
      let switcher = page?.querySelector('[data-arm-style-switch]');
      if (!switcher && extraArms.length) {
        switcher = document.createElement('nav');
        switcher.className = 'txtur-arm-switch';
        switcher.dataset.armStyleSwitch = '';
        switcher.dataset.dimensionLabels = 'overall';
        switcher.innerHTML = '<h2>Sofa System arm style</h2><div></div>';
      }
      if (switcher) {
        for (const arm of extraArms) {
          const entry = document.createElement('a');
          entry.href = arm.path;
          entry.textContent = arm.label;
          switcher.querySelector('div').append(entry);
        }
        for (const arm of switcher.querySelectorAll('a')) {
          const path = arm.getAttribute('href');
          const sibling = catalog.find(item => item.path === path);
          if (sibling) arm.href = link({product:path, category:sibling.category, family:sibling.family, sofaSystem:fromSofaSystem ? '1' : null});
          else arm.remove();
        }
        view.append(switcher);
      }
      view.append(content);
      view.hidden = false;
      document.querySelector('[data-catalog]').hidden = true;
      const script = document.createElement('script');
      script.src = '/configurator/configure.js?v=staff-upholstery';
      document.body.append(script);
    } else {
      if (category) breadcrumb.append(tile('All categories', {}));
      if (family) breadcrumb.append(tile(categories.get(category), {category}));
      function render() {
        const words = normalize(search.value).split(' ').filter(Boolean);
        const matches = catalog.filter(item => words.every(word => normalize(item.title).includes(word)));
        let cards;
        const inCategory = catalog.filter(item => item.category === category);
        const categoryHasGroups = inCategory.some(item => item.family !== categories.get(category));
        if (words.length || family || (category && !categoryHasGroups)) {
          const visible = words.length ? matches : inCategory.filter(item => !family || item.family === family);
          if (category === 'lounge' && family && !words.length) {
            visible.sort((first, second) => loungeWidth(first) - loungeWidth(second));
          }
          cards = [...new Map(visible.map(item => [item.path,item])).values()].map(item =>
            tile(item.title, {product:item.path, category:item.category, family:item.family}, item.photo, item.price, item.photoMockup));
        } else if (category) {
          const families = new Map();
          for (const item of catalog.filter(item => item.category === category)) {
            if (!families.has(item.family)) families.set(item.family,item);
          }
          cards = Array.from(families, ([name,item]) => tile(name, {category,family:name}, item.photo));
        } else {
          cards = Array.from(categories, ([key,name]) => categoryTile(key,name));
        }
        results.replaceChildren(...cards);
        status.textContent = cards.length ? '' : 'No matching products.';
      }
      search.addEventListener('input', render);
      render();
      return;
    }
    status.textContent = '';
  } catch (error) {
    status.textContent = error.message;
  }
})();
