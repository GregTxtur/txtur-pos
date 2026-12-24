// Read-only: every price the new release would publish, compared with the live Matrix ledger.
//   node price-preview.mjs <live release> <new release> <live ledger.json>
// The new Matrix runs for a few seconds on a spare port against a temporary copy of the ledger.
import {copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';

const [live, next, ledger] = process.argv.slice(2).map(path => resolve(path));
const folder = mkdtempSync(join(tmpdir(), 'price-preview-'));
try {
  const before = JSON.parse(readFileSync(ledger));
  copyFileSync(ledger, join(folder, 'ledger.json'));
  const release = join(folder, 'release.json');
  const server = spawn(process.execPath, [join(next, 'pricing-admin/server.mjs')], {stdio:['ignore','ignore','inherit'], env:{
    PATH:process.env.PATH, PRICING_PORT:'18899', PRICING_STATE:join(folder, 'ledger.json'), PRICING_RELEASE_PATH:release,
    PRICING_STAFF_CONFIG:join(next, 'site/configurator')}});
  for (let wait = 0; wait < 60 && !existsSync(release) && server.exitCode === null; wait++) await new Promise(done => setTimeout(done, 250));
  server.kill();
  if (!existsSync(release)) throw Error('The new Matrix did not start.');
  const after = JSON.parse(readFileSync(join(folder, 'ledger.json')));
  const prices = async (root, state) => {
    const {evaluate} = await import(join(root, 'pricing-admin/model.mjs'));
    return new Map(evaluate(state.releases.at(-1).data).map(row => [row.id, row]));
  };
  const old = await prices(live, before), now = await prices(next, after);
  const same = [...old.keys()].filter(id => now.has(id)), changed = same.filter(id => old.get(id).price !== now.get(id).price);
  const name = row => `${row.label} · ${row.configuration}`;
  console.log(`version ${before.releases.at(-1).version} becomes ${after.releases.at(-1).version}; unpublished draft changes: ${
    JSON.stringify(before.draft) === JSON.stringify(before.releases.at(-1).data) ? 'none' : 'yes, kept as a draft'}`);
  console.log(`${same.length} prices in both, ${changed.length} change`);
  for (const id of changed.slice(0, 60)) console.log(`  ${name(old.get(id))}: ${old.get(id).price} to ${now.get(id).price}`);
  const products = map => new Set([...map.values()].map(row => row.label));
  const had = products(old), has = products(now);
  console.log('no longer listed: ' + ([...had].filter(label => !has.has(label)).join(', ') || 'none'));
  console.log('newly listed: ' + ([...has].filter(label => !had.has(label)).join(', ') || 'none'));
} finally {
  rmSync(folder, {recursive:true});
}
