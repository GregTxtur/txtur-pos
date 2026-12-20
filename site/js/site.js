/* Txtur Gen 2 — menu, forms → CRM, product gallery, collection filters. No dependencies. */
(function () {
  // Mobile menu
  var toggle = document.querySelector('.menu-toggle');
  var mobile = document.getElementById('mobile-nav');
  if (toggle && mobile) {
    toggle.addEventListener('click', function () {
      var open = toggle.getAttribute('aria-expanded') === 'true';
      toggle.setAttribute('aria-expanded', String(!open));
      mobile.hidden = open;
    });
  }

  // Forms → CRM webhook
  function submitForm(form) {
    var status = form.querySelector('.form-status');
    var btn = form.querySelector('button[type=submit]');
    var data = {};
    new FormData(form).forEach(function (v, k) { data[k] = v; });
    data.page = location.href;
    // Fields marked data-label (e.g. event date, guests) are folded into the message as "Label: value" lines,
    // so the CRM note and notification email carry them without a field-by-field mapping.
    var missing = [], lines = [];
    form.querySelectorAll('[data-label]').forEach(function (el) {
      var v = (el.value || '').trim();
      if (v && el.type === 'time') {         // 18:30 → 6:30 pm
        var hm = v.split(':'), h = +hm[0];
        v = ((h % 12) || 12) + ':' + hm[1] + (h < 12 ? ' am' : ' pm');
      }
      if (!v && el.required) missing.push(el.getAttribute('data-label'));
      if (v) lines.push(el.getAttribute('data-label') + ': ' + v);
    });
    if (missing.length) {
      status.textContent = 'Please add: ' + missing.join(', ') + '.';
      status.className = 'form-status err';
      return;
    }
    if (lines.length) data.message = lines.join('\n') + (data.message ? '\n\n' + data.message : '');
    if (data.contact) {                      // single "email or phone" box: sort out which it is
      var c = data.contact.trim();
      if (c.indexOf('@') > -1) data.email = c; else if (c.replace(/\D/g, '').length >= 7) data.phone = c;
      delete data.contact;
    }
    if (!data.email && !data.phone) {
      status.textContent = 'Please include an email or a phone number so we can reply.';
      status.className = 'form-status err';
      return;
    }
    if (data.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.email)) {
      status.textContent = 'That email address doesn’t look right.';
      status.className = 'form-status err';
      return;
    }
    btn.disabled = true;
    status.textContent = 'Sending…';
    status.className = 'form-status';
    var cfg = window.TXTUR || {};
    fetch(cfg.crm, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Website-Token': cfg.token || '' },
      body: JSON.stringify(data)
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function () {
      form.reset();
      status.textContent = data.form === 'newsletter' ? 'You’re on the list. Thank you.' : 'Thank you — a real person will be in touch shortly.';
      status.className = 'form-status ok';
      btn.disabled = false;
    }).catch(function () {
      status.innerHTML = 'Something went wrong on our end. Please email <a href="mailto:info@txtur.com">info@txtur.com</a> or call 540-305-3039.';
      status.className = 'form-status err';
      btn.disabled = false;
    });
  }
  document.querySelectorAll('form[data-form]').forEach(function (form) {
    form.addEventListener('submit', function (e) { e.preventDefault(); submitForm(form); });
  });

  // Product gallery thumbnails
  var main = document.querySelector('.gallery .main');
  document.querySelectorAll('.thumbs button').forEach(function (b) {
    b.addEventListener('click', function () {
      document.querySelectorAll('.thumbs button').forEach(function (x) { x.setAttribute('aria-pressed', 'false'); });
      b.setAttribute('aria-pressed', 'true');
      main.src = b.dataset.src;
    });
  });

  // Collection filters
  var directory = document.querySelector('.shop-directory');
  if (directory) {
    var links = Array.from(directory.querySelectorAll('.shop-category-nav a'));
    var sections = links.map(function (link) { return document.getElementById(link.hash.slice(1)); });
    var header = document.querySelector('.site-header');
    var nav = directory.querySelector('.shop-category-nav');
    var categoryLinks = nav.querySelector('.shop-category-links') || nav;
    var viewBar = document.querySelector('.shop-view-bar');
    var offset = 0;
    var active = -1;
    var pending = false;
    function markCurrent() {
      pending = false;
      if (!directory.getClientRects().length || directory.classList.contains('is-searching')) return;
      var index = 0;
      sections.forEach(function (section, i) {
        if (section.getBoundingClientRect().top <= offset + 2) index = i;
      });
      if (index === active) return;
      if (active >= 0) links[active].removeAttribute('aria-current');
      links[index].setAttribute('aria-current', 'location');
      if (getComputedStyle(categoryLinks).overflowX === 'auto') {
        var link = links[index];
        var left = link.getBoundingClientRect().left - categoryLinks.getBoundingClientRect().left + categoryLinks.scrollLeft;
        if (left < categoryLinks.scrollLeft || left + link.offsetWidth > categoryLinks.scrollLeft + categoryLinks.clientWidth) {
          categoryLinks.scrollLeft = left - (categoryLinks.clientWidth - link.offsetWidth) / 2;
        }
      }
      active = index;
    }
    function measure() {
      var headerHeight = header ? header.offsetHeight : 0;
      var compact = matchMedia('(max-width: 760px)').matches;
      offset = headerHeight + (viewBar ? viewBar.offsetHeight : 0) + (compact ? nav.offsetHeight : 0) + 14;
      directory.style.setProperty('--shop-header-height', headerHeight + 'px');
      directory.style.setProperty('--shop-anchor-offset', offset + 'px');
      markCurrent();
    }
    var observer = new ResizeObserver(measure);
    if (header) observer.observe(header);
    if (viewBar) observer.observe(viewBar);
    observer.observe(nav);
    window.addEventListener('scroll', function () {
      if (!pending) {
        pending = true;
        requestAnimationFrame(markCurrent);
      }
    }, {passive:true});
    var track = directory.querySelector('.shop-spotlight-track');
    var dots = Array.from(directory.querySelectorAll('.shop-spotlight-dots button'));
    if (track) {
      dots.forEach(function (dot, i) {
        dot.addEventListener('click', function () {
          track.scrollTo({
            left: i * track.clientWidth,
            behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
          });
        });
      });
      track.addEventListener('scroll', function () {
        var selected = Math.round(track.scrollLeft / track.clientWidth);
        dots.forEach(function (dot, i) { dot.setAttribute('aria-current', String(i === selected)); });
      }, {passive:true});
    }
    measure();
  }
})();

