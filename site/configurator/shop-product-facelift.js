document.addEventListener('DOMContentLoaded', () => {
  const product = document.querySelector('#main .product');
  if (!product || document.getElementById('block-local-design-review')) return;

  function connect() {
    const source = product.querySelector('.dims');
    const summary = product.querySelector('.study-live-title');
    const liveDimensions = summary?.querySelector('.study-live-dimensions');
    if (!source || !summary || !liveDimensions) return false;

    const fallback = document.createElement('p');
    fallback.className = 'shop-review-dimensions';
    summary.append(fallback);
    function sync() {
      fallback.textContent = source.textContent.trim();
      fallback.hidden = !liveDimensions.hidden || !fallback.textContent;
    }
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(source, {childList: true, characterData: true, subtree: true});
    observer.observe(liveDimensions, {attributes: true, attributeFilter: ['hidden']});
    return true;
  }

  if (!connect() && product.querySelector('.txtur-config')) {
    const waiting = new MutationObserver(() => {
      if (connect()) waiting.disconnect();
    });
    waiting.observe(product, {childList: true, subtree: true});
  }
});
