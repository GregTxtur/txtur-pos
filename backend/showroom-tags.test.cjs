const test = require('node:test');
const assert = require('node:assert/strict');
const staffCart = require('../site/configurator/cart.js');
const legacyCart = require('./cart.js');
const publicOrigin = 'https://www.txtur.com';
const staffOrigin = 'https://pos.txturtools.com';
const product = '/collections/flight-chair/';
const selections = {wood:'German Beech',material:'fabric',fabricSwatch:'Bennett Sage',finish:'Clear Coat'};

test('printed tags route public customers and staff to distinct configured destinations', async () => {
  const {tagLinks,readConfiguration} = await import('../site/configurator/showroom-qr/configured-tag.mjs');
  const [website,pos] = tagLinks('flight-chair', product, selections, staffOrigin);
  assert.equal(website.origin,publicOrigin);
  assert.equal(website.pathname,product);
  assert.deepEqual(readConfiguration(website.hash),selections);
  assert.equal(pos.origin,staffOrigin);
  assert.equal(pos.pathname,'/configurator/staff-study.html');
  assert.equal(pos.searchParams.get('product'),product);
  assert.equal(pos.hash,'');
  assert.deepEqual(readConfiguration(pos.searchParams.get('showroomConfig')),selections);
  for (const cart of [staffCart,legacyCart]) {
    // A protected sign-in gateway only receives the query string, never the fragment.
    const restored = cart.restoreShowroomTag(pos.href);
    assert.deepEqual(readConfiguration(restored.hash),selections);
    assert.equal(restored.searchParams.get('product'),product);
    assert.equal(cart.restoreShowroomTag(`${staffOrigin}/configurator/staff-study.html?product=${encodeURIComponent(product)}`),null);
  }
});

test('in-app scanner accepts new POS and legacy staff and public tags', async () => {
  const {tagLinks,readConfiguration} = await import('../site/configurator/showroom-qr/configured-tag.mjs');
  const {registerTag} = await import('../site/configurator/showroom-qr/scan-tag.mjs');
  const [website,pos] = tagLinks('flight-chair',product,selections,staffOrigin);
  const origins = new Set([publicOrigin,staffOrigin]);
  const old = new URL('/configurator/staff.html',staffOrigin);
  old.searchParams.set('product',product);
  old.hash = website.hash;
  for (const code of [website.href,pos.href,old.href]) {
    const target = registerTag(code,staffOrigin,origins);
    assert.equal(target.origin,staffOrigin);
    assert.equal(target.pathname,'/configurator/staff-study.html');
    assert.equal(target.searchParams.get('product'),product);
    assert.deepEqual(readConfiguration(target.hash),selections);
    assert.deepEqual(readConfiguration(target.searchParams.get('showroomConfig')),selections);
  }
  assert.equal(registerTag('https://untrusted.example/collections/flight-chair/#showroom=1',staffOrigin,origins),null);
});
