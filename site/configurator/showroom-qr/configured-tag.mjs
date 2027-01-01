import QRCode from './encoder/index.mjs';

const keys = ['wood','layout','orientation','top','tableLeg','finish','legShape','legWood','legFinish',
  'belt','depth','insert','kickplate','chaiseExtension','material','fabricSwatch','leatherSwatch',
  'burchSwatch','carrollSwatch','tableVarnish'];

export function configurationHash(selections = {}) {
  const params = new URLSearchParams({showroom:'1'});
  for (const [index,key] of keys.entries()) {
    const value = selections[key];
    if (typeof value === 'string' && value && value.length <= 160) params.set(index.toString(36),value);
  }
  return params.toString();
}

export function tagLinks(slug, productPath, selections, posOrigin, posPath = '/configurator/staff-study.html', websiteOrigin = 'https://www.txtur.com') {
  const website = new URL('/collections/' + slug + '/', websiteOrigin);
  const pos = new URL(posPath,posOrigin);
  pos.searchParams.set('product',productPath || website.pathname);
  const configuration = configurationHash(selections);
  website.hash = configuration;
  // The staff identity gateway can discard fragments during sign-in. The query survives the return URL.
  pos.searchParams.set('showroomConfig', configuration);
  return [website,pos];
}

export function qrImage(url) {
  const qr = new QRCode(-1,0); // Error correction M.
  qr.addData(url.href);
  qr.make();
  const size = qr.getModuleCount();
  const marks = [];
  for (let y=0;y<size;y++) for(let x=0;x<size;x++) {
    if(qr.isDark(y,x)) marks.push(`M${x} ${y}h1v1h-1z`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 -4 ${size+8} ${size+8}" shape-rendering="crispEdges"><path fill="#fff" d="M-4 -4h${size+8}v${size+8}H-4z"/><path d="${marks.join('')}"/></svg>`;
  return 'data:image/svg+xml,'+encodeURIComponent(svg);
}

export function readConfiguration(hash) {
  const params = new URLSearchParams(hash.replace(/^#/, ''));
  if (params.get('showroom') !== '1') return null;
  return Object.fromEntries(keys.flatMap((key,index) => {
    const value = params.get(index.toString(36));
    return value && value.length <= 160 ? [[key,value]] : [];
  }));
}
