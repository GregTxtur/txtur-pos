"use strict";
const $ = (selector) => document.querySelector(selector);
const content = $("#content");
const clone = (value) => JSON.parse(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const money = (value) =>
  value == null
    ? "—"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        maximumFractionDigits: 2,
      }).format(value);
const headings = {
  controls: "Controls",
  products: "Product matrix",
  full: "Full matrix",
  sectionals: "Sectional modules",
  consoles: "Console pricing",
  review: "Review & publish",
  history: "Revision history",
};
let state,
  draft,
  page = "controls",
  productId = "",
  query = "",
  report = null,
  busy = false;
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (cls) node.className = cls;
  return node;
}
function button(text, fn, cls = "quiet") {
  const node = el("button", text, cls);
  node.type = "button";
  node.onclick = fn;
  return node;
}
function panel(title, description) {
  const node = el("article", null, "panel");
  if (title) node.append(el("h2", title));
  if (description) node.append(el("p", description, "sub"));
  return node;
}
function say(text, error = false) {
  const node = $("#notice");
  node.hidden = !text;
  node.textContent = text || "";
  node.className = error ? "error" : "";
}
async function api(path, payload) {
  const res = await fetch(
    "/api/" + path,
    payload === undefined
      ? { cache: "no-store" }
      : {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        },
  );
  const data = await res.json();
  if (!res.ok) throw Error(data.error || "Request failed");
  return data;
}
function update(next) {
  state = next;
  draft = clone(state.draft);
  report = null;
  sync();
  render();
}
function dirty() {
  return !same(draft, state.draft);
}
function sync() {
  if (!state) return;
  $("#version").textContent =
    "Approved review version " + state.history[0].version;
  $("#dirty").textContent = dirty()
    ? "Unsaved edits"
    : !same(draft, state.approved)
      ? "Draft saved"
      : "Up to date";
  $("#save").disabled = busy || !state.admin || !dirty();
  if (state.distribution && !state.distribution.current)
    $("#dirty").textContent += " · Distribution pending";
  $("#admin").textContent = state.admin
    ? state.admin.name + " · Lock editing"
    : "Unlock editing";
  $("#review").disabled = busy;
}
function changed() {
  report = null;
  sync();
}
async function save() {
  if (busy || !state.admin || !dirty()) return;
  if (!confirm("Save these adjustments as a draft for review?")) return;
  busy = true;
  sync();
  say("");
  try {
    update(await api("save", { edit: state.edit, draft, confirmed: true }));
    say("Draft saved.");
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    sync();
    if (page === "review") loadReview();
  }
}
function goto(target) {
  page = target;
  productId = "";
  query = "";
  say("");
  render();
  if (target === "review") loadReview();
}
async function loadReview() {
  if (!state || busy) return;
  busy = true;
  sync();
  try {
    report = await api("review", { edit: state.edit, draft });
    if (page === "review") render();
  } catch (error) {
    say(error.message, true);
  } finally {
    busy = false;
    sync();
  }
}
function stat(value, label) {
  const node = el("div", null, "stat");
  node.append(el("strong", String(value)), el("span", label));
  return node;
}
function inputValue(
  value,
  apply,
  { step = "0.01", min = 0, max, integer = false, nullable = false } = {},
) {
  const input = el("input");
  input.type = "number";
  input.step = step;
  if (min !== null) input.min = min;
  if (max != null) input.max = max;
  input.value = value ?? "";
  input.readOnly = !state.admin;
  input.onchange = () => {
    const raw = input.value;
    const n = raw === "" && nullable ? null : Number(raw);
    if (
      (raw === "" && !nullable) ||
      (n !== null &&
        (!Number.isFinite(n) ||
          (min !== null && n < min) ||
          (max != null && n > max) ||
          (integer && !Number.isInteger(n))))
    ) {
      input.value = value ?? "";
      say("Enter a valid number.", true);
      return;
    }
    apply(n);
    value = n;
    changed();
    say("");
  };
  return input;
}
function field(label, help, input, unit = "") {
  const row = el("div", null, "field");
  const text = el("label", label);
  if (help) text.append(el("small", help));
  const id = "field-" + label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  input.id = id;
  text.htmlFor = id;
  const wrap = el("div", null, "input-wrap");
  wrap.append(input);
  if (unit) wrap.append(el("span", unit));
  row.append(text, wrap);
  const explanation = explanations[label];
  if (explanation) {
    const detail = el("details", null, "field-help");
    const summary = el("summary", "?");
    summary.setAttribute("aria-label", "Explain " + label);
    summary.title = "How " + label + " works";
    detail.append(summary, el("p", explanation));
    row.append(detail);
  }
  return row;
}
function controls() {
  const matrix = draft.matrix,
    section = draft.sectional;
  const stats = el("div", null, "stats");
  stats.append(
    stat(Object.keys(matrix.products).length, "Catalog products"),
    stat(
      Object.values(matrix.products).reduce((n, p) => n + p.variants.length, 0),
      "Standard variants",
    ),
    stat(Object.keys(section.block).length, "Block modules"),
  );
  content.append(stats);
  const grid = el("div", null, "grid");
  const materials = panel(
    "Upholstery rates",
    "Shared rates used by configured products and sectional pricing.",
  );
  for (const [key, label, unit] of [
    ["burchRate", "Burch", "$/yd"],
    ["leatherRate", "Moore & Giles", "$/sq ft"],
    ["carrollRate", "Carroll Leather", "$/sq ft"],
  ])
    materials.append(
      field(
        label,
        "Retail upholstery rate",
        inputValue(
          matrix[key],
          (value) => {
            matrix[key] = value;
            section.materialRules[key] = value;
          },
          { min: 0.01 },
        ),
        unit,
      ),
    );
  const rules = panel(
    "Pricing rules",
    "Apply uniform changes to the catalog and applicable sectional rules.",
  );
  rules.append(
    field(
      "Rounding cap",
      "Maximum percentage increase when rounding",
      inputValue(
        matrix.roundingCap * 100,
        (value) => {
          matrix.roundingCap = value / 100;
          section.rounding.cap = value / 100;
        },
        { max: 100 },
      ),
      "%",
    ),
  );
  const endings = el("input");
  endings.value = section.rounding.endings.join(", ");
  endings.readOnly = !state.admin;
  endings.onchange = () => {
    const values = endings.value
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)
      .map(Number);
    if (
      values.length !== 2 ||
      new Set(values).size !== 2 ||
      values.some((v) => !Number.isInteger(v) || v < 0 || v > 9)
    ) {
      say("Enter two distinct ending digits.", true);
      endings.value = section.rounding.endings.join(", ");
      return;
    }
    section.rounding.endings = values;
    for (const p of Object.values(matrix.products))
      p.pricingRules.roundingEndings = [...values];
    changed();
    say("");
  };
  rules.append(
    field("Price endings", "Whole-dollar finishing digits", endings),
  );
  rules.append(
    field(
      "Premium wood legs",
      "Standard per-leg premium; explicit overrides remain in their products.",
      inputValue(section.materialRules.sofaPremiumLeg, (value) => {
        section.materialRules.sofaPremiumLeg = value;
        for (const p of Object.values(matrix.products))
          p.pricingRules.premiumLegRate = value;
      }),
      "$/leg",
    ),
  );
  const sectional = panel(
    "Sectional pricing",
    "Controls specific to the sofa-system calculation.",
  );
  sectional.append(
    field(
      "Sectional adjustment",
      "Applied to configured sectional total",
      inputValue(
        section.materialRules.adjustment * 100,
        (value) => (section.materialRules.adjustment = value / 100),
        { min: -99, max: 1000 },
      ),
      "%",
    ),
  );
  const toggle = el("input");
  toggle.type = "checkbox";
  toggle.checked = section.materialRules.sofaModulePricing;
  toggle.disabled = !state.admin;
  toggle.onchange = () => {
    section.materialRules.sofaModulePricing = toggle.checked;
    changed();
  };
  sectional.append(
    field(
      "Sofa module pricing",
      "Apply the custom Deep-seat upgrade",
      toggle,
    ),
    field(
      "Custom Deep premium",
      "Per seating position, for configurations outside the fixed catalog",
      inputValue(section["80410"].deepPremium, value => {
        section["80410"].deepPremium = value;
      }, { min: 0 }),
      "$/seat",
    ),
  );
  const scope = panel(
    "Pricing sources",
    "The original calculation engine is used for every review.",
  );
  scope.append(
    el(
      "p",
      "Product-specific prices, fabric charges, yardage, dimensions and exceptions are available in Product matrix. Console board sizes and sectional components have dedicated tables.",
      "sub",
    ),
    el(
      "p",
      "The Crypton custom-material rate, paid-cost markup and Block-specific option rules currently live in the calculation code. Their migration to editable controls needs a separate pricing parity check.",
      "sub",
    ),
  );
  grid.append(materials, rules, sectional, scope);
  content.append(grid);
}
function table(headers) {
  const wrap = el("div", null, "table-wrap");
  const t = el("table"),
    head = el("thead"),
    row = el("tr"),
    body = el("tbody");
  for (const header of headers) row.append(el("th", header));
  head.append(row);
  t.append(head, body);
  wrap.append(t);
  return { wrap, body };
}
function searchBar(placeholder, onInput) {
  const box = el("div", null, "searchbar"),
    input = el("input");
  input.type = "search";
  input.placeholder = placeholder;
  input.value = query;
  const count = el("small", "");
  input.oninput = () => {
    query = input.value;
    onInput(count);
  };
  box.append(input, count);
  return { box, count };
}
const cell = (row, text, cls) => {
  const td = el("td", text, cls);
  row.append(td);
  return td;
};
function changeDefault(product, key, value) {
  const old = clone(product.default);
  product.default[key] = value;
  for (const list of [
    product.variants,
    product.tableVariants,
    product.tableSizes,
  ])
    if (list)
      for (const variant of list) {
        if (
          same(variant, old) ||
          (old.sku &&
            variant.sku === old.sku &&
            same(variant.dimensions, old.dimensions) &&
            variant[key] === old[key])
        )
          variant[key] = value;
      }
}
function productList() {
  const p = panel(
    null,
    "Search by product name or factory SKU. Select a product to view every configuration.",
  );
  const { wrap, body } = table([
    "Product",
    "Factory SKU",
    "Base price",
    "Fabric yd",
    "Leather sq ft",
    "Variants",
  ]);
  const rows = () =>
    Object.entries(draft.matrix.products)
      .filter(([key, v]) =>
        `${key} ${v.title} ${v.default.sku || ""} ${v.variants.map((x) => x.sku || "").join(" ")}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
      .sort((a, b) => a[1].title.localeCompare(b[1].title));
  const fill = (count) => {
    body.replaceChildren();
    const found = rows();
    count.textContent = found.length + " products";
    for (const [id, product] of found) {
      const row = el("tr");
      const title = cell(row);
      title.append(
        button(
          product.title,
          () => {
            productId = id;
            render();
          },
          "name-link",
        ),
      );
      if (product.shopHidden)
        title.append(el("span", "Hidden from shop", "muted"));
      cell(row, product.default.sku || "—");
      cell(row, money(product.price), "num");
      cell(row, String(product.default.fabricYards ?? "—"), "num");
      cell(row, String(product.default.leatherArea ?? "—"), "num");
      cell(row, String(product.variants.length), "num");
      body.append(row);
    }
  };
  const { box, count } = searchBar("Search products or SKUs", fill);
  p.append(box, wrap);
  fill(count);
  content.append(p);
}
function editableJson(title, value, apply) {
  const details = el("details");
  details.append(el("summary", title));
  const area = el("textarea");
  area.spellcheck = false;
  area.value = JSON.stringify(value, null, 2);
  area.readOnly = !state.admin;
  details.append(
    area,
    button(
      state.admin ? "Apply structured edits" : "Unlock editing to make changes",
      () => {
        if (!state.admin) {
          $("#admin-dialog").showModal();
          return;
        }
        try {
          apply(JSON.parse(area.value));
          changed();
          say("Structured edits applied to draft.");
          render();
        } catch (error) {
          say(error.message, true);
        }
      },
      "outline",
    ),
  );
  return details;
}
function productDetail() {
  const product = draft.matrix.products[productId];
  const p = panel();
  p.append(
    button(
      "← All products",
      () => {
        productId = "";
        render();
      },
      "back",
    ),
    el("h2", product.title),
    el(
      "p",
      `${product.default.sku || "Factory SKU pending"} · ${product.variants.length} variants`,
      "sub",
    ),
  );
  const grid = el("div", null, "detail-grid");
  function num(label, v, apply, opts) {
    const div = el("div");
    div.append(el("label", label), inputValue(v, apply, opts));
    grid.append(div);
  }
  num(
    "Base retail price ($)",
    product.price,
    (value) => {
      const old = product.price;
      product.price = value;
      if (product.default.price === old) changeDefault(product, "price", value);
    },
    { min: 0.01 },
  );
  if (Object.hasOwn(product, "displayPrice"))
    num(
      "Advertised starting price ($)",
      product.displayPrice,
      (value) => (product.displayPrice = value),
      { min: 0.01 },
    );
  for (const [key, label] of [
    ["fabricCharge", "Included fabric ($)"],
    ["fabricYards", "Fabric yards"],
    ["leatherArea", "Leather square feet"],
    ["deepFabricYards", "Deep fabric yards"],
    ["deepLeatherArea", "Deep leather square feet"],
  ]) {
    if (!Object.hasOwn(product.default, key)) continue;
    num(
      label,
      product.default[key],
      (value) => {
        const old = product.default[key];
        changeDefault(product, key, value);
        if (key === "fabricCharge" && product.fabricCharge === old)
          product.fabricCharge = value;
      },
      { nullable: true },
    );
  }
  p.append(grid);
  const variants = panel(
    "Configuration records",
    "The default and alternate builds retain their SKU, dimensions and material requirements.",
  );
  const { wrap, body } = table([
    "Build",
    "SKU",
    "Retail price",
    "Fabric yd",
    "Leather sq ft",
    "W × D × H",
  ]);
  for (const v of [
    product.default,
    ...(product.tableVariants || product.tableSizes || product.variants),
  ]) {
    const row = el("tr");
    cell(
      row,
      v === product.default
        ? "Default"
        : v.size || v.name || v.wood || "Variant",
    );
    cell(row, v.sku || "—");
    cell(row, money(v.price), "num");
    cell(row, String(v.fabricYards ?? "—"), "num");
    cell(row, String(v.leatherArea ?? "—"), "num");
    cell(
      row,
      [v.dimensions?.width, v.dimensions?.depth, v.dimensions?.height]
        .map((x) => x ?? "—")
        .join(" × "),
    );
    body.append(row);
  }
  variants.append(wrap);
  p.append(
    editableJson(
      "Advanced product fields and variant records",
      product,
      (value) => (draft.matrix.products[productId] = value),
    ),
  );
  content.append(p, variants);
}
function sectionals() {
  const p = panel(
    null,
    "Edit individual module prices and material requirements. Sofa System module rows marked Initial leather estimate use 110 square feet per 8 fabric yards until factory quantities are confirmed. Fixed catalog sectional material totals update from these module quantities. Shared module rules are managed in Controls.",
  );
  const { wrap, body } = table([
    "System / module",
    "SKU",
    "Base price ($)",
    "Fabric yd",
    "Leather sq ft",
    "Fabric included ($)",
  ]);
  const fill = (count) => {
    body.replaceChildren();
    let n = 0;
    for (const [system, source] of [
      ["Sofa system", draft.sectional],
      ["Block", draft.sectional.block],
    ])
      for (const [id, module] of Object.entries(source)) {
        if (
          !Number.isFinite(module?.price) ||
          !`${id} ${module.name} ${system}`
            .toLowerCase()
            .includes(query.toLowerCase())
        )
          continue;
        n++;
        const row = el("tr");
        const title = cell(row, module.name);
        title.append(el("small", system, "muted"));
        if (system === "Sofa system" && id.startsWith("SS-"))
          title.append(el("small", "Initial leather estimate", "muted"));
        cell(row, module.factorySku || id);
        for (const key of [
          "price",
          "fabricYards",
          "leatherArea",
          "fabricCharge",
        ]) {
          const td = cell(row, null, "num");
          if (Object.hasOwn(module, key))
            td.append(
              inputValue(module[key], (value) => (module[key] = value), {
                nullable: module[key] === null,
                min: 0,
              }),
            );
          else td.textContent = "—";
        }
        body.append(row);
      }
    count.textContent = n + " modules";
  };
  const { box, count } = searchBar("Search module or SKU", fill);
  p.append(box, wrap);
  fill(count);
  p.append(
    editableJson(
      "Advanced sectional catalog",
      draft.sectional,
      (value) => (draft.sectional = value),
    ),
  );
  content.append(p);
}
function consoles() {
  const p = panel(
    "Board price ladder",
    "The existing LVL console engine calculates prices from width, board depth, height and shelf count.",
  );
  const { wrap, body } = table([
    "Board",
    "Depth",
    "No shelves",
    "1 shelf",
    "2 shelves",
    "3 shelves",
  ]);
  for (const [width, boards] of Object.entries(draft.console))
    for (const [board, values] of Object.entries(boards)) {
      const row = el("tr");
      cell(row, width + "′");
      cell(row, board === "half" ? "Half board" : "Full board");
      values.forEach((value, index) =>
        cell(row, null, "num").append(
          inputValue(value, (n) => (values[index] = n), { min: 0.01 }),
        ),
      );
      body.append(row);
    }
  p.append(wrap);
  content.append(p);
}
function reviewPage() {
  if (!report) {
    content.append(
      panel(
        "Preparing review",
        "Comparing the original and draft calculations…",
      ),
    );
    return;
  }
  const stats = el("div", null, "stats");
  stats.append(
    stat(report.evaluated, "Price scenarios checked"),
    stat(report.changes.length, "Price changes"),
    stat(report.unavailable, "Newly unavailable"),
  );
  content.append(stats);
  const p = panel(
    "Price impact",
    "Review changes before approving a new version. Scenarios are representative calculations using the actual engine.",
  );
  if (!report.changes.length)
    p.append(el("p", "No price changes in the checked scenarios."));
  else {
    const { wrap, body } = table([
      "Product",
      "Configuration",
      "Approved",
      "Draft",
      "Change",
    ]);
    const fill = (count) => {
      body.replaceChildren();
      const rows = report.changes.filter((row) =>
        `${row.label} ${row.configuration}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      );
      count.textContent = `${Math.min(rows.length, 150)} of ${rows.length}`;
      for (const data of rows.slice(0, 150)) {
        const row = el("tr");
        cell(row, data.label);
        cell(row, data.configuration);
        cell(row, money(data.before), "num");
        cell(row, money(data.price), "num");
        cell(
          row,
          data.delta === null
            ? "Availability changed"
            : `${data.delta > 0 ? "+" : ""}${money(data.delta)}`,
          data.delta > 0 ? "num delta-up" : "num delta-down",
        );
        body.append(row);
      }
    };
    const { box, count } = searchBar("Filter price changes", fill);
    p.append(box, wrap);
    fill(count);
  }
  content.append(p);
  const approve = panel(
    "Approve review version",
    "Save changes, review their pricing impact, then authorize publication. Connected applications read the approved release.",
  );
  if (same(draft, state.approved))
    approve.append(
      el("p", "The current draft matches the approved version.", "sub"),
    );
  else if (!state.admin)
    approve.append(
      el("p", "Unlock administrator editing to approve a version.", "sub"),
    );
  else if (dirty())
    approve.append(
      el(
        "p",
        "Save the draft and review the saved changes before approval.",
        "sub",
      ),
    );
  else {
    const note = el("textarea");
    note.placeholder = "What changed and why?";
    note.className = "note";
    const confirmation = el("input");
    confirmation.placeholder = "Type PUBLISH";
    confirmation.autocomplete = "off";
    const pin = el("input");
    pin.type = "password";
    pin.placeholder = "Re-enter administrator PIN";
    pin.inputMode = "numeric";
    pin.autocomplete = "current-password";
    const controls = el("div", null, "publish-fields");
    controls.append(note, confirmation, pin);
    const action = button(
      "Approve review version",
      async () => {
        if (
          !note.value.trim() ||
          confirmation.value !== "PUBLISH" ||
          !pin.value
        ) {
          say("Add a note, type PUBLISH and re-enter your PIN.", true);
          return;
        }
        if (!confirm("Authorize this new review pricing version?")) return;
        busy = true;
        sync();
        try {
          update(
            await api("publish", {
              edit: state.edit,
              draft,
              note: note.value,
              confirmation: confirmation.value,
              pin: pin.value,
            }),
          );
          say(
            state.distribution?.current !== false
              ? "Approved pricing version saved."
              : "Approved version saved. Distribution needs retry.",
            state.distribution?.current === false,
          );
        } catch (error) {
          say(error.message, true);
        } finally {
          pin.value = "";
          busy = false;
          sync();
          if (page === "review") loadReview();
        }
      },
      "primary",
    );
    action.disabled = report.unavailable > 0;
    approve.append(controls, action);
    if (report.unavailable)
      approve.append(
        el(
          "p",
          "Resolve newly unavailable configurations before approval.",
          "sub",
        ),
      );
  }
  content.append(approve);
}

