window.TXTURViewSwatch = function (image, name, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'txtur-swatch-detail';
  dialog.setAttribute('aria-label', name);
  const title = document.createElement('h2');
  title.textContent = name;
  const close = document.createElement('button');
  close.type = 'button';
  close.textContent = 'Close';
  const header = document.createElement('header');
  header.append(title, close);
  const sample = new Image();
  sample.alt = name;
  sample.src = image.currentSrc || image.src;
  dialog.append(header, sample);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (trigger?.isConnected) trigger.focus();
  }, {once:true});
  document.body.append(dialog);
  dialog.showModal();
};

window.TXTURSwatchPicker = function (swatchButton, getLibrary, onChoose, {burch = false, carroll = false, inventoryContext, multiple} = {}) {
    const dialogs = {};
    async function openLibrary(library) {
      if (dialogs[library]) { dialogs[library].showModal(); dialogs[library].refreshChoices?.(); dialogs[library].refreshInventory?.(); return; }
      swatchButton.disabled = true;
      try {
        const isCarroll = library === 'carroll';
        const isLeather = library === 'leather' || isCarroll;
        const isBurch = library === 'burch';
        const file = isCarroll ? 'carroll-swatches.json' : isLeather ? 'leathers.json' : isBurch ? 'burch-swatches.json' : 'swatches.json';
        const swatches = await fetch('/configurator/' + file).then(r => r.json());
        const dialog = document.createElement('dialog');
        dialog.className = 'txtur-swatches';
        dialog.setAttribute('aria-label', isCarroll ? 'Carroll Leather' : isLeather ? 'Moore & Giles Leather' : isBurch ? 'Burch Fabrics' : 'Crypton Home Fabrics');
        dialog.innerHTML = '<header><h2>Crypton Home Fabrics</h2><button type="button">Close</button></header><div class="txtur-fabric-filters"><label>Search Pattern or Colorway <input type="search"></label><label>Color Family <select></select></label></div><p class="txtur-filter-status" aria-live="polite"></p><div class="txtur-families"></div>';
        if (multiple || burch && !isLeather || carroll && isLeather) {
          const tabs = document.createElement('div');
          tabs.className = 'txtur-swatch-libraries';
          const libraries = multiple ? [['fabric','Crypton Home'],['burch','Burch'],['carroll','Carroll'],['leather','Moore & Giles']] : isLeather ? [['leather','Moore & Giles'],['carroll','Carroll']]
            : [['fabric','Crypton Home'],['burch','Burch']];
          for (const [target,label] of libraries) {
            const choice = document.createElement('button');
            choice.type = 'button';
            choice.textContent = label;
            choice.setAttribute('aria-pressed',String(library === target));
            choice.addEventListener('click',()=>{
              if (library === target) return;
              dialog.close();
              openLibrary(target);
            });
            tabs.append(choice);
          }
          dialog.querySelector('header').after(tabs);
        }
        if (isBurch) dialog.querySelector('h2').textContent = 'Burch Fabrics';
        if (isLeather) {
          dialog.querySelector('h2').textContent = isCarroll ? 'Carroll Leather' : 'Moore & Giles Leather';
          dialog.querySelector('input').parentElement.firstChild.textContent = 'Search Collection or Colorway ';
        }
        const list = dialog.querySelector('.txtur-families');
        const search = dialog.querySelector('input');
        const colors = dialog.querySelector('select');
        const status = dialog.querySelector('.txtur-filter-status');
        let filterInventory, inventoryData, inventoryModule, sectionalCatalog, inventoryOptions=new Map(), inventoryLoading=false, inventoryError='';
        let inventoryGeneration=0;
        const inventoryStatus=document.createElement('p');
        inventoryStatus.className='txtur-filter-status txtur-inventory-status';
        inventoryStatus.setAttribute('aria-live','polite');
        if(inventoryContext&&document.body.hasAttribute('data-staff-register')) {
          const label=document.createElement('label');
          label.className='txtur-inventory-filter';
          filterInventory=document.createElement('input');filterInventory.type='checkbox';
          label.append(filterInventory,' In stock at plant');
          dialog.querySelector('.txtur-fabric-filters').append(label);
          status.after(inventoryStatus);
          filterInventory.addEventListener('change',()=>{if(filterInventory.checked)refreshInventory();else{inventoryGeneration++;inventoryLoading=false;inventoryStatus.textContent='';render();}});
          dialog.refreshInventory=()=>{if(filterInventory.checked)refreshInventory();};
        }
        async function refreshInventory(){
          const generation=++inventoryGeneration;
          inventoryLoading=true;inventoryError='';inventoryData=undefined;inventoryOptions=new Map();
          inventoryStatus.textContent='Checking plant inventory…';render();
          try {
            const response=await fetch('/api/material-inventory',{cache:'no-store'});
            if(!response.ok)throw Error('Plant inventory is unavailable.');
            const [data,module,components]=await Promise.all([response.json(),import('/configurator/material-inventory.mjs'),
              fetch('/configurator/sectional-components.json').then(r=>r.ok?r.json():null).catch(()=>null)]);
            if(generation!==inventoryGeneration||!filterInventory.checked)return;
            inventoryData=data;inventoryModule=module;sectionalCatalog=components;
          }catch(error){if(generation===inventoryGeneration)inventoryError='Plant inventory is unavailable. Try again or turn off the inventory filter.';}
          finally{if(generation===inventoryGeneration){inventoryLoading=false;render();}}
        }
        function updateAvailability(){
          inventoryOptions=new Map();
          if(!filterInventory?.checked||!inventoryData||!inventoryModule)return;
          const {perUnit,quantity,pricing,quote}=inventoryContext(library);
          const required=perUnit*quantity;
          if(!Number.isFinite(perUnit)||perUnit<=0||!Number.isInteger(quantity)||quantity<=0){
            inventoryStatus.textContent='Material requirement unavailable for this configuration.';return;
          }
          const cart=inventoryModule.cartDemands(window.TXTURCart?.inventoryLines?.()||[],pricing,quote,sectionalCatalog);
          for(const swatch of swatches) {
            const key=inventoryModule.swatchKey(library,swatch.file);
            const bolts=inventoryData.materials[key]||[];
            const matches=inventoryModule.qualifyingBolts(bolts,required,cart.get(key)||[]);
            if(matches.length)inventoryOptions.set(swatch.file,matches);
          }
          const refreshTime=new Date(inventoryData.checkedAt).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'});
          inventoryStatus.textContent=`This item requires ${required.toFixed(2).replace(/\.?0+$/,'')} ${inventoryModule.unitFor(library)}. Cart included · checked ${refreshTime}. Availability is an estimate until allocated.`;
        }

        for (const name of ['All colors','Blue','Green','Red','Pink & purple','Yellow & orange','Brown','Beige','White','Gray & black'])
          colors.add(new Option(name,name));
        const imagePath = swatch => (isCarroll ? '/configurator/carroll/' : isLeather ? '/configurator/leathers/' : isBurch ? '/configurator/burch/' : '/configurator/fabrics/')+swatch.file.split('/').map(encodeURIComponent).join('/');
        function card(swatch) {
          const button = document.createElement('button');
          button.type = 'button';
          const image = new Image();
          image.src = imagePath(swatch);
          image.alt = '';
          image.loading = 'lazy';
          const name = `${swatch.pattern} · ${swatch.color}`;
          button.append(image,name);
          const updateChoice=()=>{
            if(!multiple)return;
            const selected=multiple.selected(library,swatch);
            button.setAttribute('aria-pressed',String(selected));
            button.classList.toggle('compare-considering',selected);
          };
          updateChoice();
          let tuChoice;
          button.addEventListener('click', () => {
            const sourcing=tuChoice ? {mode:'inventory',tu:tuChoice.value} : {mode:'purchase'};
            if(tuChoice&&!tuChoice.value)return;
            onChoose(library, swatch, name, image, sourcing);
            if(multiple){updateChoice();dialog.querySelector('header button').textContent=`Done · ${multiple.count()} considering`;}
            else dialog.close();
          });
          const card = document.createElement('div');
          card.className = 'txtur-swatch-card';
          const detail = document.createElement('button');
          detail.type = 'button';
          detail.className = 'txtur-swatch-expand';
          detail.textContent = 'View larger';
          detail.setAttribute('aria-label', `View larger · ${name}`);
          detail.setAttribute('aria-haspopup', 'dialog');
          detail.addEventListener('click', () => window.TXTURViewSwatch(image, name, detail));
          card.append(button, detail);
          if(filterInventory?.checked){
            const options=inventoryOptions.get(swatch.file)||[];
            const availability=document.createElement('small');
            availability.className='txtur-bolt-availability';
            availability.textContent='Select the plant TU for this material.';
            const label=document.createElement('label');
            label.textContent='Inventory TU';
            tuChoice=document.createElement('select');
            tuChoice.setAttribute('aria-label',`Inventory TU for ${name}`);
            for(const bolt of options)tuChoice.add(new Option(`${bolt.tu}: ${bolt.available} ${bolt.unit} · ${Number(bolt.remaining.toFixed(2))} remaining`,bolt.tu));
            label.append(tuChoice);card.append(availability,label);
          }
          return card;
        }
        const colorCache = new Map();
        const context = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
        context.canvas.width = context.canvas.height = 12;
        async function classify(swatch) {
          const image = new Image();
          image.src = imagePath(swatch);
          try { await image.decode(); } catch { return; }
          context.drawImage(image,0,0,12,12);
          const pixels = context.getImageData(0,0,12,12).data;
          const totals = [0,0,0];
          for (let i=0; i<pixels.length; i+=4)
            for (let c=0; c<3; c++) totals[c] += pixels[i+c];
          const [r,g,b] = totals.map(value => value/144/255);
          const max = Math.max(r,g,b), min = Math.min(r,g,b), chroma = max-min;
          const light = (max+min)/2;
          const saturation = chroma ? chroma / (1-Math.abs(2*light-1)) : 0;
          const hue = (60*(max===r ? (g-b)/chroma : max===g ? 2+(b-r)/chroma : 4+(r-g)/chroma)+360)%360;
          const namedGreen = /\b(green|moss|emerald|avocado|olive|forest|sage|fern|basil|leaf|jade|pistachio)\b/i.test(swatch.color);
          const namedBlue = /\b(blue|navy|denim|indigo|pacific|sapphire|cobalt)\b/i.test(swatch.color);
          let color;
          if (namedGreen) color = 'Green';
          else if (namedBlue) color = 'Blue';
          else if (saturation < .12 || light < .10) color = light > .76 ? 'White' : 'Gray & black';
          else if (hue >= 175 && hue < 255) color = 'Blue';
          else if (hue >= 67 && hue < 175) color = 'Green';
          else if (hue >= 255 && hue < 345) color = 'Pink & purple';
          else if (hue >= 16 && hue < 67) color = saturation > .37 && light > .48 ? 'Yellow & orange' : light > .54 ? 'Beige' : 'Brown';
          else color = light > .63 ? 'Pink & purple' : 'Red';
          colorCache.set(swatch.file,color);
        }
        let classification;
        let generation = 0;
        async function render() {
          const current = ++generation;
          const color = colors.value;
          if (color !== 'All colors') {
            list.replaceChildren();
            status.textContent = 'Sorting swatches by color…';
            if (!classification) {
              let next = 0;
              classification = Promise.all(Array.from({length:12},async () => {
                while (next < swatches.length) await classify(swatches[next++]);
              }));
            }
            await classification;
          }
          if (current !== generation) return;
          if(filterInventory?.checked){
            if(inventoryLoading||inventoryError||!inventoryData){
              list.replaceChildren();status.textContent=inventoryLoading?'Checking available bolts…':'No availability result.';
              if(inventoryError)inventoryStatus.textContent=inventoryError;
              return;
            }
            updateAvailability();
          }
          const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
          const matches = swatches.filter(swatch => (color === 'All colors' || colorCache.get(swatch.file) === color) &&
            terms.every(term => `${swatch.pattern} ${swatch.color}`.toLowerCase().includes(term)) &&
            (!filterInventory?.checked||inventoryOptions.has(swatch.file)));
          list.replaceChildren();
          status.textContent = matches.length ? `${matches.length} swatches` : 'No matching swatches.';
          const families = new Map();
          for (const swatch of matches) {
            if (!families.has(swatch.pattern)) families.set(swatch.pattern,[]);
            families.get(swatch.pattern).push(swatch);
          }
          for (const [family, items] of [...families].sort(([a],[b]) => (isCarroll ? Number(b === 'Evolution') - Number(a === 'Evolution') : 0) || a.localeCompare(b))) {
            const group = document.createElement('details');
            const summary = document.createElement('summary');
            const example = items.find(s => /linen|natural|ivory|steam|oat|sand/i.test(s.color)) || items[0];
            const image = new Image();
            image.src = imagePath(example);
            image.alt = '';
            image.loading = 'lazy';
            summary.append(image,`${family} · ${items.length} ${items.length === 1 ? 'colorway' : 'colorways'}`);
            const grid = document.createElement('div');
            grid.className = 'txtur-swatch-grid';
            const populate = () => {
              if (group.open && !grid.childElementCount) grid.append(...items.map(card));
            };
            group.append(summary,grid);
            group.addEventListener('toggle',populate);
            group.open = families.size === 1 || color !== 'All colors' || Boolean(filterInventory?.checked);
            populate();
            list.append(group);
          }
        }
        if(multiple){
          dialog.querySelector('header button').textContent=`Done · ${multiple.count()} considering`;
          dialog.refreshChoices=()=>{dialog.querySelector('header button').textContent=`Done · ${multiple.count()} considering`;render();};
        }
        dialog.querySelector('header button').addEventListener('click',() => dialog.close());
        search.addEventListener('input',render);
        colors.addEventListener('change',render);
        document.body.append(dialog);
        dialogs[library] = dialog;
        render();
        dialog.showModal();
      } catch {
        swatchButton.textContent = 'Retry swatch library';
      } finally {
        swatchButton.disabled = false;
      }
    }
    swatchButton.addEventListener('click',()=>openLibrary(getLibrary()));
};
