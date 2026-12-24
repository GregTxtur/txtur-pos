import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { consoleQuote } from "../site/configurator/console-model.mjs";
import { materialPrice } from "../site/configurator/sectional-materials.mjs";

const require = createRequire(import.meta.url);
const { quote } = require("../site/configurator/pricing.js");
const read = (name) =>
  JSON.parse(
    readFileSync(
      new URL("../site/configurator/" + name, import.meta.url),
      "utf8",
    ),
  );
export const baseline = {
  matrix: read("matrix.json"),
  sectional: read("sectional-components.json"),
  console: read("console-prices.json"),
};
export const clone = (value) => JSON.parse(JSON.stringify(value));
export const equal = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);

// Add the reference fields to historic pricing snapshots without rewriting them.
// The migration uses each snapshot's own quantity so its original prices are retained.
export function addUpholsteryFields(data) {
  data.matrix.cryptonRate ??= 27.93;
  data.sectional.materialRules.cryptonRate ??= data.matrix.cryptonRate;
  const addReferences = (record, source) => {
    if (Object.hasOwn(source, "cryptonReferenceYards")) record.cryptonReferenceYards ??= record.fabricYards ?? source.cryptonReferenceYards;
    if (Object.hasOwn(source, "cryptonDeepReferenceYards")) record.cryptonDeepReferenceYards ??= record.deepFabricYards ?? source.cryptonDeepReferenceYards;
  };
  for (const [id, product] of Object.entries(data.matrix.products)) {
    const source = baseline.matrix.products[id];
    addReferences(product.default, source.default);
    product.variants.forEach((variant, index) => addReferences(variant, source.variants[index]));
    const module = product.modulePricing;
    if (module && Object.hasOwn(source.modulePricing, "cryptonReferenceYards")) {
      module.cryptonReferenceYards ??= module.fabricYards;
      module.cryptonDeepReferenceYards ??= module.fabricYards + module.deepFabricYardsDelta;
    }
  }
  for (const [group, source] of [[data.sectional, baseline.sectional], [data.sectional.block, baseline.sectional.block]]) {
    for (const [id, record] of Object.entries(group)) {
      if (source[id] && Object.hasOwn(source[id], "cryptonReferenceYards")) addReferences(record, source[id]);
    }
  }
  return data;
}
export function validate(data) {
  function compareShape(value, original, path) {
    if (original === null) {
      if (
        value !== null &&
        !["string", "number", "boolean"].includes(typeof value)
      )
        throw Error("Invalid value at " + path);
      if (typeof value === "number" && (!Number.isFinite(value) || value < 0))
        throw Error("Invalid number at " + path);
      return;
    }
    if (
      typeof value !== typeof original ||
      value === null ||
      Array.isArray(value) !== Array.isArray(original)
    )
      throw Error("Invalid type at " + path);
    if (
      typeof original === "number" &&
      (!Number.isFinite(value) ||
        (original >= 0 &&
          value < 0 &&
          path !== "pricing.sectional.materialRules.adjustment"))
    )
      throw Error("Invalid number at " + path);
    if (typeof original === "object") {
      if (
        Object.keys(original).length !== Object.keys(value).length ||
        Object.keys(original).some((key) => !Object.hasOwn(value, key))
      )
        throw Error("The structure changed at " + path);
      for (const key of Object.keys(original))
        compareShape(value[key], original[key], path + "." + key);
    }
  }
  compareShape(data, baseline, "pricing");
  for (const key of ["cryptonRate", "leatherRate", "carrollRate", "burchRate"]) {
    if (
      data.matrix[key] <= 0 ||
      data.matrix[key] !== data.sectional.materialRules[key]
    )
      throw Error("Shared material rates must agree and be positive.");
  }
  if (
    data.matrix.roundingCap > 1 ||
    data.matrix.roundingCap !== data.sectional.rounding.cap
  )
    throw Error("Rounding cap must agree and be between 0% and 100%.");
  const endings = data.sectional.rounding.endings;
  if (
    endings.some((x) => !Number.isInteger(x) || x < 0 || x > 9) ||
    new Set(endings).size !== endings.length
  )
    throw Error("Rounding endings must be distinct digits.");
  for (const [id, product] of Object.entries(data.matrix.products)) {
    if (
      !product.title.trim() ||
      product.price <= 0 ||
      (product.default.price !== null && product.default.price <= 0)
    )
      throw Error("Enter a positive base price and title for " + id);
    const rules = product.pricingRules;
    if (
      rules.premiumLegRate < 0 ||
      rules.roundingEndings.some((x) => !Number.isInteger(x) || x < 0 || x > 9)
    )
      throw Error("Invalid pricing rules for " + id);
  }
  for (const [width, boards] of Object.entries(data.console))
    for (const [board, prices] of Object.entries(boards)) {
      if (
        prices.some(
          (value, index) =>
            value <= 0 || (index > 0 && value < prices[index - 1]),
        )
      )
        throw Error(`Invalid console ladder for ${width}′ ${board} board.`);
    }
  // Fixed Sofa System sectionals share the same material quantities as their
  // modular assemblies. Refresh the derived totals whenever a module changes.
  for (const product of Object.values(data.matrix.products)) {
    const module = product.modulePricing;
    if (!(module?.codes.length > 1)) continue;
    const sum = (field, deep = false) => module.codes.reduce((total, code) => {
      const component = data.sectional[deep && code === "SS-CORNER-36" ? "80440D" : code];
      const quantity=component?.[field];
      if (!Number.isFinite(quantity) || (field === "fabricCharge" ? quantity < 0 : quantity <= 0))
        throw Error("Missing sectional material quantity for " + code);
      return total + quantity;
    }, 0);
    const cents = value => Math.round(value * 100) / 100;
    module.fabricYards = sum("fabricYards");
    module.leatherArea = sum("leatherArea");
    module.fabricCharge = cents(sum("fabricCharge"));
    module.deepFabricYardsDelta = sum("fabricYards", true) - module.fabricYards;
    module.deepLeatherDelta = sum("leatherArea", true) - module.leatherArea;
    module.deepFabricDelta = cents(sum("fabricCharge", true) - module.fabricCharge);
  }
  return data;
}

