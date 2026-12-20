const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { createHash } = require("node:crypto");
const hash = (value) => createHash("sha256").update(value).digest("hex");

const names = {
  "matrix.json": "matrix",
  "sectional-components.json": "sectional",
  "console-prices.json": "console",
};
function pricingSource(configPath) {
  const path = process.env.TXTUR_MATRIX_RELEASE;
  if (!path)
    return {
      version: null,
      read: (name) => JSON.parse(readFileSync(join(configPath, name), "utf8")),
    };
  const release = JSON.parse(readFileSync(path, "utf8"));
  if (
    release.schema !== 1 ||
    !Number.isInteger(release.version) ||
    hash(release.payload) !== release.sha256
  )
    throw Error("Matrix pricing release failed verification.");
  for (const [name, digest] of Object.entries(release.engines)) {
    if (
      !/^[a-zA-Z0-9_./-]+$/.test(name) ||
      name.includes("..") ||
      hash(readFileSync(join(configPath, name))) !== digest
    )
      throw Error(
        "Matrix pricing engine version differs from this application.",
      );
  }
  if (
    hash(readFileSync(join(__dirname, "pricing.js"))) !==
    release.engines["pricing.js"]
  )
    throw Error("Matrix checkout pricing engine version differs.");
  const data = JSON.parse(release.payload);
  return {
    version: release.version,
    read: (name) => {
      if (!Object.hasOwn(names, name) || !data[names[name]])
        throw Error("Matrix pricing data is incomplete.");
      return data[names[name]];
    },
  };
}
module.exports = { pricingSource };
