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
      const base=el('p',undefined,'comparison-base');base.append(el('strong','Reference configuration'),document.createTextNode('  '+page.base.join(' · ')));sheet.append(base);
      sheet.append(el('h2','Upholstery pricing'));
      const tiers=el('div',undefined,'comparison-tiers');
      for(const tier of page.tiers){
        const cell=el('section',undefined,'comparison-tier');
        cell.append(el('h3',tier.name),el('p',money(tier.amount),'comparison-price'));
        const materials=el('div',undefined,'comparison-materials');
        materials.append(el('span','Considering','comparison-materials-label'));
        if(tier.materials.length){
          for(const choice of tier.materials){
            const row=el('div',undefined,'comparison-swatch-row');const sample=el('img');sample.src=choice.image;sample.alt='';
            row.append(sample,el('span',choice.pattern+' · '+choice.color),el('span','✓','comparison-check'));materials.append(row);
          }
        }else materials.append(el('span','—','comparison-none'));
        cell.append(materials);tiers.append(cell);
      }
      sheet.append(tiers);
      if(page.options.length){
        sheet.append(el('h2','Options that change pricing'));
        const table=el('table',undefined,'comparison-options');
        const head=el('thead'),headerRow=el('tr');headerRow.append(el('th','Configuration'));
        for(const tier of page.tiers)headerRow.append(el('th',tier.name));head.append(headerRow);table.append(head);
        const body=el('tbody');
        for(const group of page.options){
          const merged=new Map();
          for(const entry of group.entries){
            if(entry.amounts.every((amount,i)=>amount===page.tiers[i].amount))continue;
            const key=JSON.stringify(entry.amounts);
            if(!merged.has(key))merged.set(key,{names:[],amounts:entry.amounts});
            merged.get(key).names.push(entry.name);
          }
          for(const entry of merged.values()){
            const row=el('tr');row.append(el('th',entry.names.join(' / ')));entry.amounts.forEach(amount=>row.append(el('td',money(amount))));body.append(row);
          }
        }
        table.append(body);sheet.append(table);
      }
      if(page.included.length){
        sheet.append(el('h2','Included choices'));
        const list=el('dl',undefined,'comparison-included');
        for(const group of page.included){list.append(el('dt',group.label),el('dd',group.choices.join(' · ')));}sheet.append(list);
      }
      const footer=el('footer',undefined,'comparison-footer');
      footer.append(el('p','For exploration and planning. Prices reflect the reference configuration and approved material tiers. Confirm final configuration, pricing, delivery and tax with your TXTUR associate.'),el('span',`${index+1} / ${documentData.pages.length}`));
      sheet.append(footer);container.append(sheet);
    });
  }
  root.TXTURComparisonDocument={render};
})(globalThis);
