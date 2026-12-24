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
    if (grade) return {unit:grade[1],rate:spec.grade === 'crypton' ? pricing.cryptonRate ?? 27.93 : pricing[grade[2]],label:grade[0]};
    if (spec.grade === 'paid' && ['yard','sq ft'].includes(spec.unit) &&
        Number.isFinite(spec.cost) && spec.cost >= 0) {
      return {unit:spec.unit,rate:Math.round(spec.cost * 133)/100,label:'Custom paid cost'};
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

  // Historic standard-size draft selections can resume against the current
  // factory cut. An explicitly entered custom dimension is never silently reduced.
  function normalizeTabletopSize(product, size) {
    if (typeof size !== 'string') return size;
    const builds = product.tableVariants || product.tableSizes;
    if (!builds || builds.some(build => (build.size || build.name) === size)) return size;
    const updated = size.replace(/\b96(?=\s*["”″]|\s*[xX×])/g, '95');
    return builds.some(build => (build.size || build.name) === updated) ? updated : size;
  }

  function quote(product, pricing, selections, deepPremiumOverride, trace) {
    if (product.tableVariants || product.tableSizes) selections = {...selections,top:normalizeTabletopSize(product,selections.top)};
    const line = (label, value, detail) => { if (trace && Number.isFinite(value)) trace.push({label, value, detail}); };
    const delta = (label, before, after) => { if (Number.isFinite(before) && Number.isFinite(after) && before !== after) line(label, after-before); };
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
      const result = quote(pricedProduct, pricing, {...selections, customCut:undefined, top}, undefined, trace);
      if (Number.isFinite(result.amount) && blank.premium) line("Custom cut premium", blank.premium);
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
      const final = adjustAmount(variant?.price, product.priceAdjustment, variant?.sku);
      line('Catalog table configuration', variant?.price);
      delta('Product pricing adjustment', variant?.price, final);
      return {amount:final, variant, detail:variant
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
      const ownPremium = deepPremiumOverride ?? product.chaiseDeepPrice ?? variant?.deepPrice;
      const shared = quote(anchor, pricing, {
        ...selections, ...(layout ? {layout} : {}), ...(orientation ? {orientation} : {}),
      }, ownPremium, trace);
      if (variant && product.chaiseExtensions && shared.variant) {
        variant = {...variant,
          dimensions:{...variant.dimensions, depth:shared.variant.dimensions.depth},
          deepDimensions:{...variant.deepDimensions, depth:shared.variant.deepDimensions.depth},
        };
      }
      const selectedSku = shared.deep ? variant?.deepSku : variant?.sku;
      const extension = Number(selections.chaiseExtension ?? start.verifiedChaiseExtension ?? product.chaiseExtensions?.at(-1));
      const unverifiedExtension = product.chaiseExtensions && variant?.verifiedChaiseExtension !== extension;
      if (!selectedSku || unverifiedExtension) {
        return {...shared, variant: variant ? {...variant, sku:null, deepSku:null} : null,
          factoryPending:true, detail:product.allowManualFactoryIdentification
            ? 'Factory SKU to be assigned after configuration review.'
            : 'Price shown. Ordering awaits factory SKU confirmation.'};
      }
      return {...shared, variant, factoryPending:false,
        detail:shared.factoryPending && Number.isFinite(shared.amount) ? product.priceNote || '' : shared.detail};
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
    const flatDeep = deep && /\b(?:Sway|Sleek|Shelter|Roll)\b/.test(product.title) &&
      !/\b(?:Sleeper|Ottoman)\b/i.test(product.title);
    const pricingDeep = deep && !flatDeep;
    const belted = variant?.seatStyle === 'belted';
    const leather = !belted && fields.material?.value === 'leather';
    const modulePrice = product.modulePricing;
    const sectionalModules = modulePrice?.codes.length > 1 ? modulePrice : null;
    let amount = modeledPrice ? variant.woodModelPrice : explicitPrice ? variant.price : product.price;
    let detail = product.priceNote || '';
    let factoryPending = false;
    if (fields.insert?.value === 'spring' && product.springCoreRetailDelta != null
        && Number.isFinite(amount)) {
      amount += product.springCoreRetailDelta;
    }

    const chaisePricing = product.chaiseExtensions && Number.isFinite(product.chaiseDeepPrice) &&
      Number.isFinite(product.chaiseExtensionSurcharge) && Number.isFinite(product.chaisePriceAnchor);
    if (product.tableSizes) amount = product.tableSizes.find(item => item.name === fields.top?.value)?.price;
    if (!variant || (alternate && !samePriceBuild && !explicitPrice && !modeledPrice) ||
        (deep && !chaisePricing && (!Number.isFinite(variant.deepPrice) ||
          (!variant.deepSku && !product.allowManualFactoryIdentification)))) {
      amount = null;
      detail = 'Pricing for this configuration is under review.';
    } else if (pricingDeep && amount != null) amount += chaisePricing ? product.chaiseDeepPrice : variant.deepPrice;
    if (deep && !chaisePricing && variant && !variant.deepSku && Number.isFinite(amount)) {
      factoryPending = true;
      detail = 'Factory SKU to be assigned after configuration review.';
    }
    if (modulePrice && amount != null) {
      if (sectionalModules) {
        amount = modulePrice.base + (pricingDeep ? modulePrice.deepPremium + modulePrice.deepBaseDelta : 0);
      } else {
        amount += modulePrice.base - product.price;
      }
    }
    const beforeMaterial = amount;
    let materialExplained = false;
    const materialLines = (included, charge, label, detail) => {
      if (!trace) return;
      line('Furniture basis excluding upholstery', beforeMaterial-included);
      line(label, charge, detail);
      materialExplained = true;
    };
    // Separate the furniture base from its imported upholstery allowance.
    // The reference quantity preserves historical exceptions at the starting rate.
    if (!custom && !belted && !leather && !selections.burchSwatch && product.fabric && Number.isFinite(amount)) {
      const yards = sectionalModules ? sectionalModules.fabricYards + (pricingDeep ? sectionalModules.deepFabricYardsDelta : 0)
        : pricingDeep ? variant.deepFabricYards : variant.fabricYards;
      const reference = sectionalModules ? (pricingDeep ? sectionalModules.cryptonDeepReferenceYards : sectionalModules.cryptonReferenceYards)
        : pricingDeep ? variant.cryptonDeepReferenceYards : variant.cryptonReferenceYards;
      const included = sectionalModules ? sectionalModules.fabricCharge + (pricingDeep ? sectionalModules.deepFabricDelta : 0)
        : pricingDeep ? variant.deepFabricCharge : explicitPrice ? variant.fabricCharge : (product.fabricCharge ?? variant.fabricCharge);
      if (yards > 0 && Number.isFinite(included) && Number.isFinite(reference) && Number.isFinite(pricing.cryptonRate)) {
        const furnitureBase = amount - included;
        const referenceAdjustment = included - Math.round(reference * 27.93 * 100) / 100;
        const cryptonCharge = Math.round(yards * pricing.cryptonRate * 100) / 100 + referenceAdjustment;
        amount = Math.round((furnitureBase + cryptonCharge) * 100) / 100;
        materialLines(included, cryptonCharge, 'Crypton Home upholstery', `${yards} yd × $${pricing.cryptonRate}/yd${Math.abs(referenceAdjustment)>0.005 ? '; imported allowance adjustment' : ''}`);
      }
    }
    if (custom && !belted && product.fabric && Number.isFinite(amount)) {
      const {unit,rate} = customUpholsteryRate(custom,pricing);
      const area = unit === 'sq ft';
      const qty = sectionalModules
        ? area ? sectionalModules.leatherArea + (pricingDeep ? sectionalModules.deepLeatherDelta : 0)
          : sectionalModules.fabricYards + (pricingDeep ? sectionalModules.deepFabricYardsDelta : 0)
        : area ? (pricingDeep ? variant.deepLeatherArea : variant.leatherArea)
          : (pricingDeep ? variant.deepFabricYards : variant.fabricYards);
      const included = sectionalModules ? sectionalModules.fabricCharge + (pricingDeep ? sectionalModules.deepFabricDelta : 0)
        : pricingDeep ? variant.deepFabricCharge : explicitPrice ? variant.fabricCharge : product.fabricCharge;
      if (qty > 0 && Number.isFinite(rate) && Number.isFinite(included)) {
        amount += Math.round(qty * rate * 100)/100 - included;
        materialLines(included, Math.round(qty * rate * 100)/100, 'Custom upholstery', `${qty} ${unit} × $${rate}`);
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
      const area = sectionalModules ? sectionalModules.leatherArea + (pricingDeep ? sectionalModules.deepLeatherDelta : 0) : (pricingDeep ? (pricingBuild?.deepLeatherArea ??
        (chaisePricing ? pricingBuild?.leatherArea : undefined)) : pricingBuild?.leatherArea);
      const replacedFabric = sectionalModules ? sectionalModules.fabricCharge + (pricingDeep ? sectionalModules.deepFabricDelta : 0) : (explicitPrice ? variant.fabricCharge : product.fabricCharge);
      if (area > 0 && Number.isFinite(leatherRate) && Number.isFinite(replacedFabric)) {
        amount += Math.round(area * leatherRate * 100)/100 - replacedFabric;
        materialLines(replacedFabric, Math.round(area * leatherRate * 100)/100, selections.carrollSwatch ? 'Carroll Leather upholstery' : 'Moore & Giles upholstery', `${area} sq ft × $${leatherRate}/sq ft`);
      } else {
        amount = null;
        detail = 'Leather pricing is pending a confirmed material quantity or rate.';
      }
    }
    if (!custom && !belted && !leather && selections.burchSwatch && Number.isFinite(amount)) {
      const yards = sectionalModules
        ? (!pricingDeep ? sectionalModules.fabricYards :
          sectionalModules.fabricYards && Number.isFinite(sectionalModules.deepFabricYardsDelta)
            ? sectionalModules.fabricYards + sectionalModules.deepFabricYardsDelta : null)
        : pricingDeep ? variant.deepFabricYards : variant.fabricYards;
      const included = sectionalModules
        ? sectionalModules.fabricCharge + (pricingDeep ? sectionalModules.deepFabricDelta : 0)
        : pricingDeep ? variant.deepFabricCharge : (explicitPrice ? variant.fabricCharge : product.fabricCharge);
      if (yards > 0 && Number.isFinite(included) && Number.isFinite(pricing.burchRate)) {
        amount += Math.max(0,Math.round(yards * pricing.burchRate * 100)/100 - included);
        materialLines(included, Math.max(included,Math.round(yards * pricing.burchRate * 100)/100), 'Burch upholstery', `${yards} yd × $${pricing.burchRate}/yd; existing minimum allowance applies`);
      } else {
        amount = null;
        detail = 'Burch pricing needs confirmed fabric yardage and included fabric cost.';
      }
    }
    if (!materialExplained) line('Catalog configuration basis', amount);
    const beforeWood = amount;
    const wood = fields.legWood?.value;
    const premium = wood && wood !== 'German Beech';
    const qty = sectionalModules ? sectionalModules.legs + (pricingDeep ? sectionalModules.deepLegDelta : 0) : (pricingDeep ? (variant?.deepLegQty ?? (chaisePricing ? variant?.legQty : undefined)) : variant?.legQty);
    const upgrade = product.legs?.surcharge ?? (qty && Number.isFinite(rules.premiumLegRate) ? qty * rules.premiumLegRate : null);
    if (premium) {
      if (upgrade == null) {
        amount = null;
        detail = 'Wood upgrade pricing is pending a confirmed leg count.';
      } else if (amount != null) amount += upgrade;
    }
    delta('Premium legs', beforeWood, amount);
    const beforeChaise = amount;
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
          amount += (Number(extension === longExtension) - Number(product.chaisePriceAnchor === longExtension)) *
            product.chaiseExtensionSurcharge;
        }
        factoryPending = deep ? !variant.deepSku || variant.verifiedChaiseExtension !== extension
          : variant.verifiedChaiseExtension !== extension;
        if (factoryPending) {
          if (!chaisePricing) amount = null;
          if (Number.isFinite(amount))
            detail = product.allowManualFactoryIdentification
              ? 'Factory SKU to be assigned after configuration review.'
              : 'Price shown. Ordering awaits factory SKU confirmation.';
          variant = {...variant, sku:null, deepSku:null};
        }
      }
    }
    if ((product.factoryReview || variant?.factoryReview) && !detail) detail = 'Factory build pending confirmation.';
    delta('Chaise extension', beforeChaise, amount);
    const beforeDepth = amount;
    const deepPremium = flatDeep ? (deepPremiumOverride ?? (chaisePricing ? product.chaiseDeepPrice : variant?.deepPrice)) : undefined;
    if (flatDeep && Number.isFinite(amount))
      amount = Number.isFinite(deepPremium) ? amount + deepPremium : null;
    delta('Seating option premium', beforeDepth, amount);
    const beforeRound = amount;
    if (Number.isFinite(amount) && !product.tableSizes && (amount !== product.price || sectionalModules)) {
      const unrounded = Math.round(amount * 100) / 100;
      const rounded = Math.min(...product.pricingRules.roundingEndings.map(ending => Math.ceil((unrounded-ending)/10)*10+ending));
      if (Number.isFinite(roundingCap) && rounded-unrounded <= unrounded*roundingCap + 0.000001) {
        amount = rounded;
      } else {
        amount = unrounded;
        detail = [detail,'This price exceeds the rounding limit and is under review.'].filter(Boolean).join(' ');
      }
    }
    delta('Final price rounding', beforeRound, amount);
    const beforeAdjustment = amount;
    amount = adjustAmount(amount, product.priceAdjustment, pricingDeep ? variant?.deepSku : variant?.sku);
    delta('Product pricing adjustment', beforeAdjustment, amount);
    return {amount, detail, variant, deep, leather, wood, premium, factoryPending,
      ...(flatDeep && {deepPremium}), ...(premium && Number.isFinite(upgrade) && {legPremium:upgrade})};
  }
  if (typeof module === 'object') module.exports = {quote,customUpholsteryRate,tabletopCutOptions,formatTabletopCut,normalizeTabletopSize};
  else root.TXTURPricing = {quote,customUpholsteryRate,tabletopCutOptions,formatTabletopCut,normalizeTabletopSize};
})(globalThis);
