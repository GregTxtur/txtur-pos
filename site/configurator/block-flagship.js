(() => {
  const bar = document.querySelector('.block-view-bar');
  const buttons = [...bar.querySelectorAll('[aria-controls]')];
  const panels = buttons.map(button => document.getElementById(button.getAttribute('aria-controls')));
  const header = document.querySelector('.site-header');
  const cue = bar.querySelector('[data-configure-cue]');
  const positions = [0, null];
  let active = 0;

  function measure() {
    const root = document.documentElement;
    root.style.setProperty('--block-header-height', `${header?.offsetHeight ?? 0}px`);
    root.style.setProperty('--block-bar-height', `${bar.offsetHeight}px`);
  }

  function show(next, moveFocus = false) {
    cue?.classList.remove('gallery-switch-cue');
    if (active === next) return;
    positions[active] = window.scrollY;
    active = next;
    buttons.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(index === active));
      panels[index].hidden = index !== active;
    });
    if (moveFocus) buttons[active].focus({ preventScroll: true });
    window.scrollTo({ top: positions[active] ?? 0, behavior: 'instant' });
  }

  panels[0].hidden = false;
  panels[1].hidden = true;
  buttons[0].setAttribute('aria-pressed', 'true');
  buttons[1].setAttribute('aria-pressed', 'false');
  bar.hidden = false;
  cue?.classList.add('gallery-switch-cue');
  measure();

  const observer = new ResizeObserver(measure);
  if (header) observer.observe(header);
  observer.observe(bar);
  buttons.forEach((button, index) => button.addEventListener('click', () => show(index)));
  document.querySelector('[data-block-configure]').addEventListener('click', () => show(1, true));
})();
