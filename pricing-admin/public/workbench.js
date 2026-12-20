/* Matrix workspaces. This file uses the existing draft, review and administrator controls. */
const materialDefinitions = [
  {
    id: 'crypton',
    name: 'Crypton Home',
    detail: 'Included in base · per yd',
    cost: 21,
    markup: 33,
    key: 'cryptonRate'
  },
  {
    id: 'burch',
    name: 'Burch',
    detail: 'Fabric upgrade · per yd',
    cost: 52,
    markup: 33,
    key: 'burchRate'
  },
  {
    id: 'moore',
    name: 'Moore & Giles',
    detail: 'Leather replacement · per sq ft',
    cost: 6.15,
    markup: 33,
    key: 'leatherRate'
  },
  {
    id: 'carroll',
    name: 'Carroll Leather',
    detail: 'Buffered cost · per sq ft',
    cost: 3.25,
    markup: 33,
    key: 'carrollRate'
  },
  {id: 'culp', name: 'Culp Contract', detail: 'Workbook reference · per yd', cost: 21, markup: 33},
];
const roundCents = value => Math.round((value + Number.EPSILON) * 100) / 100;
const groupNames =
    ['Materials', 'Pricing policy', 'Cost & margin', 'Wood', 'Inserts & depth', 'Rounding'];
let controlGroup = 'Materials', impactTimer, impactRequest = 0, inspectorRequest = 0,
    inspectorKey = '', inspectorSelections = {};