function history() {
  const p = panel(
    "Approved versions",
    "Restore earlier pricing as an editable draft, then review and approve it when ready. Restoring a version before the Sofa System correction retains the corrected upholstery quantities and dimensions. The current fixed Deep pricing rule remains in effect.",
  );
  for (const version of state.history) {
    const row = el("div", null, "history-entry");
    const copy = el("div");
    copy.append(
      el("h3", `Version ${version.version} · ${version.note}`),
      el("small", new Date(version.created).toLocaleString(), "muted"),
    );
    row.append(
      copy,
      version.version === state.history[0].version
        ? el("span", "Current", "pill")
        : button("Restore as draft", async () => {
            if (!state.admin) {
              $("#admin-dialog").showModal();
              return;
            }
            if (!confirm("Restore this approved version as a new draft?"))
              return;
            if (dirty() && !confirm("Replace unsaved draft edits?")) return;
            try {
              update(
                await api("restore", {
                  edit: state.edit,
                  version: version.version,
                  confirmed: true,
                }),
              );
              say("Earlier version restored as draft.");
              goto("review");
            } catch (error) {
              say(error.message, true);
            }
          }),
    );
    p.append(row);
  }
  if (state.distribution && !state.distribution.current && state.admin)
    p.append(
      button("Retry approved release distribution", async () => {
        if (!confirm("Distribute the existing approved version?")) return;
        try {
          update(
            await api("distribute", { edit: state.edit, confirmed: true }),
          );
          say("Approved release distributed.");
        } catch (error) {
          say(error.message, true);
        }
      }),
    );
  const exportLink = el("a", "Download approved pricing release", "outline");
  exportLink.href = "/api/release";
  exportLink.download = "txtur-pricing-release.json";
  p.append(exportLink);
  content.append(p);
}
const explanations = {
  Burch:
    "The existing furniture price includes a standard fabric allowance. Burch pricing adds the difference between the required yards multiplied by this retail rate and that included allowance. It never subtracts a negative Burch upgrade. The same rate applies to sectional modules using their own material requirements.",
  "Moore & Giles":
    "For a leather selection, the engine multiplies required leather square feet by this rate, then removes the fabric cost already included in the furniture price. A missing leather area or included fabric charge may require review.",
  "Carroll Leather":
    "The Carroll leather calculation uses this rate per square foot in place of the Moore & Giles rate. The engine uses the confirmed leather area, the existing included fabric charge, and the chosen configuration.",
  "Rounding cap":
    "The engine calculates the next allowed price ending. It uses the rounded price only if the increase fits within this percentage of the unrounded amount. Otherwise the exact calculated amount remains. The setting applies to the catalog and sectional calculation paths.",
  "Price endings":
    "The two digits define the preferred last whole-dollar digits for adjusted prices. For example, 5 and 9 can turn an eligible $1,571 calculated price into $1,575, subject to the rounding cap. The base catalog prices already recorded in the matrix are retained.",
  "Premium wood legs":
    "Multiplies the recorded leg count by the standard premium when a premium wood selection applies. An explicit product surcharge can override the standard rate. Block-specific component options use separate existing rules.",
  "Custom Deep premium":
    "A custom Sofa System layout uses this rate for each seating position. A tight corner counts as one position, a fused arc corner as two, and a chaise as one. The premium is independent of upholstery and is included before the final configured price is rounded.",
  "Sectional adjustment":
    "After applicable sectional component and upholstery or finish adjustments, the sectional engine multiplies the amount by one plus this percentage, then applies its rounding rule. The main standard product catalog is unaffected by this sectional adjustment.",
  "Sofa module pricing":
    "Enables the custom Deep-seat charge. Matching catalog products always use their own recorded fixed premium.",
};
let fullMode = "workbook",
  workbookSheet = 0,
  workbookRow = 1,
  workbookColumn = 1,
  workbookRequest = 0;
