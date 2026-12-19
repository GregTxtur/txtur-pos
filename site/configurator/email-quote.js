(() => {
  const numbers = {one:1,two:2,three:3,four:4,five:5,six:6,seven:7,eight:8,nine:9,ten:10};
  const legWoods = {'Walnut':['walnut'], 'White Oak':['white oak','oak'], 'German Beech':['german beech','beech']};
  function normalize(text) {
    return String(text || '').toLowerCase().replace(/[‐‑‒–—−-]/g,' ')
      .replace(/\b(one|two|three|four|five|six|seven|eight|nine|ten)\s+(?=foot\b|feet\b|ft\b)/g, (_,word)=>numbers[word]+' ')
      .replace(/(\d+)\s*(?:′|'|\b(?:foot|feet|ft)\b)/g, '$1 ft ')
      .replace(/(\d+)\s*(?:″|"|\b(?:inches|inch)\b)/g, '$1 in ')
      .replace(/[^a-z0-9]+/g,' ').trim();
  }
  function hasOption(text, label) {
    const padded=' '+text.trim()+' ';
    const needle=' '+label+' ';
    for (let at=padded.indexOf(needle);at!==-1;at=padded.indexOf(needle,at+1)) {
      const before=padded.slice(0,at);
      if (!/\b(?:not|no|skip|exclude|instead of|rather than)(?:\s+(?:the|a|an|in|with))*\s*$/.test(before)) return true;
    }
    return false;
  }
  function readOptions(parts,products,swatches) {
    const options={};
    let material='';
    if (products.every(product=>product.fabric)) {
      const matches=swatches.filter(sample=>parts.some(text=>
        !/\b(?:both|all|respectively)\b/.test(text) && hasOption(text,sample.label)));
      if (matches.length===1) {
        const swatch=matches[0];
        options.material=swatch.material;
        options[swatch.key]=swatch.file;
        material=swatch.pattern+' · '+swatch.color;
      }
    }
    if (products.every(product=>product.legs)) {
      const woods=Object.entries(legWoods).filter(([,labels])=>parts.some(text=>
        /\blegs?\b/.test(text) && labels.some(label=>hasOption(text,label))));
      if (woods.length===1) options.legWood=woods[0][0];
    }
    if (products.every(product=>product.inserts)) {
      const spring=parts.some(text=>hasOption(text,'spring core'));
      const foam=parts.some(text=>hasOption(text,'high tech foam') || hasOption(text,'foam insert') || text.trim()==='foam');
      if (spring!==foam) options.insert=spring?'spring':'foam';
    }
    const [product]=products;
    if (products.length===1) {
      if ((product.chaiseDeep || product.variants?.some(build=>build.deepSku)) &&
          parts.some(text=>['deep seat','deep seating','deep depth'].some(label=>hasOption(text,label)))) options.depth='deep';
      const orientations=[...new Set(product.variants?.map(build=>build.orientation).filter(Boolean))];
      const requested=orientations.filter(value=>parts.some(text=>hasOption(text,normalize(value))));
      if (requested.length===1) options.orientation=requested[0];
    }
    return {options,material};
  }
  // Ignore repeated histories; still keep the original text in Source emails.
  function requestText(value) {
    const lines=String(value || '').replace(/\r\n?/g,'\n').split('\n');
    const current=[];
    for (const [index,line] of lines.entries()) {
      if (/^\s*(?:-{2,}\s*(?:original|forwarded) message\s*-{2,}|begin forwarded message:|on .+ wrote:)\s*$/i.test(line)) break;
      if (/^\s*from:[^\n]+$/i.test(line) && /^\s*(?:sent|date|to|subject):/i.test(lines.slice(index+1,index+4).join('\n'))) break;
      if (!/^\s*>/.test(line)) current.push(line);
    }
    return current.join('\n');
  }
  const revision = /\b(?:instead|actually|scratch that|change (?:it|that|the quantity|the order)|make (?:it|that) (?:\d+|one|two|three|four|five|six|seven|eight|nine|ten)|(?:remove|cancel|drop|skip|exclude|no longer need)\b|\bnot\s+\d+)/i;
  function matchDraft(draft,catalog,matrix,artwork,swatches) {
    const samples=swatches.map(swatch=>({...swatch,label:normalize(swatch.pattern+' '+swatch.color)}));
    const byRoute = new Map(Object.entries(artwork).flatMap(([key,entry])=>
      (entry.routes || []).map(route=>[route,key])));
    const products = Object.values(catalog).flatMap(item=>{
      const slug = item.path.split('/').filter(Boolean).at(-1);
      const key = [item.config,byRoute.get(item.path),slug,slug?.replace(/-standard$/,'')]
        .find(config=>matrix[config]);
      const product = matrix[key];
      if (!product || product.shopHidden) return [];
      const full = [...new Set([normalize(item.title),normalize(product.title)].filter(Boolean))];
      const names = new Set();
      const exact = new Set(full);
      for (const name of full) {
        const dimensions = name.match(/^(\d+ (?:ft|in)) (.+)$/);
        const base = dimensions?.[2] || name;
        const plural = label=>label+(/(?:ch|sh|s|x)$/.test(label)?'es':'s');
        names.add(base);
        names.add(plural(base));
        exact.add(plural(name));
        if (!dimensions) continue;
        const [,size,productName] = dimensions;
        const groupNames = String(item.family || '').split('/').map(normalize);
        const family = groupNames.find(group=>group && productName.startsWith(group+' ')) ||
          productName.replace(/ (?:studio sofa|sofa|loveseat|sectional|lounge chair|chair|ottoman)$/,'');
        exact.add(productName+' '+size);
        if (family!==productName) {
          exact.add(size+' '+family);
          exact.add(family+' '+size);
        }
      }
      return [{...item,product,full,exact,names:[...new Set([...exact,...names])]}];
    });
    const proposals = [];
    const messages=draft.messages.map(message=>({...message,text:requestText(message.text)}))
      .sort((a,b)=>a.number-b.number);
    const latestRevision=messages.findLast(message=>revision.test(message.text));
    for (const message of messages) {
      let precedingItem=null;
      for (const part of message.text.replace(/\b(ft|in)\.(?=\s)/gi,'$1').split(/[\n;]+|[.!?](?=\s|$)/)) {
        const text = ' '+normalize(part)+' ';
        if (!text.trim()) continue;
        const mentions = [];
        for (const item of products) {
          const variants = [...(item.product.variants || []),...(item.product.tableVariants || [])];
          const labels = item.names.map(label=>({label,exact:item.exact.has(label)}));
          for (const build of variants) {
            for (const [sku,depth] of [[build.sku,'standard'],[build.deepSku,'deep']]) {
              if (sku) labels.push({label:normalize(sku),exact:true,sku,build,depth});
            }
          }
          for (const candidate of labels) {
            for (let at=text.indexOf(' '+candidate.label+' ');at!==-1;
              at=text.indexOf(' '+candidate.label+' ',at+candidate.label.length+1)) {
              mentions.push({...candidate,item,at,end:at+candidate.label.length+1});
            }
          }
        }
        mentions.sort((a,b)=>a.at-b.at||b.end-a.end);
        const groups = [];
        for (const match of mentions) {
          const previous = groups.at(-1);
          if (previous && previous[0].end>match.at) {
            if (previous[0].at===match.at && previous[0].end===match.end) previous.push(match);
          } else groups.push([match]);
        }
        if (!groups.length) {
          if (precedingItem) {
            const {options}=readOptions([text],precedingItem.products,samples);
            if (Object.keys(options).length) {
              precedingItem.parts.push(text);
              precedingItem.excerpt+=' · '+part.trim();
            } else precedingItem=null;
          }
          continue;
        }
        const rows = groups.flatMap((group,index)=>{
          const first = group[0];
          const from = groups[index-1]?.[0].end || 0;
          const to = groups[index+1]?.[0].at || text.length;
          const before = text.slice(from,first.at).trim();
          const after = text.slice(first.end,to);
          if (/\b(?:not(?:\s+(?:order|buy|quote|include|add|want|go with))?|no|skip|exclude|remove|rather than|instead of)\s*(?:(?:the|a|an|any|another)\s*)?$/.test(before)) return [];
          const qtyText = before.replace(/\s+sku$/,'')
            .match(/(?:^| )(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten)(?: x)?$/)?.[1] ||
            after.match(/^\s+x\s*(\d{1,3})\b/)?.[1];
          const quantity = qtyText===undefined ? null : numbers[qtyText] ?? Number(qtyText);
          if (quantity===0) return [];
          const exact = group.filter(match=>match.exact);
          const size = after.match(/^(?:\s+(?:at|in|the|size))*\s+(\d+ (?:ft|in))\b/)?.[1];
          const sized = size ? group.filter(match=>match.item.full.some(name=>name.startsWith(size+' '))) : [];
          const candidates = exact.length?exact:sized.length?sized:group;
          const choices = [...new Map(candidates.map(match=>[match.item.path,match])).values()];
          const selected = choices.length===1 ? choices[0] : null;
          const options = {};
          if (selected?.sku) {
            const build = selected.build;
            for (const key of ['layout','orientation','wood']) if (build[key] && build[key]!=='N/A') options[key]=build[key];
            if (selected.depth==='deep') options.depth='deep';
            if (build.size) options.top=build.size;
            if (build.leg) options.tableLeg=build.leg;
          }
          return [{
            title:selected?.item.title || choices[0].label,
            path:selected?.item.path,sku:selected?.sku, choices:choices.map(({item})=>({path:item.path,title:item.title})),
            quantity, hold: Boolean(latestRevision && (latestRevision.number>message.number ||
              (latestRevision.number===message.number && revision.test(normalize(part))))) ||
              /\b(?:or|either|maybe)\b/.test(text),
            options,parts:[groups.length===1?text:after],products:choices.map(({item})=>item.product),
            review:!selected || groups.length>1 || /\b(?:or|instead|not|either|maybe|rather|remove|cancel|deliver|custom)\b/.test(text),
            source:message.number, excerpt:part.trim()
          }];
        });
        const skuPaths = new Set(rows.filter(row=>row.sku).map(row=>row.path));
        const order=rows.filter(row=>row.sku || !skuPaths.has(row.path));
        proposals.push(...order);
        precedingItem=order.length===1 && order[0].path ? order[0] : null;
      }
    }
    const resolved=proposals.map(({products,parts,...row})=>{
      const details=readOptions(parts,products,samples);
      const needsSwatch=!details.material && products.every(product=>product.fabric);
      const conflicts=Object.keys(row.options).some(key=>key in details.options && row.options[key]!==details.options[key]);
      return {...row,options:{...details.options,...row.options},material:details.material,needsSwatch,
        hold:row.hold || conflicts || row.quantity===null,review:row.review || needsSwatch};
    });
    return resolved.filter((row,index)=>resolved.findLastIndex(other=>
      other.path===row.path && other.title===row.title && other.quantity===row.quantity &&
      JSON.stringify(other.options)===JSON.stringify(row.options))===index).map((row,index)=>({...row,id:String(index+1)}));
  }
  if (typeof module === 'object' && module.exports) { module.exports={matchDraft}; return; }

  const storageKey = 'txtur-spec-email-quote';
  const matcherVersion = 3;
  const params = new URLSearchParams(location.search);
  const base = '/configurator/staff-study.html';
  const token = new URLSearchParams(location.hash.slice(1)).get('email-quote');
  let stored;
  let ready=false;
  try { stored=JSON.parse(sessionStorage.getItem(storageKey)); } catch {}
  const save = record => {
    sessionStorage.setItem(storageKey,JSON.stringify(record));
    stored=record;
  };
  async function readHandoff() {
    if (token===null) return;
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw Error('Open a fresh quote link from Thread.');
    const {draft}=await window.TXTURSalesLink.request('quoteRead',{key:token});
    save({...draft,added:[]});
    history.replaceState(null,'',base+'?emailQuote=1');
  }
  const active = token!==null || params.has('emailQuote');
  const el = (tag,text) => Object.assign(document.createElement(tag),{textContent:text||''});
  const back = () => Object.assign(el('a','Back to email quote'),{href:base+'?emailQuote=1'});
  const json = async file => {
    const response=await fetch('/configurator/'+file);
    if (!response.ok) throw Error('Spec could not load its catalog. Refresh to try again.');
    return response.json();
  };
  window.TXTUREmailQuote = {
    get active() { return active; },
    selection(path) {
      const row=active && ready && stored?.rows?.find(row=>!row.hold && row.id===params.get('emailQuoteItem') && row.path===path);
      return row && !stored.added.includes(row.id) ? row : null;
    },
    added(path) {
      const row=this.selection(path);
      if (row) save({...stored,added:[...stored.added,row.id]});
    },
    async mount(catalog,matrix,artwork) {
      if (!active) return;
      if (!window.TXTURStaffAuthenticated) {
        await new Promise(resolve=>document.addEventListener('txtur:staff-authenticated',resolve,{once:true}));
      }
      const panel=el('section');
      panel.className='staff-email-quote';
      const status=el('p');
      status.setAttribute('role','status');
      const main=document.querySelector('.staff-main');
      main.prepend(panel);
      const productPage=params.has('product');
      if (productPage) panel.append(back(),status);
      else panel.append(el('h1','Quote from email'),status);
      document.querySelector('[data-catalog]').hidden=true;
      try {
        status.textContent='Loading email quote…';
        await readHandoff();
        if (!stored) throw Error('Open the email again in Thread to start this quote.');
        if (!productPage) status.before(el('p',stored.title));
        const opportunity=productPage ? await window.TXTURCart.emailQuoteCustomer(stored.opportunity) :
          (await window.TXTURSalesLink.request('get',{id:stored.opportunity})).opportunity;
        ready=true;
        status.textContent=opportunity.customer+' · '+opportunity.email+' · '+opportunity.title;
        if (productPage) {
          const line=this.selection(params.get('product'));
          if (!line) { status.textContent='Return to the email quote to choose an item.'; return false; }
          panel.append(el('p','Email '+line.source+' · '+line.excerpt));
          return true;
        }
        if (!stored.rows?.length || (stored.matcherVersion!==matcherVersion && !stored.added.length)) {
          if (!Object.keys(matrix).length) throw Error('Spec could not load the product catalog. Try again.');
          const libraries=[
            ['swatches.json','fabricSwatch','crypton'],['burch-swatches.json','burchSwatch','crypton'],
            ['leathers.json','leatherSwatch','leather'],['carroll-swatches.json','carrollSwatch','leather']
          ];
          const swatches=(await Promise.all(libraries.map(async ([file,key,material])=>
            (await json(file)).map(sample=>({...sample,key,material}))))).flat();
          save({...stored,matcherVersion,rows:matchDraft(stored,catalog,matrix,artwork,swatches)});
        }
        const items=el('section');
        items.append(el('h2','Suggested items'));
        if (!stored.rows.length) items.append(el('p','No catalog match found. Review the email and add items from the catalog.'));
        if (stored.messages.map(message=>requestText(message.text)).some(text=>revision.test(text))) {
          items.append(el('p','A selected email may revise the request. Check the latest wording before adding items.'));
        }
        for (const row of stored.rows) {
          const article=el('article');
          const {legWood,insert}=row.options;
          const seatFeel={spring:'Spring Core',foam:'High-Tech Foam'}[insert];
          article.append(el('h3',row.title),el('p',[row.quantity===null?'Quantity not stated':'Qty '+row.quantity,row.material,legWood&&legWood+' legs',seatFeel,row.sku].filter(Boolean).join(' · ')));
          article.append(el('p','Email '+row.source+' · '+row.excerpt));
          if (row.needsSwatch) article.append(el('p','Confirm the exact upholstery swatch in Spec.'));
          else if (row.review) article.append(el('p','Review the requested product and options.'));
          if (stored.added.includes(row.id)) article.append(el('strong','Added to cart'));
          else if (row.hold) article.append(el('p','Needs manual review. Confirm the request against the source emails before adding this item from the catalog.'));
          else for (const choice of row.choices) {
            const link=el('a',row.choices.length===1?'Review in configurator':choice.title);
            const url=new URL(base,location.origin);
            url.search=new URLSearchParams({emailQuote:'1',emailQuoteItem:row.id,product:choice.path});
            link.href=url.href;
            link.addEventListener('click',()=>{
              if (row.path!==choice.path) save({...stored,rows:stored.rows.map(item=>
                item.id===row.id?{...item,path:choice.path}:item)});
            });
            article.append(link);
          }
          items.append(article);
        }
        const source=el('details');
        source.append(el('summary','Source emails'));
        for (const message of stored.messages) {
          source.append(el('h3','Email '+message.number+' · '+message.sender),el('pre',message.text));
        }
        try {
          const url=new URL(stored.url);
          if (url.protocol==='https:' && ['outlook.office.com','outlook.office365.com'].includes(url.hostname)) {
            const link=el('a','Open source in Outlook');
            link.href=url.href;link.target='_blank';link.rel='noopener'; source.append(link);
          }
        } catch {}
        const browse=el('a','Browse catalog');
        browse.href=base;
        const review=el('button','Review Sale');
        review.type='button'; review.onclick=()=>document.querySelector('[data-staff-review]')?.click();
        panel.append(items,source,browse);
        if (stored.added.length) panel.append(review);
      } catch (error) {
        status.textContent=error.message;
        const retry=el('button','Try again');
        retry.type='button';retry.onclick=()=>location.reload();
        const catalogLink=el('a','Return to Spec');
        catalogLink.href=base;panel.append(retry,catalogLink);
        return false;
      }
      return true;
    }
  };
})();
