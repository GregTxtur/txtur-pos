// Read-only: does every saved register quote still price in this release? Prints totals, no customer details.
const {readdirSync, readFileSync} = require('node:fs');
const {resolve, join} = require('node:path');
const root = resolve(process.argv[2]);
const {draftInput} = require(join(root, 'backend/checkout.cjs'));
const folder = join(root, 'pos-quotes');
const files = readdirSync(folder).filter(name => /^QT-[a-f0-9-]{36}\.json$/.test(name));
for (const file of files) {
  const {number, cart, subtotal} = JSON.parse(readFileSync(join(folder, file)));
  let result = 'ok';
  try { draftInput(join(root, 'site/configurator'), {...cart, staffDraft:true}); }
  catch (error) { result = 'needs attention: ' + error.message; }
  console.log(`  ${number.slice(0, 11)} $${subtotal} ${result}`);
}
if (!files.length) console.log('  none saved');
