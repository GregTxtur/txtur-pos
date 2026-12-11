(() => {
  const bar = document.querySelector('.shop-view-bar');
  const header = document.querySelector('.site-header');
  const buttons = [...bar.querySelectorAll('button')];
  const panels = buttons.map(button => document.getElementById(button.getAttribute('aria-controls')));
  const positions = [0, 0];
  let active = null;

  function categoryTarget() {
    return [...panels[1].querySelectorAll('.shop-category')].find(section => '#' + section.id === location.hash);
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