function assumedRate(def) {
  const stored = draft.controls?.materials?.[def.id];
  if (stored) return stored;
  const charge = draft.matrix[def.key] ?? roundCents(def.cost * (1 + def.markup / 100));
  return {
    cost: Math.abs(charge - roundCents(def.cost * (1 + def.markup / 100))) < .001 ?
        def.cost :
        roundCents(charge / (1 + def.markup / 100)),
    markup: def.markup
  };
}
function controlAssumptions() {
  draft.controls ??= {};
  return draft.controls;
}
function setOptional(object, key, value, original) {
  if (value === original || value === undefined)
    delete object[key];
  else
    object[key] = value;
}
function applyCrypton() {
  const mode = draft.controls?.cryptonMode || 'hold';
  if (mode === 'hold') {
    setOptional(draft.matrix, 'cryptonRate', state.approved.matrix.cryptonRate, undefined);
    setOptional(
        draft.matrix, 'standardFabricScale', state.approved.matrix.standardFabricScale, undefined);
    setOptional(
        draft.sectional.materialRules, 'standardFabricScale',
        state.approved.sectional.materialRules.standardFabricScale, undefined);
  } else {
    const rate = assumedRate(materialDefinitions[0]);
    const charge = roundCents(rate.cost * (1 + rate.markup / 100));
    setOptional(draft.matrix, 'cryptonRate', charge, 27.93);
    setOptional(draft.matrix, 'standardFabricScale', charge / 27.93, 1);
    setOptional(draft.sectional.materialRules, 'standardFabricScale', charge / 27.93, 1);
  }
}
function materialChanged(def, key, value) {
  const current = {...assumedRate(def), [key]: value};
  const controls = controlAssumptions();
  controls.materials ??= {};
  controls.materials[def.id] = current;
  if (def.id === 'crypton')
    applyCrypton();
  else if (def.key) {
    const charge = roundCents(current.cost * (1 + current.markup / 100));
    draft.matrix[def.key] = charge;
    draft.sectional.materialRules[def.key] = charge;
  }
  changed();
}
function helpButton(label, description) {
  const detail = el('details', null, 'control-help');
  const icon = el('summary', '?');
  icon.title = label;
  icon.setAttribute('aria-label', 'Explain ' + label);
  detail.append(icon, el('p', description));
  return detail;
}
function workbenchControls() {
  const groups = el('nav', null, 'control-tabs');
  groups.setAttribute('aria-label', 'Pricing control groups');
  for (const name of groupNames)
    groups.append(button(name, () => {
      controlGroup = name;
      render();
    }, name === controlGroup ? 'control-tab active' : 'control-tab'));
  const shell = el('div', null, 'workbench-layout'), left = el('div', null, 'control-workspace'),
        right = el('aside', null, 'impact-workspace');
  const views = {
    Materials: materialControls,
    'Pricing policy': policyControls,
    'Cost & margin': costControls,
    Wood: woodControls,
    'Inserts & depth': insertControls,
    Rounding: roundingControls
  };
  views[controlGroup](left);
  const impact = panel('Impact preview', 'Comparing this draft with the approved release.');
  impact.id = 'control-impact';
  right.append(impact);
  shell.append(left, right);
  content.append(groups, shell);
  scheduleImpact();
}
function materialControls(target) {
  const p = panel(
      'Material rate schedule',
      'Supplier cost, markup and selling allowance. Cost assumptions are retained with the draft.');
  const {wrap, body} =
      table(['Material / applicability', 'Cost', 'Markup %', 'Selling charge', 'Details']);
  for (const def of materialDefinitions) {
    const model = assumedRate(def), row = el('tr');
    const cellTitle = cell(row);
    cellTitle.append(el('strong', def.name), el('small', def.detail, 'muted'));
    const charge =
        el('strong', money(roundCents(model.cost * (1 + model.markup / 100))), 'rate-charge');
    if (def.key) {
      const cost = inputValue(model.cost, value => {
        materialChanged(def, 'cost', value);
        charge.textContent =
            money(roundCents(assumedRate(def).cost * (1 + assumedRate(def).markup / 100)));
      }, {min: .01});
      cost.setAttribute('aria-label', def.name + ' supplier cost');
      cell(row).append(cost);
      const markup = inputValue(model.markup, value => {
        materialChanged(def, 'markup', value);
        charge.textContent =
            money(roundCents(assumedRate(def).cost * (1 + assumedRate(def).markup / 100)));
      }, {max: 1000});
      markup.setAttribute('aria-label', def.name + ' markup percent');
      cell(row).append(markup);
    } else {
      cell(row, money(model.cost), 'num');
      cell(row, model.markup + '%', 'num');
    }
    cell(row).append(charge);
    cell(row).append(helpButton(
        def.name,
        def.id === 'crypton' ?
            'The approved reference price includes a fabric allowance. Hold selling prices or explicitly reprice that allowance using the new rate.' :
            'The quote engine replaces the standard fabric allowance with the appropriate calculated charge. Culp is shown only as an original workbook reference.'));
    body.append(row);
  }
  p.append(wrap);
  target.append(p);
  const mode = panel(
      'When the included Crypton rate changes',
      'The model can retain a new supplier cost while keeping approved selling prices, or calculate a draft retail allowance change.');
  const selected = draft.controls?.cryptonMode || 'hold';
  const choices = el('div', null, 'mode-buttons');
  for (const [key, label] of [
           ['hold', 'Hold selling price'], ['reprice', 'Recalculate included retail']]) {
    const control = button(label, () => {
      if (!state.admin) {
        $('#admin-dialog').showModal();
        return;
      }
      controlAssumptions().cryptonMode = key;
      applyCrypton();
      changed();
      render();
    }, selected === key ? 'primary' : 'outline');
    control.disabled = !state.admin;
    choices.append(control);
  }
  mode.append(
      choices,
      el('p',
         `Current draft selling allowance: ${
             money(
                 draft.matrix.cryptonRate ??
                 27.93)}/yd. Unknown included allowances require data review.`,
         'sub'));
  mode.append(field(
      'Custom paid material markup', 'Applied to an exact paid supplier cost',
      inputValue(
          draft.matrix.customPaidMarkup ?? 33,
          v => setOptional(draft.matrix, 'customPaidMarkup', v, 33), {max: 1000}),
      '%'));
  target.append(mode);
}
function policyControls(target) {
  const products = draft.matrix.products;
  const policy = () => draft.matrix.pricePolicy ||
      {catalogRate: 0, categoryRates: {}, skuDeltas: {}, productCategories: state.categories};
  function updatePolicy(edit) {
    const next = clone(policy());
    edit(next);
    const active = next.catalogRate || Object.values(next.categoryRates).some(Boolean) ||
        Object.values(next.skuDeltas).some(skus => Object.values(skus).some(Boolean));
    if (!active) {
      delete draft.matrix.pricePolicy;
      delete draft.sectional.materialRules.pricePolicy;
      delete draft.console.priceAdjustmentRate;
    } else {
      draft.matrix.pricePolicy = next;
      const rate = category => next.categoryRates[category] || next.catalogRate;
      draft.sectional.materialRules.pricePolicy = {
        sectionalRate: rate('Sectionals'),
        straightRate: rate('Sofas & Loveseats')
      };
      draft.console.priceAdjustmentRate = rate('Tables');
    }
    changed();
  }
  const p = panel(
      'Global and category adjustments',
      'Category rates replace the overall rate when nonzero. A specific factory SKU adjustment is added after the percentage.');
  p.append(field(
      'All products', 'Applied to configured prices after existing calculation rules',
      inputValue(
          policy().catalogRate * 100, n => updatePolicy(next => next.catalogRate = n / 100),
          {min: -99, max: 1000}),
      '%'));
  for (const category of Object
           .keys(
               state.categories ?
                   Object.fromEntries(Object.values(state.categories).map(v => [v, true])) :
                   {})
           .sort())
    p.append(field(
        category,
        `${
            Object.values(state.categories)
                .filter(x => x === category)
                .length} product listings · zero inherits the overall rate`,
        inputValue(
            (policy().categoryRates[category] || 0) * 100, n => updatePolicy(next => {
                                                             if (n)
                                                               next.categoryRates[category] =
                                                                   n / 100;
                                                             else
                                                               delete next.categoryRates[category];
                                                           }),
            {min: -99, max: 1000}),
        '%'));
  target.append(p);
  const sku = panel(
      'Exact SKU adjustments',
      'Choose a product, then a recorded factory SKU. Custom builds with no SKU continue using the configured category rate.');
  const chooser = el('select');
  for (const [id, item] of Object.entries(products).sort(
           (a, b) => a[1].title.localeCompare(b[1].title))) {
    const option = el('option', item.title);
    option.value = id;
    chooser.append(option);
  }
  const skuSelect = el('select');
  let selected;
  const amount = inputValue(
      0, n => updatePolicy(next => {
           const id = chooser.value;
           if (!selected) return;
           next.skuDeltas[id] ??= {};
           if (n)
             next.skuDeltas[id][selected] = n;
           else
             delete next.skuDeltas[id][selected];
           if (!Object.keys(next.skuDeltas[id]).length) delete next.skuDeltas[id];
         }),
      {min: -100000, max: 100000});
  amount.setAttribute('aria-label', 'Signed factory SKU adjustment');
  function refreshSku() {
    const product = products[chooser.value];
    skuSelect.replaceChildren();
    const skus = [...new Set([
      product.default, ...product.variants, ...(product.tableVariants || []),
      ...(product.tableSizes || [])
    ].flatMap(row => [row.sku, row.deepSku])
                                 .filter(Boolean))];
    for (const id of skus) {
      const option = el('option', id);
      option.value = id;
      skuSelect.append(option);
    }
    selected = skuSelect.value;
    amount.disabled = !state.admin || !selected;
    amount.value = policy().skuDeltas[chooser.value]?.[selected] || 0;
  }
  chooser.onchange = refreshSku;
  skuSelect.onchange = () => {
    selected = skuSelect.value;
    amount.value = policy().skuDeltas[chooser.value]?.[selected] || 0;
  };
  sku.append(
      field('Product', '', chooser), field('Factory SKU', '', skuSelect),
      field('Adjustment', 'Signed dollar amount', amount, '$'));
  refreshSku();
  const list = el('div', null, 'policy-existing');
  for (const [id, skus] of Object.entries(policy().skuDeltas))
    for (const [code, change] of Object.entries(skus))
      list.append(el('p', `${products[id].title} · ${code}: ${money(change)}`, 'sub'));
  sku.append(list);
  target.append(sku);
}
const costDefaults = {
  nonFabricMargin: 50,
  finishedMarginTarget: 50,
  frameShare: 60,
  laborShare: 30,
  materialsBenchmark: 40,
  burchFreight: 0,
  springPerInch: 5,
  springMargin: 20,
  chaiseMultiplier: 2,
  deepPerInch: 1.35,
  oakFramePremium: 20,
  walnutFramePremium: 30,
  oakTableFactor: 1,
  walnutTableFactor: 1
};
function costValue(key) {
  return draft.controls?.costModel?.[key] ?? costDefaults[key];
}
function costInput(key, max = 10000) {
  return inputValue(costValue(key), n => {
    const model = controlAssumptions();
    model.costModel ??= {};
    model.costModel[key] = n;
    changed();
    updateModelExample();
  }, {max});
}
function updateModelExample() {
  const view = $('#model-example');
  if (!view) return;
  const assumption = assumedRate(materialDefinitions[0]);
  const margin = costValue('nonFabricMargin') / 100;
  const fabricCost = 7 * assumption.cost;
  const other = 638;
  const allowance = 7 * roundCents(assumption.cost * (1 + assumption.markup / 100));
  const price = margin < 1 ? roundCents(other / (1 - margin) + allowance + 98.49) : null;
  const modeledMargin = price ? (price - other - fabricCost) / price * 100 : null;
  view.replaceChildren(
      el('strong', money(price)),
      el('p',
         `Illustrative workbook retail · ${
             modeledMargin == null ? '—' : modeledMargin.toFixed(1) + '%'} modeled gross margin`,
         'sub'));
}
function costControls(target) {
  const p = panel(
      'Workbook cost and margin model',
      'Scenario only. Existing factory cost assumptions are incomplete. These inputs do not replace operational retail prices.');
  for (const [k, name, help, unit, max] of [
           [
             'nonFabricMargin', 'Non-fabric pricing margin',
             'Draft price driver, applied to the non-fabric cost', '%', 99.9
           ],
           [
             'finishedMarginTarget', 'Finished-product margin target', 'Review threshold only', '%',
             99.9
           ],
           [
             'frameShare', 'Frame share of residual',
             'Calibrated estimate, not a factory-cost record', '%', 100
           ],
           ['laborShare', 'Labor share of residual', 'Calibrated estimate', '%', 100],
           [
             'materialsBenchmark', 'Materials share benchmark', 'Rule-of-thumb comparison only',
             '%', 100
           ],
           [
             'burchFreight', 'Burch freight per build', 'Original workbook model input', '$', 10000
           ]])
    p.append(field(name, help, costInput(k, max), unit));
  target.append(p);
  const example = panel(
      'Contour Lounge Chair · cost-model example',
      'Original workbook calibrated non-fabric cost $638 and baseline adjustment $98.49; 7 yards of Crypton.');
  const result = el('div', null, 'model-example');
  result.id = 'model-example';
  example.append(
      result,
      el('p',
         'Estimated build costs are deliberately kept separate from the price-release controls.',
         'callout'));
  target.append(example);
  updateModelExample();
}
function woodControls(target) {
  const p = panel(
      'Operational wood and leg pricing',
      'Shared per-leg surcharge. Product-specific integrated-frame prices remain in their configuration records.');
  p.append(field(
      'Standard premium per leg', 'Catalog and Sofa System shared rate',
      inputValue(draft.sectional.materialRules.sofaPremiumLeg, n => {
        draft.sectional.materialRules.sofaPremiumLeg = n;
        for (const product of Object.values(draft.matrix.products))
          product.pricingRules.premiumLegRate = n;
      }), '$/leg'));
  p.append(
      field(
          'Block white oak premium', 'Per configured Block leg',
          inputValue(
              draft.sectional.materialRules.blockOakLegPremium ?? 10,
              n => setOptional(draft.sectional.materialRules, 'blockOakLegPremium', n, 10)),
          '$/leg'),
      field(
          'Block walnut premium', 'Per configured Block leg',
          inputValue(
              draft.sectional.materialRules.blockWalnutLegPremium ?? 10,
              n => setOptional(draft.sectional.materialRules, 'blockWalnutLegPremium', n, 10)),
          '$/leg'));
  target.append(p);
  const model = panel(
      'Workbook wood model · scenario only',
      'Frame premiums and tabletop factors from the original workbook.');
  for (const [key, label, unit] of [
           ['oakFramePremium', 'White Oak frame premium', '%'],
           ['walnutFramePremium', 'Walnut frame premium', '%'],
           ['oakTableFactor', 'White Oak tabletop premium factor', '×'],
           ['walnutTableFactor', 'Walnut tabletop premium factor', '×']])
    model.append(field(label, 'Source model input', costInput(key), unit));
  target.append(model);
}
function insertControls(target) {
  const p = panel('Existing retail upgrades', 'Edit explicit operational price deltas by listing.');
  const {wrap, body} = table(['Product', 'Spring core $', 'Chaise extension $']);
  for (const product of Object.values(draft.matrix.products)) {
    if (!Object.hasOwn(product, 'springCoreRetailDelta') &&
        !Object.hasOwn(product, 'chaiseExtensionSurcharge'))
      continue;
    const row = el('tr');
    cell(row, product.title);
    for (const key of ['springCoreRetailDelta', 'chaiseExtensionSurcharge']) {
      const td = cell(row);
      if (Object.hasOwn(product, key))
        td.append(inputValue(product[key], v => product[key] = v));
      else
        td.textContent = '—';
    }
    body.append(row);
  }
  p.append(wrap);
  target.append(p);
  const sections = panel('Sofa System module settings', 'Operational modular pricing rules.');
  sections.append(field(
      'Sectional adjustment', 'Applied to configured sectional total',
      inputValue(
          draft.sectional.materialRules.adjustment * 100,
          n => draft.sectional.materialRules.adjustment = n / 100, {min: -99, max: 1000}),
      '%'));
  const toggle = el('input');
  toggle.type = 'checkbox';
  toggle.checked = draft.sectional.materialRules.sofaModulePricing;
  toggle.disabled = !state.admin;
  toggle.onchange = () => {
    draft.sectional.materialRules.sofaModulePricing = toggle.checked;
    changed();
  };
  sections.append(
      field('Sofa module pricing', 'Include configured deep-module price adjustments', toggle));
  sections.append(field(
      'Block spring core', 'Selling-price upgrade per 32 inches of seating width',
      inputValue(
          draft.sectional.materialRules.blockSpringCorePer32 ?? 100,
          n => setOptional(draft.sectional.materialRules, 'blockSpringCorePer32', n, 100)),
      '$/32 in'));
  target.append(sections);
  const model = panel(
      'Workbook insert and depth model · scenario only',
      'Original spreadsheet controls retained for cost-model review.');
  for (const [key, label, unit] of [
           ['springPerInch', 'Spring core per inch', '$'],
           ['springMargin', 'Spring core gross margin', '%'],
           ['chaiseMultiplier', 'Chaise spring-core multiplier', '×'],
           ['deepPerInch', 'Deep-seat retail per inch', '$']])
    model.append(field(label, 'Source model input', costInput(key), unit));
  target.append(model);
}
function roundingControls(target) {
  const p = panel(
      'Rounding and layout parity',
      'Shared operational rules, including separate sectional rounding.');
  p.append(field(
      'Rounding cap', 'Maximum percentage uplift', inputValue(draft.matrix.roundingCap * 100, n => {
        draft.matrix.roundingCap = n / 100;
        draft.sectional.rounding.cap = n / 100;
      }, {max: 100}), '%'));
  const digits = el('input');
  digits.value = draft.sectional.rounding.endings.join(', ');
  digits.readOnly = !state.admin;
  digits.onchange = () => {
    const values = digits.value.split(',').map(s => Number(s.trim()));
    if (values.length !== 2 || new Set(values).size !== 2 ||
        values.some(x => !Number.isInteger(x) || x < 0 || x > 9)) {
      say('Enter two distinct ending digits.', true);
      return;
    }
    draft.sectional.rounding.endings = values;
    for (const product of Object.values(draft.matrix.products))
      product.pricingRules.roundingEndings = [...values];
    changed();
  };
  p.append(field('Price endings', 'Two preferred final whole-dollar digits', digits));
  for (const [key, label] of [
           ['layoutParity', 'Cushion layout parity'],
           ['mirrorParity', 'Mirrored orientation price parity'],
           ['mirrorLeatherArea', 'Mirrored leather quantity parity']]) {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = Object.values(draft.matrix.products).every(p => p.pricingRules[key]);
    input.disabled = !state.admin;
    input.onchange = () => {
      for (const product of Object.values(draft.matrix.products))
        product.pricingRules[key] = input.checked;
      changed();
    };
    p.append(field(
        label, 'Shared operational rule; individual products can retain explicit overrides',
        input));
  }
  target.append(p);
}
function scheduleImpact() {
  clearTimeout(impactTimer);
  if (page !== 'controls') return;
  const request = ++impactRequest;
  impactTimer = setTimeout(async () => {
    const target = $('#control-impact');
    if (!target) return;
    try {
      const result = await api('review', {edit: state.edit, draft});
      if (request !== impactRequest || page !== 'controls') return;
      target.replaceChildren(
          el('h2', 'Impact preview'),
          el('p', same(draft, state.approved) ? 'Current approved pricing' : 'Draft only', 'sub'));
      const stats = el('div', null, 'impact-metrics');
      stats.append(
          stat(result.changes.length, 'Changed scenarios'),
          el('p',
             `${result.evaluated.toLocaleString()} checked · ${
                 result.unavailable} newly unavailable`,
             'sub'));
      target.append(stats);
      for (const row of result.changes.slice(0, 5)) {
        const item = el('div', null, 'impact-row');
        item.append(
            el('span', row.label + ' · ' + row.configuration, 'muted'),
            el('strong',
               row.delta == null ? 'Review' : (row.delta > 0 ? '+' : '') + money(row.delta)));
        target.append(item);
      }
      if (!result.changes.length)
        target.append(el('p', 'No operational selling prices change in this draft.', 'sub'));
      target.append(button('Inspect affected configurations', () => goto('review'), 'outline'));
    } catch (error) {
      if (request === impactRequest) target.append(el('p', error.message, 'sub'));
    }
  }, 250);
}