function columnLetters(value) {
  let label = "";
  for (let n = value; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + ((n - 1) % 26)) + label;
  return label;
}
function fullMatrix() {
  const tabs = el("div", null, "matrix-tabs");
  tabs.append(
    button(
      "Original workbook",
      () => {
        fullMode = "workbook";
        render();
      },
      fullMode === "workbook" ? "primary" : "outline",
    ),
    button(
      "Operational configurations",
      () => {
        fullMode = "operational";
        render();
      },
      fullMode === "operational" ? "primary" : "outline",
    ),
  );
  content.append(tabs);
  if (fullMode === "workbook") showWorkbook();
  else showOperational();
}
async function showWorkbook() {
  const request = ++workbookRequest;
  const panelNode = panel(
    "Source workbook",
    "View the original Excel sheets, cached values and formulas. Current approved operational changes are tracked separately in Matrix.",
  );
  const download = el("a", "Download Excel workbook", "outline");
  download.href = "/api/workbook-download";
  panelNode.append(download, el("p", "Loading worksheet…", "sub"));
  content.append(panelNode);
  try {
    const sheet = await api(
      `workbook?sheet=${workbookSheet}&row=${workbookRow}&column=${workbookColumn}`,
    );
    if (
      request !== workbookRequest ||
      page !== "full" ||
      fullMode !== "workbook"
    )
      return;
    panelNode.lastChild.remove();
    const toolbar = el("div", null, "workbook-toolbar");
    const select = el("select");
    select.setAttribute("aria-label", "Workbook sheet");
    sheet.sheets.forEach((name, index) => {
      const option = el("option", name);
      option.value = index;
      select.append(option);
    });
    select.value = workbookSheet;
    select.onchange = () => {
      workbookSheet = Number(select.value);
      workbookRow = 1;
      workbookColumn = 1;
      render();
    };
    const marker = el(
      "small",
      `${sheet.rows.toLocaleString()} rows × ${sheet.columns} columns`,
      "muted",
    );
    const go = (row, column) => {
      workbookRow = Math.max(1, Math.min(sheet.rows, row));
      workbookColumn = Math.max(1, Math.min(sheet.columns, column));
      render();
    };
    const rowInput = el("input");
    rowInput.type = "number";
    rowInput.min = 1;
    rowInput.max = sheet.rows;
    rowInput.value = workbookRow;
    rowInput.setAttribute("aria-label", "First row");
    const columnInput = el("input");
    columnInput.value = columnLetters(workbookColumn);
    columnInput.setAttribute("aria-label", "First column");
    toolbar.append(
      select,
      marker,
      button("↑ Rows", () => go(workbookRow - 40, workbookColumn)),
      button("↓ Rows", () => go(workbookRow + 40, workbookColumn)),
      button("← Columns", () => go(workbookRow, workbookColumn - 12)),
      button("→ Columns", () => go(workbookRow, workbookColumn + 12)),
      rowInput,
      columnInput,
      button("Go", () => {
        const raw = columnInput.value.trim().toUpperCase();
        if (
          !/^[A-Z]{1,3}$/.test(raw) ||
          !Number.isInteger(Number(rowInput.value))
        )
          return say("Enter a valid row and column.", true);
        const column = [...raw].reduce(
          (n, letter) => n * 26 + letter.charCodeAt(0) - 64,
          0,
        );
        go(Number(rowInput.value), column);
      }),
    );
    panelNode.append(toolbar);
    const formulaBar = el("div", null, "formula-bar");
    formulaBar.append(
      el("strong", "Cell"),
      el("span", "Select a cell to see its value and formula."),
    );
    panelNode.append(formulaBar);
    const endRow = Math.min(sheet.rows, workbookRow + 39),
      endColumn = Math.min(sheet.columns, workbookColumn + 11);
    const cols = Array.from(
      { length: endColumn - workbookColumn + 1 },
      (_, i) => columnLetters(workbookColumn + i),
    );
    const { wrap, body } = table(["Row", ...cols]);
    wrap.classList.add("workbook-grid");
    for (let row = workbookRow; row <= endRow; row++) {
      const tr = el("tr");
      cell(tr, String(row), "workbook-row");
      for (const col of cols) {
        const key = col + row;
        const entry = sheet.cells[key];
        const td = cell(tr);
        const text = entry?.value ?? "";
        const b = button(
          String(text),
          () => {
            formulaBar.replaceChildren(
              el("strong", key),
              el(
                "span",
                entry?.formula
                  ? "=" + entry.formula
                  : String(entry?.value ?? "Blank cell"),
              ),
            );
            document
              .querySelectorAll(".workbook-grid .active-cell")
              .forEach((n) => n.classList.remove("active-cell"));
            b.classList.add("active-cell");
          },
          "workbook-cell",
        );
        if (entry?.formula) b.classList.add("formula-cell");
        b.title = entry?.formula ? "=" + entry.formula : String(text);
        td.append(b);
      }
      body.append(tr);
    }
    panelNode.append(
      wrap,
      el(
        "p",
        `Showing rows ${workbookRow}–${endRow}, columns ${cols[0]}–${cols.at(-1)}. Formula cells are marked in sage. Values are stored Excel results.`,
        "sub workbook-foot",
      ),
    );
  } catch (error) {
    if (request === workbookRequest) {
      panelNode.lastChild.textContent = error.message;
      say("Workbook could not load.", true);
    }
  }
}
function flat(value, prefix, result) {
  for (const [key, item] of Object.entries(value || {})) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (item && typeof item === "object" && !Array.isArray(item))
      flat(item, name, result);
    else result[name] = Array.isArray(item) ? JSON.stringify(item) : item;
  }
}
function showOperational() {
  const rows = [];
  for (const [id, product] of Object.entries(draft.matrix.products)) {
    const {
      default: standard,
      variants,
      tableVariants,
      tableSizes,
      ...other
    } = product;
    const settings = {};
    flat(other, "Product", settings);
    for (const [kind, entries] of [
      ["Default", [standard]],
      ["Variant", variants],
      ["Table variant", tableVariants || []],
      ["Table size", tableSizes || []],
    ])
      entries.forEach((entry, index) => {
        const values = {
          Product: product.title,
          Record: kind + (kind === "Default" ? "" : ` ${index + 1}`),
          SKU: entry.sku,
          Price: entry.price,
          "Catalog base price": product.price,
          "Fabric yards": entry.fabricYards,
          "Leather sq ft": entry.leatherArea,
          "Deep SKU": entry.deepSku,
          "Deep price delta": entry.deepPrice,
          "Deep fabric yards": entry.deepFabricYards,
          "Deep leather sq ft": entry.deepLeatherArea,
          Width: entry.dimensions?.width,
          Depth: entry.dimensions?.depth,
          Height: entry.dimensions?.height,
          Wood: entry.wood,
          Orientation: entry.orientation,
          Layout: entry.layout,
          "Included fabric": entry.fabricCharge,
        };
        flat(entry, "Build", values);
        Object.assign(values, settings);
        rows.push({ id, values });
      });
  }
  const core = [
    "Product",
    "Record",
    "SKU",
    "Price",
    "Catalog base price",
    "Fabric yards",
    "Leather sq ft",
    "Deep SKU",
    "Deep price delta",
    "Deep fabric yards",
    "Deep leather sq ft",
    "Width",
    "Depth",
    "Height",
    "Wood",
    "Orientation",
    "Layout",
    "Included fabric",
  ];
  const all = [...new Set(rows.flatMap((row) => Object.keys(row.values)))];
  const p = panel(
    "Operational configurations",
    "One row per source configuration record. Search, page through the catalog, or reveal the complete set of underlying fields. Select a product to open its editor.",
  );
  let showAll = false,
    offset = 0;
  const area = el("div");
  const tools = el("div", null, "workbook-toolbar");
  const search = el("input");
  search.type = "search";
  search.placeholder = "Search products or SKUs";
  const count = el("small", "");
  const columnToggle = button("All fields", () => {
    showAll = !showAll;
    columnToggle.textContent = showAll ? "Core fields" : "All fields";
    draw();
  });
  search.oninput = () => {
    offset = 0;
    draw();
  };
  tools.append(
    search,
    count,
    columnToggle,
    button("← Previous", () => {
      offset = Math.max(0, offset - 40);
      draw();
    }),
    button("Next →", () => {
      if (offset + 40 < filtered().length) offset += 40;
      draw();
    }),
  );
  const filtered = () =>
    rows.filter((row) =>
      `${row.values.Product} ${row.values.SKU || ""} ${row.values.Record}`
        .toLowerCase()
        .includes(search.value.toLowerCase()),
    );
  function draw() {
    area.replaceChildren();
    const columns = showAll ? all : core;
    const matching = filtered();
    count.textContent = `${Math.min(offset + 40, matching.length)} of ${matching.length} records · ${columns.length} fields`;
    const { wrap, body } = table(columns);
    wrap.classList.add("workbook-grid");
    for (const { id, values } of matching.slice(offset, offset + 40)) {
      const tr = el("tr");
      for (const column of columns) {
        const value = values[column];
        const td = cell(tr);
        if (column === "Product") {
          td.append(
            button(
              String(value),
              () => {
                page = "products";
                productId = id;
                render();
              },
              "name-link",
            ),
          );
        } else {
          td.textContent = value == null ? "—" : String(value);
          td.title = td.textContent;
        }
      }
      body.append(tr);
    }
    area.append(wrap);
  }
  p.append(tools, area);
  content.append(p);
  draw();
}

