const { readFileSync } = require('node:fs');
const { quote } = require('./pricing.js');
const matrix = JSON.parse(readFileSync(0, 'utf8'));
const reference = {...matrix, cryptonRate: undefined};
const cents = amount => Math.round(amount * 100) / 100;
const prices = {};
for (const [id, product] of Object.entries(matrix.products)) {
  const {default: variant} = product;
  const selection = Object.fromEntries(['wood', 'layout', 'orientation', 'seatStyle'].filter(key => variant[key] != null && variant[key] !== 'N/A').map(key => [key, variant[key]]));
  if (product.tableVariants || product.tableSizes) selection.top = variant.size || variant.name;
  if (variant.leg) selection.tableLeg = variant.leg;
  if (variant.verifiedChaiseExtension) selection.chaiseExtension = variant.verifiedChaiseExtension;
  let delta = 0;
  if (product.fabric && Number.isFinite(matrix.cryptonRate)) {
    const before = quote(product, reference, selection).amount;
    const after = quote(product, matrix, selection).amount;
    if (Number.isFinite(before) && Number.isFinite(after)) delta = cents(after - before);
  }
  prices[id] = {price: cents(product.price + delta), starting: cents((product.displayPrice || product.price) + delta), default: Number.isFinite(variant.price) ? cents(variant.price + delta) : null};
}
process.stdout.write(JSON.stringify(prices));