const selectionsFor = (product, variant) => ({
  ...Object.fromEntries(
    ["wood", "layout", "orientation", "seatStyle"]
      .filter((key) => variant[key] != null)
      .map((key) => [key, variant[key]]),
  ),
  ...(product.tableVariants || product.tableSizes
    ? {
        top: variant.size || variant.name,
        ...(variant.leg ? { tableLeg: variant.leg } : {}),
      }
    : {}),
  ...(variant.verifiedChaiseExtension
    ? { chaiseExtension: variant.verifiedChaiseExtension }
    : {}),
});
const amount = (fn) => {
  try {
    const value = fn();
    return Number.isFinite(value) ? Math.round(value * 100) / 100 : null;
  } catch {
    return null;
  }
};
export function evaluate(data) {
  const rows = [];
  function add(id, label, configuration, fn) {
    rows.push({ id, label, configuration, price: amount(fn) });
  }
  for (const [id, product] of Object.entries(data.matrix.products)) {
    const variants = [
      product.default,
      ...(product.tableVariants || product.tableSizes || product.variants),
    ];
    variants.forEach((variant, index) => {
      const selection = selectionsFor(product, variant);
      const label =
        index === 0
          ? "Default"
          : `Variant ${index} · ${[variant.size || variant.name, variant.wood, variant.orientation, variant.leg].filter(Boolean).join(" / ")}`;
      const options = [["Standard", {}]];
      if (product.fabric && variant.seatStyle !== "belted")
        options.push(
          ["Burch", { burchSwatch: true }],
          ["Moore & Giles", { material: "leather" }],
          ["Carroll", { material: "leather", carrollSwatch: true }],
        );
      if (product.legs) options.push(["Oak legs", { legWood: "White Oak" }]);
      if (product.inserts) options.push(["Spring core", { insert: "spring" }]);
      if (variant.deepSku || variant.deepPrice || product.chaiseExtensions)
        options.push(
          ["Deep", { depth: "deep" }],
          ["Deep leather", { depth: "deep", material: "leather" }],
        );
      for (const [name, extra] of options)
        add(
          `${id}/${index}/${name}`,
          product.title,
          `${label} · ${name}`,
          () => quote(product, data.matrix, { ...selection, ...extra }).amount,
        );
    });
  }
  for (const width of Object.keys(data.console))
    for (const [board, depth] of [
      ["half", 12],
      ["full", 24],
    ])
      for (const height of [24, 36, 48])
        for (const count of [0, 1, 2, 3, 4]) {
          const shelves = Array.from(
            { length: count },
            (_, i) => Math.round(((height * (i + 1)) / (count + 1)) * 2) / 2,
          );
          add(
            `console/${width}/${board}/${height}/${count}`,
            "LVL Bridge Console",
            `${width}′ · ${board} · ${height}″ high · ${count} shelves`,
            () =>
              consoleQuote(data.console, {
                width: Number(width) * 12,
                depth,
                height,
                shelves,
              }).amount,
          );
        }
  // Exact component formula samples: use the catalog subtotal and the actual material engine.
  for (const [system, source] of [
    ["sofa", data.sectional],
    ["block", data.sectional.block],
  ])
    for (const [code, component] of Object.entries(source)) {
      if (!Number.isFinite(component?.price)) continue;
      for (const cover of ["fabric", "burch", "leather", "carroll"]) {
        add(
          `sectional/${system}/${code}/${cover}`,
          component.name,
          `Component · ${cover}`,
          () =>
            materialPrice(
              data.sectional,
              {
                subtotal: component.price,
                modules: [{ componentCode: code, bodyDepth: 36 }],
                shapes: [],
              },
              system,
              { cover, insert: "foam", wood: "German Beech" },
            ),
        );
      }
    }
  return rows;
}
export function difference(approved, draft) {
  const before = new Map(evaluate(approved).map((row) => [row.id, row.price]));
  const rows = evaluate(draft).map((row) => ({
    ...row,
    before: before.get(row.id),
  }));
  const changes = rows
    .filter((row) => row.price !== row.before)
    .map((row) => ({
      ...row,
      delta:
        row.price !== null && row.before !== null
          ? Math.round((row.price - row.before) * 100) / 100
          : null,
    }));
  return {
    evaluated: rows.length,
    changes,
    unavailable: changes.filter(
      (row) => row.price === null && row.before !== null,
    ).length,
    baselineUnavailable: rows.filter((row) => row.before === null).length,
  };
}

