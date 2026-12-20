/** Compare pure checkout payloads in the existing and integrated Website and Spec builds. No external requests. */
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { baseline, difference } from "./model.mjs";
const require = createRequire(import.meta.url);
const [existingSpec, existingWebsite, integratedWebsite, releasePath] =
  process.argv.slice(2).map((path) => resolve(path));
const spec = resolve(fileURLToPath(new URL("..", import.meta.url)));
const apps = [
  {
    name: "Spec",
    old: join(existingSpec, "backend/checkout.cjs"),
    fresh: join(spec, "backend/checkout.cjs"),
    oldConfig: join(existingSpec, "site/configurator"),
    config: join(spec, "site/configurator"),
  },
  {
    name: "Website",
    old: join(existingWebsite, "checkout/checkout.cjs"),
    fresh: join(integratedWebsite, "checkout/checkout.cjs"),
    oldConfig: join(existingWebsite, "site/configurator"),
    config: join(integratedWebsite, "site/configurator"),
  },
];
const bundle = JSON.parse(readFileSync(releasePath, "utf8"));
const data = JSON.parse(bundle.payload);
const parity = difference(baseline, data);
assert.equal(parity.changes.length, 0);
const { quote } = require(join(spec, "backend/pricing.js"));
const { consoleQuote } = await import(
  pathToFileURL(join(spec, "site/configurator/console-model.mjs"))
);
const { sectionalQuote } = await import(
  pathToFileURL(join(spec, "site/configurator/sectional-order.mjs"))
);
const items = [];
for (const [id, product] of Object.entries(baseline.matrix.products)) {
  for (const variant of [
    product.default,
    ...(product.tableVariants || product.tableSizes || product.variants),
  ]) {
    const base = Object.fromEntries(
      ["wood", "layout", "orientation", "seatStyle"]
        .filter((key) => variant[key] != null && variant[key] !== "N/A")
        .map((key) => [key, variant[key]]),
    );
    if (product.tableVariants || product.tableSizes)
      base.top = variant.size || variant.name;
    if (variant.leg) base.tableLeg = variant.leg;
    if (variant.verifiedChaiseExtension)
      base.chaiseExtension = variant.verifiedChaiseExtension;
    const options = [{}];
    if (product.fabric && variant.seatStyle !== "belted")
      options.push(
        { material: "leather" },
        { material: "leather", carrollSwatch: "evolution-java.jpg" },
        { material: "crypton", burchSwatch: "0217.jpg" },
      );
    if (product.inserts) options.push({ insert: "spring" });
    if (product.legs) options.push({ legWood: "White Oak" });
    if (variant.deepSku || variant.deepPrice)
      options.push({ depth: "deep" }, { depth: "deep", material: "leather" });
    for (const extra of options) {
      const selections = { ...base, ...extra };
      try {
        const amount = quote(product, baseline.matrix, selections).amount;
        if (Number.isFinite(amount) && amount > 0)
          items.push({
            product: id,
            quantity: 1,
            selections,
            amount,
            swatch: "Review · fixture",
          });
      } catch {}
    }
  }
}
for (const width of [36, 60, 96])
  for (const depth of [12, 24])
    for (const height of [24, 36, 48]) {
      const consoleBuild = {
        width,
        depth,
        height,
        shelves: [height / 2],
        finish: "clear",
      };
      items.push({
        title: "Console",
        quantity: 1,
        consoleBuild,
        amount: consoleQuote(baseline.console, consoleBuild).amount,
      });
    }
for (const family of ["Sleek", "Sway", "Shelter", "Roll"])
  for (const cover of ["fabric", "burch", "leather", "carroll"])
    for (const shape of ["L", "U"]) {
      const layout = {
        shape,
        depth: 36,
        block: false,
        family,
        mixWidths: false,
        mirrored: false,
        corner: "tight",
        runs: Array.from({ length: shape === "L" ? 2 : 3 }, () => ({
          bay: 25,
          seats: [2],
          chaise: 0,
        })),
      };
      const sectional = {
        system: "sofa",
        family,
        layout,
        cover,
        insert: "foam",
        wood: "German Beech",
        finish: "Clear Coat",
        leg: "5¼″ Round Taper",
        swatchFile: {
          fabric: "Lush/moss.jpg",
          burch: "0217.jpg",
          leather: "Mont Blanc/Caribbean.jpg",
          carroll: "evolution-java.jpg",
        }[cover],
      };
      const result = sectionalQuote(
        baseline.sectional,
        sectional,
        baseline.matrix,
        quote,
      );
      items.push({
        title: result.title,
        quantity: 1,
        sectional,
        amount: result.amount,
      });
    }
const probe = (checkout, config, line) => {
  try {
    return {
      payload: checkout.draftInput(config, {
        staffDraft: true,
        sellingLocation: "roanoke",
        fulfillment: "pickup",
        lines: [line],
      }),
    };
  } catch (error) {
    return { error: error.message };
  }
};
for (const app of apps) {
  const old = require(app.old),
    fresh = require(app.fresh);
  let accepted = 0,
    held = 0;
  const expected = items.map((line) => probe(old, app.oldConfig, line));
  process.env.TXTUR_MATRIX_RELEASE = releasePath;
  items.forEach((line, index) => {
    const next = probe(fresh, app.config, line);
    assert.deepEqual(
      next,
      expected[index],
      `${app.name} config ${index}: ${line.product || line.title}`,
    );
    if (next.payload) accepted++;
    else held++;
  });
  delete process.env.TXTUR_MATRIX_RELEASE;
  console.log(
    `${app.name}: ${accepted} accepted checkout payloads and ${held} existing held configurations matched exactly.`,
  );
}
console.log(
  `${parity.evaluated} representative price scenarios matched; ${items.length} checkout probes per app. No Shopify requests were made.`,
);