function productInspector(target, productId) {
  const product = draft.matrix.products[productId];
  if (!product) return;
  if (inspectorKey !== productId) {
    inspectorKey = productId;
    inspectorSelections = {};
  }
  const panelNode = panel(
      'Price inspector',
      'Choose a configuration. The approved and draft calculations use the actual price engine.');
  const toolbar = el('div', null, 'inspector-options');
  const variants =
      [product.default, ...(product.tableVariants || product.tableSizes || product.variants)];
  const variantSelect = el('select');
  variants.forEach((v, i) => {
    const option =
        el('option',
           i === 0 ? 'Default build' :
                     `${v.size || v.name || 'Variant'}${v.sku ? ' · ' + v.sku : ''}${
                         v.wood ? ' · ' + v.wood : ''}`);
    option.value = i;
    variantSelect.append(option);
  });
  variantSelect.value = inspectorSelections.variant || 0;
  const upholstery = el('select');
  for (const [key, label] of [
           ['standard', 'Standard Crypton'], ['burch', 'Burch'], ['moore', 'Moore & Giles'],
           ['carroll', 'Carroll Leather']]) {
    const option = el('option', label);
    option.value = key;
    upholstery.append(option);
  }
  upholstery.value = inspectorSelections.upholstery || 'standard';
  upholstery.disabled = !product.fabric;
  const depth = el('select');
  for (const value of ['standard', 'deep']) {
    const o = el('option', value);
    o.value = value;
    depth.append(o);
  }
  depth.value = inspectorSelections.depth || 'standard';
  depth.disabled =
      !product.variants.some(v => v.deepSku || v.deepPrice) && !product.chaiseExtensions;
  const insert = el('select');
  for (const value of ['foam', 'spring']) {
    const o = el('option', value);
    o.value = value;
    insert.append(o);
  }
  insert.value = inspectorSelections.insert || 'foam';
  insert.disabled = !product.inserts;
  const wood = el('select');
  for (const label of ['German Beech', 'White Oak', 'Walnut']) {
    const o = el('option', label);
    o.value = label;
    wood.append(o);
  }
  wood.value = inspectorSelections.wood || 'German Beech';
  wood.disabled = !product.legs;
  for (const [label, input] of [
           ['Build', variantSelect], ['Material', upholstery], ['Depth', depth],
           ['Seat insert', insert], ['Leg wood', wood]]) {
    const wrap = el('label', label);
    wrap.append(input);
    toolbar.append(wrap);
  }
  panelNode.append(toolbar);
  const detail = el('div', null, 'inspector-results');
  panelNode.append(detail);
  target.append(panelNode);
  async function calculate() {
    const id = ++inspectorRequest;
    const v = variants[Number(variantSelect.value)];
    inspectorSelections = {
      variant: Number(variantSelect.value),
      upholstery: upholstery.value,
      depth: depth.value,
      insert: insert.value,
      wood: wood.value
    };
    const selections = Object.fromEntries(['wood', 'layout', 'orientation', 'seatStyle']
                                              .filter(k => v[k] != null && v[k] !== 'N/A')
                                              .map(k => [k, v[k]]));
    if (product.tableVariants || product.tableSizes) {
      selections.top = v.size || v.name;
      if (v.leg) selections.tableLeg = v.leg;
    }
    if (v.verifiedChaiseExtension) selections.chaiseExtension = v.verifiedChaiseExtension;
    if (!depth.disabled) selections.depth = depth.value;
    if (!insert.disabled) selections.insert = insert.value;
    if (!wood.disabled) selections.legWood = wood.value;
    if (upholstery.value === 'burch')
      selections.burchSwatch = true;
    else if (upholstery.value === 'moore')
      selections.material = 'leather';
    else if (upholstery.value === 'carroll') {
      selections.material = 'leather';
      selections.carrollSwatch = true;
    }
    try {
      const result = await api('inspect', {edit: state.edit, draft, productId, selections});
      if (id !== inspectorRequest || !detail.isConnected) return;
      detail.replaceChildren();
      const stats = el('div', null, 'stats');
      stats.append(
          stat(money(result.approved.amount), 'Approved configuration'),
          stat(money(result.draft.amount), 'Draft configuration'),
          stat(
              result.draft.amount == null || result.approved.amount == null ?
                  'Review' :
                  money(result.draft.amount - result.approved.amount),
              'Difference'));
      detail.append(stats);
      if (result.draft.detail) detail.append(el('p', result.draft.detail, 'callout'));
      const variant = result.draft.variant;
      if (variant) {
        const deepBuild = result.draft.deep;
        const module = product.modulePricing?.codes?.length > 1 ? product.modulePricing : null;
        const yards = module ?
            module.fabricYards + (deepBuild ? module.deepFabricYardsDelta || 0 : 0) :
            deepBuild ? variant.deepFabricYards :
                        variant.fabricYards;
        const leather = module ?
            module.leatherArea + (deepBuild ? module.deepLeatherDelta || 0 : 0) :
            deepBuild ? variant.deepLeatherArea :
                        variant.leatherArea;
        detail.append(
            el('p',
               `Factory SKU ${
                   deepBuild ? variant.deepSku || 'Pending' : variant.sku || 'Pending'} · Fabric ${
                   yards ?? 'Not listed'} yd · Leather ${leather ?? 'Not listed'} sq ft`,
               'sub'));
      }
      const {wrap, body} = table(['Calculation step', 'Approved', 'Draft']);
      const steps = new Map();
      for (const step of result.approved.trace) {
        const list = steps.get(step.label) || {};
        list.approved = (list.approved ?? 0) + step.amount;
        steps.set(step.label, list);
      }
      for (const step of result.draft.trace) {
        const list = steps.get(step.label) || {};
        list.draft = (list.draft ?? 0) + step.amount;
        steps.set(step.label, list);
      }
      for (const [label, values] of steps) {
        const row = el('tr');
        cell(row, label);
        cell(row, money(values.approved), 'num');
        cell(row, money(values.draft), 'num');
        body.append(row);
      }
      detail.append(wrap);
    } catch (error) {
      if (id === inspectorRequest) detail.replaceChildren(el('p', error.message, 'callout'));
    }
  }
  for (const input of [variantSelect, upholstery, depth, insert, wood]) input.onchange = calculate;
  calculate();
}
function dataReview() {
  const p = panel(
      'Data review',
      'Measurements and source assumptions that need reconciliation before deeper cost-model changes.');
  const all = Object.entries(draft.sectional).filter(([, v]) => Number.isFinite(v?.price));
  const estimated = all.filter(([, v]) => !(v.leatherArea > 0));
  const missing = Object.entries(draft.matrix.products).filter(([, p]) => !p.default.sku);
  const metrics = el('div', null, 'stats');
  metrics.append(
      stat(estimated.length, 'Estimated Sofa System leather areas'),
      stat(missing.length, 'Listings with no default factory SKU'),
      stat('103 / 104', 'Workbook insert rates zero or blank'));
  p.append(metrics);
  p.append(button('Review sectional measurements', () => goto('sectionals')));
  p.append(button('Open Insert Rates worksheet', () => {
    goto('full');
    sheetNumber = 2;
    matrixView = 'workbook';
    gridFilter = '';
    render();
  }));
  const {wrap, body} = table(['Module', 'Fabric yards', 'Estimated leather sq ft', 'Status']);
  const anchor = draft.sectional['80410'];
  for (const [id, item] of estimated) {
    const row = el('tr');
    cell(row, item.name + ' · ' + id);
    cell(row, String(item.fabricYards ?? '—'));
    cell(
        row,
        Number.isFinite(item.fabricYards) && anchor.fabricYards > 0 ?
            String(roundCents(item.fabricYards * anchor.leatherArea / anchor.fabricYards)) :
            '—');
    cell(row, 'Estimated');
    body.append(row);
  }
  p.append(wrap);
  content.append(p);
}

