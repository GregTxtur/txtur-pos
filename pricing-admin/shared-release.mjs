import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { catalogDisplayIndex } from "./model.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const files = [
  "pricing.js",
  "console-model.mjs",
  "sectional-materials.mjs",
  "sectional-order.mjs",
  "sectional-engine.mjs",
  "sectional-block.mjs",
  "linear-sofa.mjs",
  "block-pos/beta-block-costs.mjs",
  "block-pos/catalog.mjs",
  "block-pos/engine.mjs",
];
export function sharedRelease(release) {
  const payload = JSON.stringify({...release.data, catalogDisplay:catalogDisplayIndex(release.data)});
  const engines = Object.fromEntries(
    files.map((name) => [
      name,
      hash(
        readFileSync(new URL("../site/configurator/" + name, import.meta.url)),
      ),
    ]),
  );
  return {
    schema: 1,
    version: release.version,
    created: release.created,
    payload,
    sha256: hash(payload),
    engines,
  };
}
export function exportSharedRelease(release, path) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o750 });
  const temp = path + ".next";
  writeFileSync(temp, JSON.stringify(sharedRelease(release)), { mode: 0o640 });
  renameSync(temp, path);
}
