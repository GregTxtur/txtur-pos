(function(root){
  function render(documentData, container){
    const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
    const money=amount=>Number.isFinite(amount)?new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',maximumFractionDigits:Number.isInteger(amount)?0:2}).format(amount):'On request';
    container.replaceChildren();
    documentData.pages.forEach((page,index)=>{
      const sheet=el('article',undefined,'comparison-sheet');
      const header=el('header',undefined,'comparison-sheet-header');
      const logo=el('img');logo.src='/img/txtur-wordmark.svg';logo.alt='TXTUR';
      header.append(logo,el('div','PRODUCT & PRICING COMPARISON','comparison-kicker'));sheet.append(header);
      const intro=el('div',undefined,'comparison-intro');
      const identity=el('div');identity.append(el('h1',page.title));
      const dims=page.dimensions||{};
      identity.append(el('p',[[dims.width,'W'],[dims.depth,'D'],[dims.height,'H']].filter(([value])=>value).map(([value,label])=>`${value}″ ${label}`).join('  ×  '),'comparison-dimensions'));
      if(dims.seatHeight||dims.seatDepth)identity.append(el('p',[dims.seatHeight&&`${dims.seatHeight}″ seat height`,dims.seatDepth&&`${dims.seatDepth}″ seat depth`].filter(Boolean).join(' · '),'comparison-detail'));
      identity.append(el('p','Made in Roanoke, Virginia.','comparison-maker'));intro.append(identity);
      if(page.photo){const image=el('img',undefined,'comparison-product-image');image.src=page.photo;image.alt=page.title;intro.append(image);}
      sheet.append(intro);
      const base=el('p',undefined,'comparison-base');base.append(el('strong','Reference image configuration'),document.createTextNode('  '+page.base.join(' · ')));sheet.append(base);
      sheet.append(el('h2','Upholstery pricing'));
      const tiers=el('div',undefined,'comparison-tiers');
      for(const tier of page.tiers){
        const cell=el('section',undefined,'comparison-tier');
        cell.append(el('h3',tier.name),el('p',money(tier.amount),'comparison-price'));
        const materials=el('div',undefined,'comparison-materials');
        materials.append(el('span','Considering','comparison-materials-label'));
        if(tier.materials.length){
          for(const choice of tier.materials){
            const row=el('div',undefined,'comparison-swatch-row');
            row.append(el('span','✓','comparison-check'),el('span',choice.pattern+' · '+choice.color));materials.append(row);
          }
        }else materials.append(el('span','—','comparison-none'));
        cell.append(materials);tiers.append(cell);
      }
      sheet.append(tiers);
      if(page.options.length){
        const upgrades=el('div',undefined,'comparison-upgrades');
        for(const group of page.options){
          if(group.label==='Deep + premium legs')continue;
          const merged=new Map();
          for(const entry of group.entries){
            const deltas=entry.amounts.map((amount,i)=>Number.isFinite(amount)&&Number.isFinite(page.tiers[i].amount)
              ? Math.round((amount-page.tiers[i].amount)*100)/100:null);
            if(deltas.every(delta=>delta===0))continue;
            const key=JSON.stringify([deltas,entry.nominalPremium]);
            if(!merged.has(key))merged.set(key,{names:[],deltas,nominalPremium:entry.nominalPremium});
            merged.get(key).names.push(entry.name);
          }
          for(const entry of merged.values()){
            const label=group.label==='Seat depth'&&entry.names.includes('Deep')?'Deep seat upgrade':
              group.label==='Leg species'&&entry.names.every(name=>['White Oak','Walnut'].includes(name))
                ? entry.names.join(' or ')+' legs':entry.names.join(' / ');
            const section=el('section',undefined,'comparison-upgrade');
            const heading=el('div',undefined,'comparison-upgrade-head');
            const title=el('span',label,'comparison-upgrade-label');
            const numeric=entry.deltas.filter(Number.isFinite);
            if(!numeric.length)continue;
            const near=Math.max(...numeric)-Math.min(...numeric)<=2;
            const nominal=Number.isFinite(entry.nominalPremium);
            const approximate=nominal||(near&&(group.label==='Seat depth'||group.label==='Leg species'||Math.max(...numeric)!==Math.min(...numeric)));
            if(approximate)title.append(el('sup','≈','comparison-approximation'));
            heading.append(title);
            const priceLabel=value=>value>=0?'+'+money(value):'−'+money(-value);
            if(nominal||near){
              const amount=nominal?entry.nominalPremium:approximate?Math.round(numeric.reduce((sum,value)=>sum+value,0)/numeric.length):numeric[0];
              heading.append(el('span',priceLabel(amount),'comparison-upgrade-price'));
            }
            section.append(heading);
            if(group.label==='Seat depth'&&page.deepDimensions){
              const d=page.deepDimensions;
              const overall=[[d.width,'W'],[d.depth,'D'],[d.height,'H']].filter(([value])=>value).map(([value,symbol])=>`${value}″ ${symbol}`).join(' × ');
              section.append(el('p','Deep dimensions · '+overall,'comparison-upgrade-dimensions'));
              if(d.seatDepth){
                const runs=d.width===dims.width+4&&d.depth===dims.depth+4?' · +4″ on both runs':'';
                section.append(el('p',`${d.seatDepth}″ seat depth${runs}`,'comparison-upgrade-note'));
              }
            }
            if(!nominal&&!near){
              for(let i=0;i<page.tiers.length;i++){
                if(entry.deltas[i]===null)continue;
                const row=el('div',undefined,'comparison-upgrade-tier');
                row.append(el('span',page.tiers[i].name),el('span',priceLabel(entry.deltas[i])));
                section.append(row);
              }
            }else if(numeric.length<page.tiers.length){
              section.append(el('p','Available with priced materials only.','comparison-upgrade-note'));
            }
            upgrades.append(section);
          }
        }
        if(upgrades.childElementCount){sheet.append(el('h2','Optional upgrades'),upgrades);}
      }
      if(page.included.length){
        sheet.append(el('h2','Included choices'));
        const list=el('dl',undefined,'comparison-included');
        for(const group of page.included){list.append(el('dt',group.label),el('dd',group.choices.join(' · ')));}sheet.append(list);
      }
      const footer=el('footer',undefined,'comparison-footer');
      footer.append(el('p','For exploration and planning. Prices reflect the reference image configuration and material tiers. Final upgrade prices may vary slightly due to rounding. Confirm your configuration, delivery and tax with your TXTUR associate.'),el('span',`${index+1} / ${documentData.pages.length}`));
      sheet.append(footer);container.append(sheet);
    });
  }
  async function preparePrint(documentData,container){
    render(documentData,container);
    for(const sheet of [...container.children]){
      const page=document.createElement('div');
      page.className='comparison-print-page';
      sheet.replaceWith(page);
      page.append(sheet);
      const longestList=Math.max(0,...[...sheet.querySelectorAll('.comparison-tier')]
        .map(tier=>tier.querySelectorAll('.comparison-swatch-row').length));
      if(longestList>8)sheet.classList.add('comparison-print-dense');
    }
    container.classList.add('comparison-preparing');
    try{
      await Promise.all([...container.querySelectorAll('img')].map(image=>image.decode().catch(()=>{})));
      if(document.fonts)await document.fonts.ready;
      // Measure at print width after fonts and images have loaded, then fit the
      // entire sheet within its own page. The physical wrapper never fragments.
      for(const page of container.children){
        const sheet=page.firstElementChild;
        const height=Math.max(sheet.scrollHeight,sheet.getBoundingClientRect().height);
        const scale=Math.min(1,(page.clientHeight-2)/height);
        if(scale<1)sheet.style.transform=`scale(${scale})`;
      }
    }finally{container.classList.remove('comparison-preparing');}
  }
  async function printComparison(documentData,container){
    await preparePrint(documentData,container);
    // Use standard paper sizing only while printing Compare. Safari can
    // insert extra pages when a named page size is used for these sheets.
    const paper=document.createElement('style');
    paper.textContent='@page { size: letter; margin: .35in; }';
    document.head.append(paper);
    document.body.classList.add('comparison-printing');
    try{window.print();}finally{
      document.body.classList.remove('comparison-printing');
      paper.remove();
    }
  }
  root.TXTURComparisonDocument={render,print:printComparison};
})(globalThis);