/* Continuous workbook and operational grids. Only cells in the viewport are mounted. */
let matrixView = 'workbook', sheetNumber = 0, gridRequest = 0, collapseVariants = false,
    gridFilter = '';
const gridPresets =
    ['All columns', 'Price & margin', 'Materials', 'Dimensions', 'Inserts', 'SKU review'];
const groupMatch = {
  'Price & margin': /price|margin|retail|cost|round|markup|charge|benchmark/i,
  'Materials': /fabric|leather|upholstery|yard|wood|material/i,
  'Dimensions': /dimension|height|width|depth|seat bay|size|orientation|shape/i,
  'Inserts': /insert|cushion|spring|foam|seat qty|back qty/i,
  'SKU review': /sku|status|review|source|basis|exception|confirmed/i,
};
function workbookColumnName(number) {
  let label = '';
  for (let n = number; n > 0; n = Math.floor((n - 1) / 26))
    label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return label;
}
function gridText(value) {
  return value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
}
function storedView(key) {
  try {
    return JSON.parse(localStorage.getItem('matrix-grid-view-' + key)) || {};
  } catch {
    return {};
  }
}
function storeView(key, value) {
  try {
    localStorage.setItem('matrix-grid-view-' + key, JSON.stringify(value));
  } catch {
  }
}
function downloadCsv(rows, columns) {
  const escape = value => '"' + gridText(value).replaceAll('"', '""') + '"';
  const lines = [
    columns.map(c => escape(c.label)).join(','),
    ...rows.map(row => columns.map(c => escape(row.get(c.key)?.value)).join(','))
  ];
  const url = URL.createObjectURL(new Blob([lines.join('\r\n')], {type: 'text/csv;charset=utf-8'}));
  const a = el('a');
  a.href = url;
  a.download = 'matrix-grid.csv';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function virtualGrid(
    target, {key, rows, columns, title, editable = false, filter, editCell, editBatch}) {
  let prefs = storedView(key);
  let preset = prefs.preset || 'All columns';
  let hidden = Array.isArray(prefs.hidden) ? new Set(prefs.hidden) : new Set();
  let shownRows = rows, shownColumns = [], selected = null, frame = 0;
  const controls = el('div', null, 'grid-toolbar');
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Search product, SKU or cell';
  search.value = gridFilter;
  const choices = el('select');
  choices.setAttribute('aria-label', 'Column view');
  for (const name of gridPresets) {
    const option = el('option', name);
    option.value = name;
    choices.append(option);
  }
  choices.value = preset;
  const count = el('span', '', 'grid-count');
  const extra = el('details', null, 'columns-popup');
  extra.append(el('summary', 'Show columns'));
  const chooser = el('div', null, 'columns-list');
  extra.append(chooser);
  controls.append(search, choices, extra, count, button('Reset view', () => {
                    preset = 'All columns';
                    hidden.clear();
                    choices.value = preset;
                    gridFilter = '';
                    search.value = '';
                    selected = null;
                    applyView();
                  }), button('Export CSV', () => downloadCsv(shownRows, shownColumns)));
  const formula = el('div', null, 'grid-formula');
  const coordinate = el('strong', 'Cell');
  const source = el('span', 'Select a cell to inspect its value or formula.');
  const editor = el('input');
  editor.hidden = true;
  editor.setAttribute('aria-label', 'Edit selected operational field');
  const apply = button('Apply to draft', () => applySelected(), 'primary');
  apply.hidden = true;
  formula.append(coordinate, source, editor, apply);
  const viewport = el('div', null, 'virtual-grid');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'grid');
  viewport.setAttribute('aria-label', title);
  const canvas = el('div', null, 'grid-canvas');
  viewport.append(canvas);
  target.append(controls, formula, viewport);
  const ROW = 29, HEADER = 38;
  let offsets = [], totalWidth = 0, pinnedWidth = 0;
  function applyView() {
    const match = groupMatch[preset];
    shownColumns =
        columns.filter(c => c.pinned || (!hidden.has(c.key) && (!match || match.test(c.label))));
    shownRows = filter ? rows.filter(row => filter(row, gridFilter)) : rows;
    offsets = [];
    totalWidth = 0;
    pinnedWidth = 0;
    for (const c of shownColumns) {
      offsets.push(totalWidth);
      totalWidth += c.width || 125;
      if (c.pinned) pinnedWidth = totalWidth;
    }
    canvas.style.width = Math.max(totalWidth, viewport.clientWidth) + 'px';
    canvas.style.height = (HEADER + shownRows.length * ROW) + 'px';
    viewport.setAttribute('aria-rowcount', shownRows.length + 1);
    viewport.setAttribute('aria-colcount', shownColumns.length);
    count.textContent = `${shownRows.length.toLocaleString()} of ${
        rows.length.toLocaleString()} rows · ${shownColumns.length} of ${columns.length} fields`;
    storeView(key, {preset, hidden: [...hidden]});
    viewport.scrollTop = 0;
    viewport.scrollLeft = 0;
    draw();
  }
  function buildColumnChooser() {
    chooser.replaceChildren();
    const clear = button('Show all columns', () => {
      hidden.clear();
      preset = 'All columns';
      choices.value = preset;
      buildColumnChooser();
      applyView();
    });
    chooser.append(clear);
    for (const c of columns) {
      const label = el('label');
      const input = el('input');
      input.type = 'checkbox';
      input.checked = !hidden.has(c.key);
      input.disabled = !!c.pinned;
      input.onchange = () => {
        if (input.checked)
          hidden.delete(c.key);
        else
          hidden.add(c.key);
        preset = 'All columns';
        choices.value = preset;
        applyView();
      };
      label.append(input, el('span', c.label));
      chooser.append(label);
    }
  }
  function select(row, column) {
    selected = {row, column};
    const entry = row.get(column.key);
    coordinate.textContent = row.label + ' · ' + column.label;
    source.textContent =
        entry?.formula ? '=' + entry.formula : gridText(entry?.value) || 'Blank cell';
    const canEdit = editable && state.admin && entry?.editable === true;
    editor.hidden = !canEdit;
    apply.hidden = !canEdit;
    if (canEdit) editor.value = gridText(entry.value);
    draw();
    viewport.focus({preventScroll: true});
  }
  function applySelected() {
    if (!selected || !editable || !state.admin) return;
    try {
      editCell(selected.row, selected.column, editor.value);
      changed();
      source.textContent = 'Updated in draft.';
      draw();
    } catch (error) {
      say(error.message, true);
    }
  }
  editor.onkeydown = event => {
    if (event.key === 'Enter') applySelected();
  };
  function draw() {
    frame = 0;
    if (!viewport.isConnected) return;
    canvas.replaceChildren();
    const scrollX = viewport.scrollLeft, scrollY = viewport.scrollTop;
    const visibleLeft = scrollX + pinnedWidth, visibleRight = scrollX + viewport.clientWidth + 150;
    const first = Math.max(0, Math.floor((scrollY - HEADER) / ROW) - 2);
    const last = Math.min(shownRows.length, first + Math.ceil(viewport.clientHeight / ROW) + 7);
    const visible = [];
    for (let i = 0; i < shownColumns.length; i++) {
      const c = shownColumns[i], off = offsets[i];
      if (c.pinned || off + (c.width || 125) >= visibleLeft - 150 && off < visibleRight)
        visible.push(i);
    }
    const make = (row, colIndex, head = false) => {
      const col = shownColumns[colIndex], entry = head ? null : row.get(col.key);
      const node =
          el(head ? 'div' : 'button', head ? col.label : gridText(entry?.value) || '—',
             `virtual-cell${head ? ' virtual-head' : ''}${col.pinned ? ' virtual-pinned' : ''}${
                 entry?.formula ? ' virtual-formula' : ''}${
                 selected?.row === row && selected.column.key === col.key ? ' virtual-selected' :
                                                                            ''}`);
      node.style.left = (offsets[colIndex] + (col.pinned ? scrollX : 0)) + 'px';
      node.style.width = (col.width || 125) + 'px';
      node.setAttribute('role', head ? 'columnheader' : 'gridcell');
      node.title = head ? col.label : gridText(entry?.value);
      if (!head) {
        node.onclick = () => select(row, col);
        node.ondblclick = () => {
          select(row, col);
          if (!editor.hidden) editor.focus();
        };
      }
      return node;
    };
    for (let r = first; r < last; r++) {
      const row = shownRows[r];
      const wrapper = el('div', null, 'virtual-row');
      wrapper.style.top = (HEADER + r * ROW) + 'px';
      wrapper.style.width = totalWidth + 'px';
      wrapper.setAttribute('role', 'row');
      for (const i of visible) wrapper.append(make(row, i));
      canvas.append(wrapper);
    }
    const header = el('div', null, 'virtual-header');
    header.style.top = scrollY + 'px';
    header.style.width = totalWidth + 'px';
    header.setAttribute('role', 'row');
    for (const i of visible) header.append(make(null, i, true));
    canvas.append(header);
  }
  viewport.onscroll = () => {
    if (!frame) frame = requestAnimationFrame(draw);
  };
  choices.onchange = () => {
    preset = choices.value;
    hidden.clear();
    buildColumnChooser();
    applyView();
  };
  let searchTimer;
  search.oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      gridFilter = search.value;
      selected = null;
      applyView();
    }, 180);
  };
  viewport.onpaste = event => {
    if (!editable || !state.admin || !selected || !editBatch) return;
    const rowIndex = shownRows.indexOf(selected.row),
          colIndex = shownColumns.findIndex(c => c.key === selected.column.key);
    if (rowIndex < 0 || colIndex < 0) return;
    const values = event.clipboardData?.getData('text/plain');
    if (!values) return;
    event.preventDefault();
    try {
      const edits = values.replace(/\r/g, '').replace(/\n$/, '').split('\n').flatMap(
          (line, r) => line.split('\t').map(
              (value, c) =>
                  ({row: shownRows[rowIndex + r], column: shownColumns[colIndex + c], value})));
      if (edits.some(e => !e.row || !e.column || !e.row.get(e.column.key)?.editable))
        throw Error('Paste only into editable fields within the visible grid.');
      if (edits.length > 500) throw Error('Paste up to 500 values at a time.');
      editBatch(edits);
      changed();
      draw();
      say(`${edits.length} cells updated in the draft.`);
    } catch (error) {
      say(error.message, true);
    }
  };
  buildColumnChooser();
  applyView();
}
async function continuousWorkbook(target) {
  const request = ++gridRequest;
  const p = panel(
      'Original workbook',
      'Read-only original Excel cells and formulas, with continuous scrolling.');
  const toolbar = el('div', null, 'searchbar');
  const select = el('select');
  select.setAttribute('aria-label', 'Workbook sheet');
  const download = el('a', 'Download Excel workbook', 'outline');
  download.href = '/api/workbook-download';
  const status = el('span', 'Loading sheet…', 'sub');
  toolbar.append(select, download, status);
  p.append(toolbar);
  target.append(p);
  try {
    const sheet = await api(`workbook?sheet=${sheetNumber}&whole=1`);
    if (request !== gridRequest || page !== 'full' || matrixView !== 'workbook') return;
    sheet.sheets.forEach((name, index) => {
      const option = el('option', name);
      option.value = index;
      select.append(option);
    });
    select.value = sheetNumber;
    select.onchange = () => {
      sheetNumber = Number(select.value);
      gridFilter = '';
      render();
    };
    status.textContent = `${sheet.rows.toLocaleString()} rows · ${sheet.columns} columns`;
    const headerRow = 4;
    const columns = [{key: 'row', label: 'Row', width: 50, pinned: true}];
    for (let i = 1; i <= sheet.columns; i++) {
      const letter = workbookColumnName(i);
      const label = sheet.cells[letter + headerRow]?.value || letter;
      columns.push({
        key: letter,
        label: `${letter} · ${label}`,
        width: i === 1 ? 230 :
            i === 2    ? 130 :
                         Math.max(112, Math.min(192, String(label).length * 7)),
        pinned: i <= 2
      });
    }
    const rows = Array.from({length: sheet.rows}, (_, i) => {
      const n = i + 1;
      return {
        label: String(n),
        get: key => key === 'row' ? {value: n} :
                                    sheet.cells[key + n] ||
                {
                  value: null
                }
      };
    });
    virtualGrid(p, {
      key: 'workbook-' + sheetNumber,
      rows,
      columns,
      title: sheet.name,
      filter: (row, q) => !q ||
          columns.some(
              col => gridText(row.get(col.key)?.value).toLowerCase().includes(q.toLowerCase()))
    });
  } catch (error) {
    if (request === gridRequest) {
      status.textContent = error.message;
      say('Workbook could not load.', true);
    }
  }
}
const opCore = [
  ['Product', 'Product', 235], ['Record', 'Build', 140], ['SKU', 'Factory SKU', 120],
  ['Price', 'Configured base', 120], ['Catalog base price', 'Catalog base', 120],
  ['Fabric yards', 'Fabric yd', 95], ['Leather sq ft', 'Leather sq ft', 105],
  ['Included fabric', 'Included fabric', 115], ['Width', 'Width in', 90], ['Depth', 'Depth in', 90],
  ['Height', 'Height in', 90], ['Deep SKU', 'Deep SKU', 100],
  ['Deep price delta', 'Deep retail delta', 120], ['Deep fabric yards', 'Deep fabric yd', 120],
  ['Deep leather sq ft', 'Deep leather sq ft', 125], ['Wood', 'Wood species', 140],
  ['Orientation', 'Orientation', 130], ['Layout', 'Layout', 120]
];
const buildFields = {
  'SKU': 'sku',
  'Price': 'price',
  'Fabric yards': 'fabricYards',
  'Leather sq ft': 'leatherArea',
  'Included fabric': 'fabricCharge',
  'Width': 'dimensions.width',
  'Depth': 'dimensions.depth',
  'Height': 'dimensions.height',
  'Deep SKU': 'deepSku',
  'Deep price delta': 'deepPrice',
  'Deep fabric yards': 'deepFabricYards',
  'Deep leather sq ft': 'deepLeatherArea'
};
function opRecord(record, product) {
  return record.kind === 'Default' ? product.default : product[record.source][record.index];
}
function readPath(obj, path) {
  return path.split('.').reduce((v, k) => v?.[k], obj);
}
function setPath(obj, path, value) {
  const keys = path.split('.');
  const leaf = keys.pop();
  const target = keys.reduce((v, k) => v?.[k], obj);
  if (!target || !Object.hasOwn(target, leaf))
    throw Error('This field is absent from the configuration.');
  target[leaf] = value;
}
function editableOpValue(data, record, key) {
  const product = data.matrix.products[record.id], build = opRecord(record, product);
  if (key === 'Product') return {value: product.title};
  if (key === 'Record') return {value: record.label};
  if (key === 'Catalog base price') return {value: product.price, editable: true};
  if (buildFields[key]) {
    const value = readPath(build, buildFields[key]);
    return {value, editable: value !== undefined};
  }
  if (key === 'Wood') return {value: build.wood};
  if (key === 'Orientation') return {value: build.orientation};
  if (key === 'Layout') return {value: build.layout};
  if (key.startsWith('Build.')) return {value: readPath(build, key.slice(6))};
  if (key.startsWith('Product.')) return {value: readPath(product, key.slice(8))};
  return {value: null};
}
function opEdit(data, record, key, raw) {
  const product = data.matrix.products[record.id], build = opRecord(record, product);
  const path = buildFields[key];
  if (key !== 'Catalog base price' && !path) throw Error('This field is read-only.');
  const old = key === 'Catalog base price' ? product.price : readPath(build, path);
  if (old === undefined) throw Error('This field is absent.');
  const sku = key === 'SKU' || key === 'Deep SKU';
  if (sku && old !== null && !raw.trim())
    throw Error('Enter a factory SKU or leave the existing value intact.');
  const value = sku ? (raw.trim() || null) : raw.trim() === '' ? null : Number(raw);
  if (!sku &&
      (value === null && old !== null || value !== null && (!Number.isFinite(value) || value < 0)))
    throw Error('Enter a non-negative numeric value.');
  if (key === 'Catalog base price') {
    if (!(value > 0)) throw Error('Enter a positive base price.');
    const oldPrice = product.price;
    product.price = value;
    if (product.displayPrice === oldPrice) product.displayPrice = value;
    if (product.default.price === oldPrice) {
      const prior = clone(product.default);
      product.default.price = value;
      for (const array of [product.variants, product.tableVariants, product.tableSizes].filter(
               Boolean))
        for (const v of array)
          if (same(v, prior)) v.price = value;
    }
    return;
  }
  const prior = clone(build);
  const isDefault = same(product.default, prior);
  setPath(build, path, value);
  for (const v
           of [product.default, ...(product.variants || []), ...(product.tableVariants || []),
               ...(product.tableSizes || [])])
    if (v !== build && same(v, prior)) setPath(v, path, value);
  if (isDefault && key === 'Price' && product.price === old) {
    product.price = value;
    if (product.displayPrice === old) product.displayPrice = value;
  }
  if (isDefault && key === 'Included fabric' && product.fabricCharge === old)
    product.fabricCharge = value;
}
function continuousOperational(target) {
  const p = panel(
      'Operational configurations',
      'Current approved and draft catalog data. Edit allowed fields in the draft, or paste multiple visible editable cells.');
  const rows = [], allKeys = new Set(opCore.map(x => x[0]));
  for (const [id, product] of Object.entries(draft.matrix.products)) {
    const source = product.tableVariants ? 'tableVariants' :
        product.tableSizes               ? 'tableSizes' :
                                           'variants';
    const configs = [
      {kind: 'Default', source: 'default', index: 0, label: 'Default'},
      ...product[source].map(
          (_, i) => ({kind: 'Variant', source, index: i, label: 'Variant ' + (i + 1)}))
    ];
    for (const record of configs) {
      if (collapseVariants && record.kind !== 'Default') continue;
      record.id = id;
      record.label = `${record.label}`;
      const build = opRecord(record, product);
      const calc = {};
      flat(build, 'Build', calc);
      const {default: df, variants, tableVariants, tableSizes, ...other} = product;
      flat(other, 'Product', calc);
      Object.keys(calc).forEach(k => allKeys.add(k));
      rows.push({...record, get: key => editableOpValue(draft, record, key)});
    }
  }
  const columns = opCore.map(
      ([key, label, width], index) =>
          ({key, label, width, pinned: index === 0 || index === 1 || index === 2}));
  for (const key of allKeys)
    if (!columns.some(c => c.key === key))
      columns.push({key, label: key, width: Math.max(130, Math.min(235, key.length * 7))});
  const toggle =
      button(collapseVariants ? 'Expand configuration rows' : 'Collapse variants', () => {
        collapseVariants = !collapseVariants;
        render();
      });
  p.append(toggle);
  target.append(p);
  virtualGrid(p, {
    key: 'operational',
    rows,
    columns,
    title: 'Operational product configurations',
    editable: true,
    filter: (row, q) => !q ||
        [
          row.get('Product')?.value, row.get('SKU')?.value, row.get('Record')?.value,
          row.get('Deep SKU')?.value
        ].some(v => gridText(v).toLowerCase().includes(q.toLowerCase())),
    editCell: (row, col, value) => opEdit(draft, row, col.key, value),
    editBatch: edits => {
      const next = clone(draft);
      for (const e of edits) opEdit(next, e.row, e.column.key, e.value);
      draft = next;
    }
  });
}
function continuousMatrix() {
  const tabs = el('div', null, 'matrix-tabs');
  for (const [key, label] of [
           ['workbook', 'Original workbook'], ['operational', 'Operational grid']])
    tabs.append(button(label, () => {
      matrixView = key;
      gridFilter = '';
      render();
    }, matrixView === key ? 'primary' : 'outline'));
  content.append(tabs);
  if (matrixView === 'workbook')
    continuousWorkbook(content);
  else
    continuousOperational(content);
}
