(() => {
  const bar = document.querySelector('.shop-view-bar');
  const header = document.querySelector('.site-header');
  const buttons = [...bar.querySelectorAll('button')];
  const panels = buttons.map(button => document.getElementById(button.getAttribute('aria-controls')));
  const positions = [0, 0];
  let active = null;

  function categoryTarget() {
    const target = document.getElementById(location.hash.slice(1));
    return target && panels[1].contains(target) && target.closest('.shop-category') ? target : null;
  }

  function measure() {
    const root = document.documentElement;
    root.style.setProperty('--shop-view-top', `${header?.offsetHeight ?? 0}px`);
    root.style.setProperty('--shop-view-height', `${bar.offsetHeight}px`);
  }

  function show(next) {
    buttons[1].classList.remove('gallery-switch-cue');
    if (active === next) return;
    if (active !== null) positions[active] = window.scrollY;
    active = next;
    buttons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === active));
      panels[index].hidden = index !== active;
    });
    measure();
    window.scrollTo({top: positions[active], behavior:'instant'});
  }

  function openCategory() {
    const section = categoryTarget();
    if (!section) return;
    show(1);
    requestAnimationFrame(() => section.scrollIntoView({behavior:'instant'}));
  }

  bar.hidden = false;
  show(categoryTarget() ? 1 : 0);
  const observer = new ResizeObserver(measure);
  observer.observe(bar);
  if (header) observer.observe(header);
  openCategory();
  if (active === 0) buttons[1].classList.add('gallery-switch-cue');
  window.addEventListener('hashchange', openCategory);
  buttons.forEach((button, index) => button.addEventListener('click', () => show(index)));
  document.querySelector('[data-shop-browse]').addEventListener('click', () => {
    show(1);
    buttons[1].focus({preventScroll:true});
  });
})();

(() => {
  const directory = document.querySelector('.shop-directory');
  const input = directory.querySelector('[data-shop-filter]');
  const results = directory.querySelector('[data-shop-search-results]');
  const grid = results.querySelector('.product-grid');
  const count = results.querySelector('[data-shop-result-count]');
  const normalize = value => value.toLowerCase().replace(/roda/g, 'rota').match(/[a-z0-9]+/g) || [];
  const cards = [...directory.querySelectorAll('.shop-category:not([hidden]) a.product-card')].map(card => ({
    card, title: normalize(card.querySelector('h4').textContent).join(' '),
  }));

  function filter() {
    const keywords = normalize(input.value);
    const searching = keywords.length > 0;
    directory.classList.toggle('is-searching', searching);
    results.hidden = !searching;
    if (!searching) {
      grid.replaceChildren();
      count.textContent = '';
      return;
    }
    const seen = new Set();
    const matches = cards.filter(({card, title}) => {
      if (!keywords.every(keyword => title.includes(keyword)) || seen.has(card.href)) return false;
      seen.add(card.href);
      return true;
    });
    grid.replaceChildren(...matches.map(({card}) => card.cloneNode(true)));
    count.textContent = matches.length ? `${matches.length} ${matches.length === 1 ? 'product' : 'products'}` : 'No matching products.';
  }

  function clear() {
    if (!input.value) return;
    input.value = '';
    filter();
  }

  input.addEventListener('input', filter);
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      clear();
    }
  });
  directory.querySelector('.shop-category-links').addEventListener('click', event => {
    const link = event.target.closest('a[href^="#"]');
    const section = link && document.getElementById(link.hash.slice(1));
    if (!section || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    clear();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    section.scrollIntoView({behavior:'instant', block:'start'});
  });
  document.querySelector('.shop-view-switch [aria-controls="shop-editorial"]').addEventListener('click', clear);
  addEventListener('hashchange', clear);
  filter();
})();