// Install-shot slider (scroll-snap + buttons + dots)
(function () {
  document.querySelectorAll('.slider').forEach(function (sl) {
    var track = sl.querySelector('.slides'), slides = track.querySelectorAll('.slide'), dots = sl.querySelector('.dots');
    if (slides.length < 2) { sl.querySelectorAll('.slider-btn').forEach(function (b) { b.hidden = true; }); return; }
    var idx = 0;
    slides.forEach(function (_, i) { var d = document.createElement('button'); d.type = 'button'; d.setAttribute('role', 'tab'); d.setAttribute('aria-label', 'Photo ' + (i + 1)); d.addEventListener('click', function () { go(i); }); dots.appendChild(d); });
    function go(i) { idx = (i + slides.length) % slides.length; track.scrollTo({ left: slides[idx].offsetLeft - track.offsetLeft, behavior: 'smooth' }); paint(); }
    function paint() { dots.querySelectorAll('button').forEach(function (d, i) { d.setAttribute('aria-selected', String(i === idx)); }); }
    sl.querySelector('.prev').addEventListener('click', function () { go(idx - 1); });
    sl.querySelector('.next').addEventListener('click', function () { go(idx + 1); });
    sl.addEventListener('keydown', function (e) { if (e.key === 'ArrowRight') go(idx + 1); if (e.key === 'ArrowLeft') go(idx - 1); });
    track.addEventListener('scroll', function () { var w = slides[0].offsetWidth + 16; var i = Math.round(track.scrollLeft / w); if (i !== idx) { idx = i; paint(); } }, { passive: true });
    paint();
  });
})();

// Home hero slideshow: crossfade every 5s, thumbnail strip picks a slide and pauses autoplay for a while
(function () {
  var hero = document.getElementById('home-hero');
  if (!hero) return;
  var slides = hero.querySelectorAll('.slide'), thumbs = hero.querySelectorAll('.th'), cur = 0, pauseUntil = 0;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function show(i) {
    cur = (i + slides.length) % slides.length;
    slides.forEach(function (s, k) { s.classList.toggle('is-on', k === cur); });
    thumbs.forEach(function (t, k) { t.classList.toggle('is-on', k === cur); t.setAttribute('aria-selected', String(k === cur)); });
  }
  thumbs.forEach(function (t) { t.addEventListener('click', function () { show(+t.dataset.i); pauseUntil = Date.now() + 15000; }); });
  if (!reduce) setInterval(function () { if (Date.now() > pauseUntil && !document.hidden) show(cur + 1); }, 5000);
})();

