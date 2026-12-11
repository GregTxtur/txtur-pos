const stockGallery = document.querySelector('.stock-gallery');
const sideBySide = matchMedia('(min-width: 681px)');

function fitStockGallery() {
  for (const column of stockGallery.children) {
    const width = column.clientWidth;
    const gap = parseFloat(getComputedStyle(column).rowGap);
    const offset = parseFloat(getComputedStyle(column).marginTop);
    let remaining = stockGallery.getBoundingClientRect().height - offset;
    let visible = 0;

    for (const photo of column.querySelectorAll('img')) {
      photo.style.maxWidth = '';
      if (!sideBySide.matches) {
        photo.hidden = false;
        continue;
      }

      const aspectRatio = Number(photo.getAttribute('width')) / Number(photo.getAttribute('height'));
      const spacing = visible ? gap : 0;
      const available = remaining - spacing;
      const finishesColumn = photo.classList.contains('stock-gallery-finish');
      const photoWidth = finishesColumn ? Math.min(width, Math.floor(available * aspectRatio)) : width;
      const height = photoWidth / aspectRatio;
      photo.hidden = height > available || photoWidth < width * 0.66;
      if (!photo.hidden) {
        if (finishesColumn) photo.style.maxWidth = `${photoWidth}px`;
        remaining -= height + spacing;
        visible += 1;
      }
    }
  }
}

new ResizeObserver(fitStockGallery).observe(stockGallery);
sideBySide.addEventListener('change', fitStockGallery);
