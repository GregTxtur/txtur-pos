(function (root) {
  function adjustAmount(amount, policy, sku) {
    if (!Number.isFinite(amount) || !policy) return amount;
    const delta = sku && Object.hasOwn(policy.skuDeltas, sku) ? policy.skuDeltas[sku] : 0;
    const cents = Math.round((amount * (1 + policy.rate) + delta) * 100);
    return cents > 0 ? cents / 100 : null;
  }

  const upholsteryGrades = {
    crypton:['Crypton Home','yard','cryptonRate'], burch:['Burch','yard','burchRate'],
    carroll:['Carroll Leather','sq ft','carrollRate'], moore:['Moore & Giles','sq ft','leatherRate'],
  };
  function customUpholsteryRate(spec, pricing) {
    const grade = Object.hasOwn(upholsteryGrades,spec.grade) && upholsteryGrades[spec.grade];
    if (grade) return {unit:grade[1],rate:spec.grade==='crypton' ? (pricing.cryptonRate ?? 27.93) : pricing[grade[2]],label:grade[0]};
    if (spec.grade === 'paid' && ['yard','sq ft'].includes(spec.unit) &&
        Number.isFinite(spec.cost) && spec.cost >= 0) {
      return {unit:spec.unit,rate:Math.round(spec.cost * (100 + (pricing.customPaidMarkup ?? 33)))/100,label:'Custom paid cost'};
    }
    return {};
  }

  function cutShape(build) {
    const name = build.size || build.name;
    if (/round/i.test(name)) return 'round';
    if (/[×x]|square/i.test(name) && !/oval/i.test(name)) return 'rectangle';
  }

  function tabletopCutOptions(product, pricing, leg) {
    const table = product.tableVariants || product.tableSizes || [];
    const candidates = table.filter(build => cutShape(build) === 'rectangle' &&
      Number.isFinite(build.dimensions?.width) && Number.isFinite(build.dimensions?.depth));
    const family = product.tabletopMaterial && product.title.match(/(Dining Table|Coffee Table|Desk)$/)?.[1];
    if (!candidates.length || /(?:Side|End) Table$/.test(product.title || '')) return [];
    const selectedLeg = leg ?? product.default?.leg;
    const matching = product.tableVariants ? candidates.filter(build => build.leg === selectedLeg) : candidates;
    const blanks = !matching.length && candidates.every(build => !build.leg)
      ? candidates.map(build => ({...build,leg:selectedLeg,sku:selectedLeg === 'steel' ? null : build.sku}))
      : [...matching];
    if (family === 'Dining Table') {
      for (const build of candidates) {
        if (build.dimensions.width >= 84 && build.dimensions.depth === 42 &&
            !blanks.some(item => item.size === build.size)) {
          blanks.push({...build,leg:selectedLeg,sku:null});
        }
      }
    }
    const options = blanks.map(build => ({build,...build.dimensions,premium:0}));
    const coffee = Object.values(pricing.products).find(item =>
      item.tabletopMaterial === product.tabletopMaterial && item.title.endsWith('Coffee Table'));
    const coffeeTops = coffee?.tableVariants || [];
    if (family === 'Desk') {
      for (const option of options.slice()) {
        const anchor = Math.max(60, option.width);
        const shallow = coffeeTops.find(build => cutShape(build) === 'rectangle' &&
          build.dimensions.width === anchor && build.dimensions.depth === 26);
        const deep = coffeeTops.find(build => cutShape(build) === 'rectangle' &&
          build.dimensions.width === anchor && build.dimensions.depth === 42);
        if (shallow && deep) options.push({...option,depth:42,premium:deep.price-shallow.price});
      }
    }
    return options;
  }

  function formatTabletopCut({width,depth}) {
    return `${width}″ long × ${depth}″ wide`;
  }

  function policyFor(pricing, productId, sku, category) {
    const policy = pricing.pricePolicy;
    if (!policy) return null;
    const scoped = category || policy.productCategories?.[productId];
    const rate = policy.categoryRates?.[scoped] || policy.catalogRate || 0;
    const delta = sku ? policy.skuDeltas?.[productId]?.[sku] || 0 : 0;
    return {rate, delta};
  }

  function applyPolicy(amount, policy) {
    if (!Number.isFinite(amount) || !policy || (!policy.rate && !policy.delta)) return amount;
    const result = Math.round((amount * (1 + policy.rate) + policy.delta) * 100) / 100;
    return result > 0 ? result : null;
  }

  function includedCharge(stored, pricing) {
    return Number.isFinite(stored) && Number.isFinite(pricing.standardFabricScale)
      ? Math.round(stored * pricing.standardFabricScale * 100) / 100 : stored;
  }

  function record(trace, label, before, after) {
    if (trace && Number.isFinite(after)) trace.push({label, amount: before == null ? after : Math.round((after-before)*100)/100, total:Math.round(after*100)/100});
  }

  function quote(product, pricing, selections, trace) {
    const result = quoteBase(product, pricing, selections, trace);
    if (!pricing.pricePolicy) return result;
    const productId = Object.keys(pricing.products).find(key => pricing.products[key] === product);
    const sku = result.deep ? result.variant?.deepSku : result.variant?.sku;
    const policy = policyFor(pricing, productId, sku);
    const amount = applyPolicy(result.amount, policy);
    if (amount !== result.amount) record(trace, 'Catalog/category and SKU adjustment', result.amount, amount);
    return {...result, amount};
  }

  function quoteBase(product, pricing, selections, trace) {
    if (selections.customCut != null) {
      const {shape = 'rectangle', width, depth} = selections.customCut;
      const blank = tabletopCutOptions(product, pricing, selections.tableLeg)
        .filter(option => option.width >= width && option.depth >= depth)
        .sort((a,b) => a.width * a.depth - b.width * b.depth || a.width - b.width)[0];
      if (![width,depth].every(value => Number.isFinite(value) && value >= .5 && Number.isInteger(value * 2)) ||
          shape !== 'rectangle' || !blank) {
        return {amount:null, detail:'Choose half-inch dimensions within the available cut range.'};
      }
      const {build} = blank;
      const top = build.size || build.name;
      const original = product.tableVariants?.includes(build);
      const pricedProduct = product.tableVariants && !original
        ? {...product,tableVariants:[...product.tableVariants,build]} : product;
      const result = quoteBase(pricedProduct, pricing, {...selections, customCut:undefined, top}, trace);
      record(trace, 'Custom cut stock allowance', result.amount, Number.isFinite(result.amount) ? result.amount + blank.premium : result.amount);
      const bracket = blank.premium || blank.width !== build.dimensions.width || blank.depth !== build.dimensions.depth
        ? formatTabletopCut({width:blank.width,depth:blank.depth}) : top;
      return {...result,amount:Number.isFinite(result.amount) ? result.amount + blank.premium : result.amount,
        customCut:{width,depth,top,bracket}};
    }
    if (product.tableVariants) {
      const defaults = product.default;
      const size = selections.top ?? defaults.size;
      const leg = selections.tableLeg ?? defaults.leg;
      const matching = product.tableVariants.find(build => build.size === size && build.leg === leg);
      const unassigned = !matching && ['wood','steel'].includes(leg) &&
        product.tableVariants.find(build => build.size === size && !build.leg);
      const variant = matching || (unassigned ? {...unassigned,leg,sku:leg === 'steel' ? null : unassigned.sku} : undefined);
      const amount=adjustAmount(variant?.price, product.priceAdjustment, variant?.sku);
      record(trace, 'Table size and leg configuration', null, amount);
      return {amount, variant, detail:variant
        ? ''
        : 'This leg style is unavailable for the selected tabletop.'};
    }
    const {roundingCap} = pricing;
    const leatherRate = selections.carrollSwatch ? pricing.carrollRate : pricing.leatherRate;
    const start = product.default;
    const fields = Object.fromEntries(Object.entries(selections).map(([key, value]) => [key, {value}]));
    const filters = [...(product.legs ? ['layout', 'orientation'] : ['wood', 'layout', 'orientation']), 'seatStyle'].filter(key => fields[key]);
    const matches = product.variants.filter(item => filters.every(key => item[key] === fields[key].value));
    let variant = filters.length ? (matches.find(item => item.wood === start.wood) || matches[0]) : start;
    if (product.sharedPriceFrom) {
      const anchor = pricing.products[product.sharedPriceFrom];
      const {layout, orientation} = variant ?? {};
      const shared = quoteBase(anchor, pricing, {
        ...selections, ...(layout ? {layout} : {}), ...(orientation ? {orientation} : {}),
      }, trace);
      if (!variant || (shared.deep && !variant.deepSku) || shared.factoryPending) {
        return {...shared, variant: variant ? {...variant, sku:null, deepSku:null} : null,
          factoryPending:true, detail:'Price shown. Ordering awaits factory SKU confirmation.'};
      }
      if (product.chaiseExtensions && shared.variant) {
        variant = {...variant,
          dimensions:{...variant.dimensions, depth:shared.variant.dimensions.depth},
          deepDimensions:{...variant.deepDimensions, depth:shared.variant.deepDimensions.depth},
        };
      }
      return {...shared, variant};
    }
    const custom = selections.customUpholstery;
    // The pricing workbook confirms the upholstered Brave Side Chair at the same base price.
    if (custom && start.sku === '80174W') {
      const upholstered = product.variants.find(build => build.sku === '80174U');
      if (upholstered) variant = {...upholstered,price:product.price};
    }
    const alternate = variant && variant.sku !== start.sku;
    const rules = product.pricingRules;
    const mirror = Boolean(rules.mirrorParity && variant?.orientation && start.orientation &&
      variant.orientation !== start.orientation &&
      [['Right Chaise','Left Chaise'],['Long Left','Long Right']].some(pair =>
        pair.includes(variant.orientation) && pair.includes(start.orientation)));
    const samePriceWood = rules.woodParity && /beech/i.test(start.wood) &&
      /^(oak|white oak|walnut)$/i.test(variant?.wood || '') &&
      variant.layout === start.layout && variant.orientation === start.orientation;
    const samePriceBuild = samePriceWood || (alternate && variant.wood === start.wood &&
      (mirror || (rules.layoutParity && variant.layout && start.layout && variant.layout !== start.layout &&
        variant.orientation === start.orientation)));
    const explicitPrice = alternate && Number.isFinite(variant.price);
    const modeledPrice = alternate && Number.isFinite(variant.woodModelPrice);
    const deep = fields.depth?.value === 'deep';
    const belted = variant?.seatStyle === 'belted';
    const leather = !belted && fields.material?.value === 'leather';
    const modulePrice = product.modulePricing;
    const sectionalModules = modulePrice?.codes.length > 1 ? modulePrice : null;
    let amount = modeledPrice ? variant.woodModelPrice : explicitPrice ? variant.price : product.price;
    record(trace, modeledPrice ? 'Modeled wood variant price' : explicitPrice ? 'Variant base price' : 'Standard base price', null, amount);
    let detail = product.priceNote || '';
    let factoryPending = false;
    if (fields.insert?.value === 'spring' && product.springCoreRetailDelta != null
        && Number.isFinite(amount)) {
      const before=amount;
      amount += product.springCoreRetailDelta;
      record(trace, 'Spring core upgrade', before, amount);
    }

    const chaisePricing = product.chaiseExtensions && Number.isFinite(product.chaiseDeepPrice) &&
      Number.isFinite(product.chaiseExtensionSurcharge) && Number.isFinite(product.chaisePriceAnchor);
    if (product.tableSizes) {
      const before=amount; amount = product.tableSizes.find(item => item.name === fields.top?.value)?.price;
      record(trace, 'Table size price', before, amount);
    }
    if (!variant || (alternate && !samePriceBuild && !explicitPrice && !modeledPrice) ||
        (deep && !chaisePricing && (!variant.deepSku || !Number.isFinite(variant.deepPrice)))) {
      amount = null;
      detail = 'Pricing for this configuration is under review.';
    } else if (deep && amount != null) {const before=amount; amount += chaisePricing ? product.chaiseDeepPrice : variant.deepPrice; record(trace,'Deep configuration',before,amount);}
    if (modulePrice && amount != null) {
      const before=amount;
      if (sectionalModules) {
        amount = modulePrice.base + (deep ? modulePrice.deepPremium + modulePrice.deepBaseDelta : 0);
      } else {
        amount += modulePrice.base - product.price;
      }
      if(before!==amount)record(trace,'Module price calculation', before, amount);
    }
    const storedIncluded = sectionalModules ? sectionalModules.fabricCharge + (deep ? sectionalModules.deepFabricDelta : 0)
      : deep ? variant?.deepFabricCharge : explicitPrice ? variant?.fabricCharge : product.fabricCharge;
    const standardIncluded = Number.isFinite(storedIncluded) ? storedIncluded : (!deep ? variant?.fabricCharge : undefined);
    if (!belted && product.fabric && Number.isFinite(amount) && Number.isFinite(pricing.standardFabricScale) && Number.isFinite(standardIncluded)) {
      const before = amount;
      amount += includedCharge(standardIncluded, pricing) - standardIncluded;
      if (amount !== before) record(trace, 'Included fabric allowance adjustment', before, amount);
    }
    if (custom && !belted && product.fabric && Number.isFinite(amount)) {
      const {unit,rate} = customUpholsteryRate(custom,pricing);
      const area = unit === 'sq ft';
      const qty = sectionalModules
        ? area ? sectionalModules.leatherArea + (deep ? sectionalModules.deepLeatherDelta : 0)
          : sectionalModules.fabricYards + (deep ? sectionalModules.deepFabricYardsDelta : 0)
        : area ? (deep ? variant.deepLeatherArea : variant.leatherArea)
          : (deep ? variant.deepFabricYards : variant.fabricYards);
      const included = sectionalModules ? sectionalModules.fabricCharge + (deep ? sectionalModules.deepFabricDelta : 0)
        : deep ? variant.deepFabricCharge : explicitPrice ? variant.fabricCharge : product.fabricCharge;
      if (qty > 0 && Number.isFinite(rate) && Number.isFinite(included)) {
        const before=amount, removed=includedCharge(included,pricing), charge=Math.round(qty * rate * 100)/100;
        record(trace,'Remove included fabric',before,before-removed);
        amount += charge - removed; record(trace,'Custom upholstery charge',before-removed,amount);
      }
      else {
        amount = null;
        detail = 'Custom upholstery needs a confirmed material quantity and rate.';
      }
    }
    if (!custom && leather && amount != null) {
      const pricingBuild = mirror && rules.mirrorLeatherArea
        ? product.variants.find(item => item.orientation === start.orientation &&
            item.layout === variant.layout && item.wood === variant.wood)
        : variant;
      const area = sectionalModules ? sectionalModules.leatherArea + (deep ? sectionalModules.deepLeatherDelta : 0) : (deep ? (pricingBuild?.deepLeatherArea ??
        (chaisePricing ? pricingBuild?.leatherArea : undefined)) : pricingBuild?.leatherArea);
      const replacedFabric = sectionalModules ? sectionalModules.fabricCharge + (deep ? sectionalModules.deepFabricDelta : 0) : (explicitPrice ? variant.fabricCharge : product.fabricCharge);
      if (area > 0 && Number.isFinite(leatherRate) && Number.isFinite(replacedFabric)) {
        const before=amount, removed=includedCharge(replacedFabric,pricing), charge=Math.round(area * leatherRate * 100)/100;
        record(trace,'Remove included fabric',before,before-removed);
        amount += charge - removed; record(trace,'Leather charge',before-removed,amount);
      } else {
        amount = null;
        detail = 'Leather pricing is pending a confirmed material quantity or rate.';
      }
    }
    if (!custom && !belted && !leather && selections.burchSwatch && Number.isFinite(amount)) {
      const yards = sectionalModules
        ? (!deep ? sectionalModules.fabricYards :
          sectionalModules.fabricYards && Number.isFinite(sectionalModules.deepFabricYardsDelta)
            ? sectionalModules.fabricYards + sectionalModules.deepFabricYardsDelta : null)
        : deep ? variant.deepFabricYards : variant.fabricYards;
      const included = sectionalModules
        ? sectionalModules.fabricCharge + (deep ? sectionalModules.deepFabricDelta : 0)
        : deep ? variant.deepFabricCharge : (explicitPrice ? variant.fabricCharge : product.fabricCharge);
      if (yards > 0 && Number.isFinite(included) && Number.isFinite(pricing.burchRate)) {
        const before=amount, removed=includedCharge(included,pricing), charge=Math.round(yards * pricing.burchRate * 100)/100;
        if(charge>=removed)record(trace,'Remove included fabric',before,before-removed);
        amount += Math.max(0, charge - removed);
        record(trace,charge>=removed?'Burch fabric charge':'Burch upgrade (minimum $0)',charge>=removed?before-removed:before,amount);
      } else {
        amount = null;
        detail = 'Burch pricing needs confirmed fabric yardage and included fabric cost.';
      }
    }
    const wood = fields.legWood?.value;
    const premium = wood && wood !== 'German Beech';
    const qty = sectionalModules ? sectionalModules.legs + (deep ? sectionalModules.deepLegDelta : 0) : (deep ? (variant?.deepLegQty ?? (chaisePricing ? variant?.legQty : undefined)) : variant?.legQty);
    const upgrade = product.legs?.surcharge ?? (qty && Number.isFinite(rules.premiumLegRate) ? qty * rules.premiumLegRate : null);
    if (premium) {
      if (upgrade == null) {
        amount = null;
        detail = 'Wood upgrade pricing is pending a confirmed leg count.';
      } else if (amount != null) {const before=amount;amount += upgrade;record(trace,'Premium wood or legs',before,amount);}
    }
    if (product.chaiseExtensions && variant) {
      const extension = Number(selections.chaiseExtension ?? start.verifiedChaiseExtension ?? product.chaiseExtensions.at(-1));
      if (!product.chaiseExtensions.includes(extension)) {
        amount = null;
        detail = 'Choose an available chaise extension.';
      } else {
        variant = {
          ...variant,
          dimensions:{...variant.dimensions, depth:product.chaiseBodyDepth + extension},
          deepDimensions:{...variant.deepDimensions, depth:product.chaiseDeepBodyDepth + extension},
        };
        if (chaisePricing && Number.isFinite(amount)) {
          const longExtension = product.chaiseExtensions.at(-1);
          const before=amount;
          amount += (Number(extension === longExtension) - Number(product.chaisePriceAnchor === longExtension)) *
            product.chaiseExtensionSurcharge;
          if(before!==amount)record(trace,'Chaise extension adjustment',before,amount);
        }
        factoryPending = deep ? !variant.deepSku || variant.verifiedChaiseExtension !== extension
          : variant.verifiedChaiseExtension !== extension;
        if (factoryPending) {
          if (!chaisePricing) amount = null;
          if (Number.isFinite(amount) && !product.allowManualFactoryIdentification)
            detail = 'Price shown. Ordering awaits factory SKU confirmation.';
          variant = {...variant, sku:null, deepSku:null};
        }
      }
    }
    if ((product.factoryReview || variant?.factoryReview) && !detail) detail = 'Factory build pending confirmation.';
    if (Number.isFinite(amount) && !product.tableSizes && (amount !== product.price || sectionalModules)) {
      const previous=amount;
      const unrounded = Math.round(amount * 100) / 100;
      const rounded = Math.min(...product.pricingRules.roundingEndings.map(ending => Math.ceil((unrounded-ending)/10)*10+ending));
      if (Number.isFinite(roundingCap) && rounded-unrounded <= unrounded*roundingCap + 0.000001) {
        amount = rounded;
      } else {
        amount = unrounded;
        detail = [detail,'This price exceeds the rounding limit and is under review.'].filter(Boolean).join(' ');
      }
      if(amount!==previous)record(trace,'Rounding',previous,amount);
    }
    const before=amount; amount = adjustAmount(amount, product.priceAdjustment, deep ? variant?.deepSku : variant?.sku);
    if(amount!==before)record(trace,'Existing SKU adjustment',before,amount);
    return {amount, detail, variant, deep, leather, wood, premium, factoryPending};
  }
  if (typeof module === 'object') module.exports = {quote,customUpholsteryRate,tabletopCutOptions,formatTabletopCut,policyFor,applyPolicy};
  else root.TXTURPricing = {quote,customUpholsteryRate,tabletopCutOptions,formatTabletopCut,policyFor,applyPolicy};
})(globalThis);