function render() {
  if (!state) return;
  $("#heading").textContent = headings[page];
  document
    .querySelectorAll("nav button")
    .forEach((b) => b.classList.toggle("selected", b.dataset.page === page));
  content.replaceChildren();
  if (page === "controls") controls();
  else if (page === "products") productId ? productDetail() : productList();
  else if (page === "full") fullMatrix();
  else if (page === "sectionals") sectionals();
  else if (page === "consoles") consoles();
  else if (page === "review") reviewPage();
  else history();
  sync();
}
for (const nav of document.querySelectorAll("nav button"))
  nav.onclick = () => goto(nav.dataset.page);
$("#admin").onclick = async () => {
  if (state.admin) {
    if (dirty() && !confirm("Discard unsaved adjustments and lock editing?"))
      return;
    update(await api("sign-out", {}));
  } else {
    $("#admin-error").textContent = "";
    $("#admin-dialog").showModal();
    $("#admin-pin").focus();
  }
};
$("#admin-cancel").onclick = () => $("#admin-dialog").close();
$("#admin-form").onsubmit = async (event) => {
  event.preventDefault();
  const pin = $("#admin-pin");
  try {
    update(await api("sign-in", { pin: pin.value }));
    $("#admin-dialog").close();
    say("Administrator editing unlocked.");
  } catch (error) {
    $("#admin-error").textContent = error.message;
  } finally {
    pin.value = "";
  }
};
$("#save").onclick = save;
$("#review").onclick = () => goto("review");
window.addEventListener("beforeunload", (event) => {
  if (state && dirty()) {
    event.preventDefault();
    event.returnValue = "";
  }
});
api("state")
  .then(update)
  .catch((error) => say(error.message, true));