const materialChoices = [
  ["Crypton Home", {}], ["Burch", {burchSwatch:true}],
  ["Carroll Leather", {material:"leather",carrollSwatch:true}],
  ["Moore & Giles", {material:"leather"}],
];
export function inspectProduct(data, id, index, options = {}) {
  const product = data.matrix.products[id];
  if (!product) throw Error("Unknown catalog product.");
  const variants = [product.default, ...(product.tableVariants || product.tableSizes || product.variants)];
  const variant = variants[index];
  if (!variant) throw Error("Unknown configuration.");
  const selections = selectionsFor(product, variant);
  for (const key of ["depth", "legWood", "insert", "chaiseExtension", "tableVarnish", "legFinish", "finish"]) {
    if (options[key] != null && options[key] !== "") selections[key] = options[key];
  }
  const covers = product.fabric && variant.seatStyle !== "belted" ? materialChoices : [["Catalog configuration", {}]];
  return covers.map(([tier, cover]) => {
    const trace = [];
    const result = quote(product, data.matrix, {...selections, ...cover}, undefined, trace);
    return {tier, price: Number.isFinite(result.amount) ? result.amount : null, detail: result.detail, trace: Number.isFinite(result.amount) ? trace : [], factoryPending: result.factoryPending};
  });
}
export function rateDependencies(data, key) {
  if (!["cryptonRate", "burchRate", "carrollRate", "leatherRate"].includes(key)) throw Error("Unknown upholstery rate.");
  const trial = clone(data);
  const increment = Math.max(1, Math.round(data.matrix[key]*10)/100);
  trial.matrix[key] += increment;
  trial.sectional.materialRules[key] = trial.matrix[key];
  const impact = difference(data, trial);
  const products = new Map(), modules = new Map();
  for (const row of impact.changes) {
    const [id,system,code] = row.id.split("/");
    const target = id === "sectional" ? modules : products;
    const record = id === "sectional" ? `${system}/${code}` : id;
    const entry = target.get(record) || {id:record,name:row.label,count:0,min:Infinity,max:-Infinity};
    entry.count++; if (row.delta !== null) {entry.min=Math.min(entry.min,row.delta);entry.max=Math.max(entry.max,row.delta);}
    target.set(record,entry);
  }
  return {increment,evaluated:impact.evaluated,changes:impact.changes.length,products:[...products.values()],modules:[...modules.values()]};
}
