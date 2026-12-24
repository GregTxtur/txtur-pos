import QRCode from './qr-encoder/index.mjs';
import levels from './qr-encoder/QRErrorCorrectLevel.mjs';

const svgNS = 'http://www.w3.org/2000/svg';
for (const target of document.querySelectorAll('[data-postcard-qr]')) {
  const code = new QRCode(-1, levels.M);
  code.addData(target.dataset.postcardQr);
  code.make();
  const side = code.getModuleCount();
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', `-4 -4 ${side + 8} ${side + 8}`);
  svg.setAttribute('width', '150');
  svg.setAttribute('height', '150');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'QR code for this test postcard');
  svg.setAttribute('style', 'background: white; shape-rendering: crispEdges');
  const path = document.createElementNS(svgNS, 'path');
  const squares = [];
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      if (code.isDark(y, x)) squares.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  path.setAttribute('d', squares.join(''));
  path.setAttribute('fill', 'black');
  svg.append(path);
  target.append(svg);
}
