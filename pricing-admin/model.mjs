import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { consoleQuote } from "../site/configurator/console-model.mjs";
import { materialPrice } from "../site/configurator/sectional-materials.mjs";
import { sectionalQuote } from "../site/configurator/sectional-order.mjs";

const require = createRequire(import.meta.url);
const { quote, policyFor, applyPolicy } = require("../site/configurator/pricing.js");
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
export const categories = JSON.parse(readFileSync(new URL("./category-map.json", import.meta.url),"utf8"));
export const clone = (value) => JSON.parse(JSON.stringify(value));
export const equal = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);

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
  const shape = clone(data);
  delete shape.controls;
  for (const key of ['pricePolicy','standardFabricScale','cryptonRate','customPaidMarkup']) delete shape.matrix[key];
  for (const key of ['pricePolicy','standardFabricScale','blockSpringCorePer32','blockOakLegPremium','blockWalnutLegPremium']) delete shape.sectional.materialRules[key];
  delete shape.console.priceAdjustmentRate;
  compareShape(shape, baseline, "pricing");
  const validRate = value => Number.isFinite(value) && value > -1 && value <= 10;
  const policy = data.matrix.pricePolicy;
  if (policy) {
    if (!validRate(policy.catalogRate) || !policy.categoryRates || !policy.skuDeltas || !equal(policy.productCategories,categories)) throw Error('Invalid catalog pricing policy.');
    for(const [category,rate] of Object.entries(policy.categoryRates)) if(!Object.values(categories).includes(category)||!validRate(rate))throw Error('Invalid category adjustment.');
    for(const [id,skus] of Object.entries(policy.skuDeltas)) {
      const product=data.matrix.products[id]; if(!product)throw Error('Unknown product adjustment.');
      const validSkus=new Set([product.default,...product.variants,...(product.tableVariants||[]),...(product.tableSizes||[])].flatMap(v=>[v.sku,v.deepSku]).filter(Boolean));
      for(const [sku,delta] of Object.entries(skus))if(!validSkus.has(sku)||!Number.isFinite(delta)||Math.abs(delta)>100000)throw Error('Invalid factory SKU adjustment.');
    }
    const rate=category=>policy.categoryRates[category]||policy.catalogRate;
    if(!equal(data.sectional.materialRules.pricePolicy,{sectionalRate:rate('Sectionals'),straightRate:rate('Sofas & Loveseats')})||data.console.priceAdjustmentRate!==rate('Tables'))throw Error('Specialty pricing policy must match the catalog.');
  } else if(data.sectional.materialRules.pricePolicy!==undefined||data.console.priceAdjustmentRate!==undefined)throw Error('Specialty pricing policy needs an approved catalog policy.');
  for(const [key,max] of [['cryptonRate',10000],['customPaidMarkup',1000],['standardFabricScale',100]])if(data.matrix[key]!==undefined&&(!Number.isFinite(data.matrix[key])||data.matrix[key]<0||data.matrix[key]>max))throw Error('Invalid upholstery control.');
  for (const key of ['blockSpringCorePer32','blockOakLegPremium','blockWalnutLegPremium']) {
    const value=data.sectional.materialRules[key];
    if(value!==undefined&&(!Number.isFinite(value)||value<0||value>10000))throw Error('Invalid Block option price.');
  }
  if(data.matrix.standardFabricScale!==data.sectional.materialRules.standardFabricScale)throw Error('Standard material allowances must agree across the catalog and sectionals.');
  if(data.controls!==undefined) {
    const controls=data.controls;
    if(!controls||typeof controls!=='object'||Array.isArray(controls)||Object.keys(controls).some(k=>!['materials','costModel','cryptonMode'].includes(k)))throw Error('Invalid control assumptions.');
    if(controls.cryptonMode!==undefined&&!['hold','reprice'].includes(controls.cryptonMode))throw Error('Invalid included material mode.');
    for(const [name,rate] of Object.entries(controls.materials||{}))if(!['crypton','burch','moore','carroll','culp'].includes(name)||!rate||!Number.isFinite(rate.cost)||rate.cost<0||rate.cost>10000||!Number.isFinite(rate.markup)||rate.markup<0||rate.markup>1000)throw Error('Invalid material cost assumption.');
    for(const value of Object.values(controls.costModel||{}))if(typeof value!=='boolean'&&(!Number.isFinite(value)||value<0||value>100000))throw Error('Invalid cost model assumption.');
  }
  for (const key of ["leatherRate", "carrollRate", "burchRate"]) {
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
  for (const [width, boards] of Object.entries(data.console).filter(([key])=>/^\d+$/.test(key)))
    for (const [board, prices] of Object.entries(boards)) {
      if (
        prices.some(
          (value, index) =>
            value <= 0 || (index > 0 && value < prices[index - 1]),
        )
      )
        throw Error(`Invalid console ladder for ${width}′ ${board} board.`);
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
          ["Custom Crypton", { customUpholstery: { grade: "crypton" } }],
          ["Custom paid fabric ($40/yd)", { customUpholstery: { grade: "paid", cost: 40, unit: "yard" } }],
          ["Custom paid leather ($6/sq ft)", { customUpholstery: { grade: "paid", cost: 6, unit: "sq ft" } }],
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
  for (const width of Object.keys(data.console).filter(key=>/^\d+$/.test(key)))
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
  // Quote a complete modular Block layout to expose option and category changes.
  const blockLayout = {
    system: "block", family: "Block", layout: {
      shape: "L", depth: 40, block: true, family: "Block", mixWidths: false,
      mirrored: false, runs: [{ bay: 32 }, { bay: 32 }],
    },
    assembly: { shape: "L", a: ["80308L"], b: ["80308R"] },
    finish: "Clear Coat", leg: "Block Leg",
  };
  for (const cover of ["fabric", "burch", "leather", "carroll"])
    for (const insert of ["foam", "spring"])
      for (const wood of ["German Beech", "White Oak", "Walnut"])
        add(
          `sectional/block/layout/${cover}/${insert}/${wood}`,
          "Block sectional · L",
          `${cover} · ${insert} · ${wood}`,
          () => sectionalQuote(data.sectional, { ...blockLayout, cover, insert, wood }, data.matrix, quote).amount,
        );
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

export function inspectPrice(approved,draft,productId,selections) {
  if(!Object.hasOwn(draft.matrix.products,productId))throw Error('Unknown catalog product.');
  const describe=data=>{
    const product=data.matrix.products[productId],trace=[];
    const result=quote(product,data.matrix,selections,trace);
    return {amount:result.amount,detail:result.detail,variant:result.variant,deep:result.deep,trace,category:categories[productId]};
  };
  return {approved:describe(approved),draft:describe(draft)};
}

/** Preserve existing advertised starting/default bases, applying the actual quote change.
 * Products can advertise a minimum that differs from the initially configured build. */
export function catalogDisplayIndex(data) {
  const index = {};
  // Compute the operational change before the new policy so advertised minimums
  // receive the same percentage even when the initial build costs more.
  const operational = { ...data.matrix };
  delete operational.pricePolicy;
  for (const [id, product] of Object.entries(data.matrix.products)) {
    const original = baseline.matrix.products[id];
    const variants = [product.default, ...(product.tableVariants || product.tableSizes || product.variants)];
    const priorVariants = [original.default, ...(original.tableVariants || original.tableSizes || original.variants)];
    const adjusted = (raw, priorRaw, i, identifiedSku = true) => {
      if (!Number.isFinite(raw)) return null;
      const oldBuild = priorVariants[i], build = variants[i];
      const before = amount(() => quote(original, baseline.matrix, selectionsFor(original, oldBuild)).amount);
      const after = amount(() => quote(product, operational, selectionsFor(product, build)).amount);
      if (after === null && before !== null) return null;
      const delta = before !== null && after !== null ? after - before : 0;
      const value = Math.round((delta && Number.isFinite(priorRaw) ? priorRaw + delta : raw) * 100) / 100;
      return applyPolicy(value, policyFor(data.matrix, id, identifiedSku ? build.sku : null));
    };
    const priorDisplay = original.displayPrice || original.price;
    const display = product.displayPrice || product.price;
    const start = priorVariants.findIndex(v => v.price === priorDisplay);
    index[id] = {
      display: adjusted(display, priorDisplay, Math.max(start, 0), start >= 0),
      initial: adjusted(product.price, original.price, 0),
      default: adjusted(product.default.price, original.default.price, 0),
      variants: variants.slice(1).map((v, i) => adjusted(v.price, priorVariants[i+1].price, i+1)),
    };
  }
  return index;
}