// Site search: Pagefind index (site/pagefind/, built with the site) in a custom overlay. Loads nothing until opened.
(function () {
  var overlay = document.getElementById('site-search'), input = document.getElementById('site-search-input');
  if (!overlay || !input) return;
  var results = document.getElementById('site-search-results'), empty = document.getElementById('site-search-empty');
  var pf = null, loading = null, seq = 0, lastFocus = null;
  var hiddenShopPaths = ["/collections/magnolia-plush-mattress-by-winndom/", "/collections/sound-outdoor-sectional/", "/collections/sound-outdoor-lounge-chair/", "/collections/custom-walnut-coffee-table/", "/collections/custom-walnut-desk/", "/collections/custom-walnut-dining-table/", "/collections/custom-walnut-side-table/", "/collections/roll-7-chaise-sectional/", "/collections/roll-7-sofa/", "/collections/roll-8-chaise-sectional/", "/collections/roll-8-sofa/", "/collections/roll-full-sleeper-sofa/", "/collections/roll-large-sectional/", "/collections/roll-long-sectional/", "/collections/roll-lounge-chair-and-a-half/", "/collections/roll-lounge-chair/", "/collections/roll-loveseat/", "/collections/roll-queen-sleeper-sofa/", "/collections/roll-sectional/", "/collections/roll-studio-sofa/", "/collections/roll-swivel-lounge-chair/", "/collections/roll-wide-lounge-chair/", "/collections/shelter-full-sleeper-sofa/", "/collections/shelter-queen-sleeper-sofa/"]; // TXTUR availability
  var catalog, currentProductPrices = new Map();
  function searchCatalog(q) {
    if (!catalog) {
      catalog = (fetch('/collections/', {cache:'no-store'}).then(function (response) {
          if (!response.ok) throw Error('Shop catalog unavailable');
          return response.text();
        }).then(function (html) {
          return new DOMParser().parseFromString(html, 'text/html');
        })).then(function (shop) {
          var entries = Array.from(shop.querySelectorAll('.shop-category:not([hidden]) a.product-card')).map(function (link) {
            return {url:link.getAttribute('href'), meta:{
              kind:'Product', title:link.querySelector('h4')?.textContent,
              category:link.closest('.shop-category')?.querySelector('h2')?.textContent,
              image:link.querySelector('img')?.getAttribute('src'), price:link.querySelector('.price')?.textContent
            }};
          });
          currentProductPrices = new Map(entries.filter(function (entry) { return entry.meta.kind === 'Product'; }).map(function (entry) { return [new URL(entry.url, location.origin).pathname.replace(/index\.html$/, ''), entry.meta.price || '']; }));
          shop.querySelectorAll('.shop-category-nav a[href^="#"]').forEach(function (link) {
            entries.push({url:'/collections/' + link.hash, meta:{kind:'Collection', title:link.querySelector('span')?.textContent}});
          });
          shop.querySelectorAll('.site-header a[href^="/"]').forEach(function (link) {
            var title = link.textContent.trim();
            if (title) entries.push({url:link.getAttribute('href'), meta:{kind:'Page', title:title}});
          });
          return entries;
        }).catch(function (error) { catalog = null; throw error; });
    }
    function normalize(value) {
      return String(value || '').toLowerCase().replace(/roda/g,'rota').replace(/[^a-z0-9]+/g,' ').trim();
    }
    var phrase = normalize(q);
    if (!phrase) return Promise.resolve([]);
    return catalog.then(function (entries) {
      return entries.map(function (entry) {
        var title = normalize(entry.meta.title);
        var haystack = title + ' ' + normalize(entry.meta.category);
        var matches = phrase.split(' ').every(function (token) { return haystack.includes(token); });
        return {entry:entry, score:!matches ? 0 : title === phrase ? 3 : title.includes(phrase) ? 2 : 1};
      }).filter(function (match) { return match.score; })
        .sort(function (a,b) { return b.score-a.score; })
        .map(function (match) { return match.entry; });
    });
  }
  function load() {
    if (loading) return loading;
    try {
      new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]));
    } catch {
      loading = Promise.resolve(null);
      return loading;
    }
    loading = import('/pagefind/pagefind.js').then(function (module) {
      return module.init().then(function () { pf = module; return pf; });
    }).catch(function () { return null; });
    return loading;
  }
  function open(q) {
    catalog = null; currentProductPrices = new Map();
    lastFocus = document.activeElement;
    overlay.hidden = false; document.body.classList.add('search-open');
    load();
    if (q !== undefined) { input.value = q; run(q); }
    setTimeout(function () { input.focus(); input.select(); }, 20);
  }
  function close() {
    overlay.hidden = true; document.body.classList.remove('search-open');
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  function dec(s) { var t = document.createElement('textarea'); t.innerHTML = String(s || ''); return t.value; }
  function esc(s) { return String(s || '').replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function card(d) {
    var m = d.meta || {}, kind = m.kind || 'Page', sub = [m.family, m.category].filter(Boolean).join(' · ');
    return '<a class="search-hit' + (m.image ? '' : ' no-image') + '" href="' + esc(d.url) + '">' +
      (m.image ? '<img src="' + esc(m.image) + '" alt="" loading="lazy">' : '<span class="search-hit-icon" aria-hidden="true">' + (kind === 'Collection' ? '▦' : '¶') + '</span>') +
      '<span class="search-hit-body"><span class="search-hit-kind">' + esc(kind) + (sub ? ' — ' + esc(sub) : '') + '</span>' +
      '<strong>' + esc(dec(m.title) || d.url) + '</strong>' +
      (m.price ? '<span class="search-hit-price">' + esc(m.price) + '</span>' : '') +
      '<span class="search-hit-excerpt">'  + (d.excerpt || '') + '</span></span></a>';
  }
  function run(q) {
    q = q.trim(); var my = ++seq;
    if (!q) { results.innerHTML = ''; empty.hidden = true; return; }
    results.innerHTML = '';
    empty.hidden = true;
    Promise.allSettled([
      searchCatalog(q),
      load().then(function () {
        if (!pf) return [];
        return pf.debouncedSearch(q, {}, 180).then(function (response) {
          return Promise.all((response?.results || []).slice(0, 40).map(function (entry) { return entry.data(); }));
        });
      })
    ]).then(function (responses) {
      if (my !== seq) return;
      if (responses.every(function (response) { return response.status === 'rejected'; })) {
        results.innerHTML = '<p class="search-note">Search is unavailable. <a href="/collections/">Browse products</a>.</p>';
        return;
      }
      var seen = new Set();
      var data = responses.flatMap(function (r) { return r.status === 'fulfilled' ? r.value : []; }).filter(function (item) {
        var url = new URL(item.url, location.origin);
        var path = url.pathname.replace(/index\.html$/, '');
        var key = path + url.hash;
        if (hiddenShopPaths.includes(path) || seen.has(key)) return false;
        seen.add(key);
        return true;
      }).slice(0,40).map(function (item) {
        if ((item.meta || {}).kind !== 'Product') return item;
        var path = new URL(item.url, location.origin).pathname.replace(/index\.html$/, '');
        return {...item, meta:{...item.meta, price:currentProductPrices.get(path) || ''}};
      });
      empty.hidden = data.length > 0;
      if (!data.length) return;
      var products = data.filter(function (d) { return (d.meta || {}).kind === 'Product'; });
      var collections = data.filter(function (d) { return (d.meta || {}).kind === 'Collection'; });
      var pages = data.filter(function (d) { var k = (d.meta || {}).kind; return k !== 'Product' && k !== 'Collection'; });
      var html = '';
      if (collections.length) html += '<h4>Collections</h4><div class="search-group">' + collections.map(card).join('') + '</div>';
      if (products.length) html += '<h4>Furniture</h4><div class="search-group">' + products.map(card).join('') + '</div>';
      if (pages.length) html += '<h4>Pages</h4><div class="search-group">' + pages.map(card).join('') + '</div>';
      html += '<p class="search-note">' + data.length + ' result' + (data.length === 1 ? '' : 's') + '. <a href="/contact/">Ask us</a> if you need help finding a piece.</p>';
      results.innerHTML = html;
    });
  }
  document.querySelectorAll('[data-search-open]').forEach(function (b) { b.addEventListener('click', function () { open(); }); });
  document.querySelectorAll('[data-search-close]').forEach(function (b) { b.addEventListener('click', close); });
  document.querySelectorAll('[data-search-try]').forEach(function (b) { b.addEventListener('click', function () { input.value = b.textContent; run(input.value); input.focus(); }); });
  overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });
  input.addEventListener('input', function () { run(input.value); });
  document.addEventListener('keydown', function (e) {
    if (!overlay.hidden && e.key === 'Escape') { close(); return; }
    var typing = /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || '')) || e.target.isContentEditable;
    if (overlay.hidden && !typing && (e.key === '/' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k'))) { e.preventDefault(); open(); }
  });
  var chatBtn = overlay.querySelector('[data-search-chat]');
  if (chatBtn) chatBtn.addEventListener('click', function () {
    close();
    if (window.$chatwoot && window.$chatwoot.toggle) window.$chatwoot.toggle('open'); else location.href = '/contact/';
  });
  // ?q= on any page opens search prefilled (lets us link to a search)
  var q = new URLSearchParams(location.search).get('q'); if (q) open(q);
})();
