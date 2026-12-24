/** Materialize an approved release into an empty staging directory for integration review. */
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { createHash } from "node:crypto";
import { validate } from "./model.mjs";
const [releasePath, outputPath] = process.argv.slice(2);
if (!releasePath || !outputPath)
  throw Error(
    "Provide a downloaded review release and an empty output directory.",
  );
const release = JSON.parse(readFileSync(releasePath, "utf8"));
validate(release.data);
const digest = (value) => createHash("sha256").update(value).digest("hex");
if (
  !Number.isInteger(release.version) ||
  digest(JSON.stringify(release.data)) !== release.digest
)
  throw Error("Review release integrity check failed.");
const pricing = readFileSync(
  new URL("../site/configurator/pricing.js", import.meta.url),
);
if (digest(pricing) !== release.engineDigest)
  throw Error("The release pricing engine does not match this branch.");
const out = resolve(outputPath);
mkdirSync(out, { recursive: true });
if (readdirSync(out).length) throw Error("Choose an empty staging directory.");
const files = {
  "matrix.json": JSON.stringify(release.data.matrix, null, 2),
  "sectional-components.json": JSON.stringify(release.data.sectional, null, 2),
  "console-prices.json": JSON.stringify(release.data.console, null, 2),
  "pricing.js": pricing,
  "catalog-presentation.cjs": readFileSync(new URL("../site/configurator/catalog-presentation.cjs", import.meta.url)),
};
for (const [name, contents] of Object.entries(files))
  writeFileSync(join(out, name), contents, { flag: "wx" });
writeFileSync(
  join(out, "pricing-release.json"),
  JSON.stringify(
    {
      version: release.version,
      digest: release.digest,
      engineDigest: release.engineDigest,
      files: Object.fromEntries(
        Object.entries(files).map(([name, value]) => [name, digest(value)]),
      ),
    },
    null,
    2,
  ),
  { flag: "wx" },
);
console.log(`Staged review version ${release.version}.`);
