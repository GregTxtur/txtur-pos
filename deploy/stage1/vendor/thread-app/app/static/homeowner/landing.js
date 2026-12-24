(() => {
  const contextElement = document.getElementById('homeowner-context');
  const local = ['127.0.0.1','localhost'].includes(location.hostname);
  const root = document.querySelector('meta[name="txtur-api-root"]')?.content || '';
  const api = !local || contextElement.textContent.trim() || location.port === '60482' ? root : 'http://127.0.0.1:60482';
  const legacy = window.TXTUR_HOMEOWNER_FALLBACK;
  const candidate = new URLSearchParams(location.search).get('card') || (location.pathname.startsWith('/w/') ? location.pathname.split('/').at(-1) : '');
  const card = /^[a-f0-9]{64}$/.test(candidate) ? candidate : '';
  const form = document.getElementById('consultation');
  const section = document.getElementById('request');
  const status = document.getElementById('form-status');
  const submit = form.querySelector('button[type=submit]');
  const welcome = document.getElementById('welcome');
  const zipField = document.getElementById('zip-field');
  const address = document.querySelector('.optional-address');
  const city = document.getElementById('city-row');
  let context = null, contextRequest = null;
  async function getContext(){
    if(context) return context;
    if(contextElement.textContent.trim()){
      context=JSON.parse(contextElement.textContent);
      if(!local&&context.test)throw Error('Consultation requests are available in the local beta only.');
      return context;
    }
    contextRequest ||= (async()=>{
      try {
        const response=await fetch(api+'/api/homeowner/context?card='+encodeURIComponent(card),{referrerPolicy:'no-referrer',cache:'no-store'});
        if(!response.ok)throw Error('The consultation service is unavailable. Please try again.');
        const page=await response.json();
        if(!local&&page.test)throw Error('Consultation requests are available in the local beta only.');
        context=page;
      } catch(error) {
        if(local||!legacy?.endpoint)throw error;
        context={test:false,fallback:true};
      }
      return context;
    })().catch(error=>{contextRequest=null;throw error;});
    return contextRequest;
  }
  for(const button of document.querySelectorAll('[data-preference]')){
    button.addEventListener('click',()=>{
      const preference=button.dataset.preference;
      form.elements.preference.value=preference;
      const inhome=preference==='In-home';
      if(inhome) city.append(zipField);
      else address.before(zipField);
      document.getElementById('address-optional').hidden=inhome;
      for(const id of ['street','city','state']){
        const field=document.getElementById(id+'-field');
        const input=field.querySelector('input');
        const text=field.firstChild;
        text.textContent=id==='street'?'Street address'+(inhome?' *':''):id[0].toUpperCase()+id.slice(1)+(inhome?' *':'');
        input.required=inhome;
      }
      document.getElementById('form-description').textContent=preference==='Showroom'?'Let’s find a time for you to explore furniture and materials with our team.':preference==='Remote'?'Share your ideas with a TXTUR associate from wherever you are.':'Let us know where you’re furnishing. Our team will be in touch to plan a visit.';
      submit.textContent=preference==='Showroom'?'Request showroom visit':preference==='Remote'?'Request remote consultation':'Request in-home consultation';
      document.getElementById('address-fields').hidden=!inhome&&!document.getElementById('address-optional').open;
      for(const name of ['address','city','state'])form.elements[name].required=inhome;
      document.getElementById('form-title').textContent=preference==='Showroom'?'Plan your showroom visit':preference==='Remote'?'Request a remote consultation':'Request an in-home consultation';
      welcome.hidden=true;section.hidden=false;
      section.scrollIntoView({block:'start',behavior:'smooth'});
      form.elements.name.focus({preventScroll:true});
    });
  }
  document.getElementById('form-back').addEventListener('click',()=>{section.hidden=true;welcome.hidden=false;welcome.scrollIntoView({block:'start'});});
  document.getElementById('address-optional').addEventListener('toggle',event=>{if(form.elements.preference.value!=='In-home')document.getElementById('address-fields').hidden=!event.target.open;});
  form.addEventListener('change',event=>{if(event.target.name==='timing'){const preferred=event.target.value==='preferred';document.getElementById('preferred-time').hidden=!preferred;for(const name of ['preferredDate','preferredWindow'])form.elements[name].disabled=!preferred;}});
  for(const name of ['preferredDate','preferredWindow'])form.elements[name].disabled=true;
  function confirm(){
    location.assign(document.querySelector('[data-home]').href);
  }
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(submit.disabled)return;
    submit.disabled=true;status.textContent='Saving your request…';
    try {
      const data=Object.fromEntries(new FormData(form));
      if(!['Showroom','Remote','In-home'].includes(data.preference))throw Error('Choose a consultation type.');
      const page=await getContext();
      if(page.fallback){
        const details=[['Consultation type',data.preference],['ZIP',data.zip],['Street address',data.address],
          ['City',data.city],['State',data.state],['Project scope',data.scope],
          ['Timing',data.timing],['Preferred date',data.preferredDate],['Preferred window',data.preferredWindow],
          ['Note',data.shopping],['Postcard reference',card]];
        const payload={form:'homeowner',name:data.name,email:data.email,interest:data.preference+' consultation',
          page:location.origin+location.pathname,postcard_reference:card,preference:data.preference,
          zip:data.zip,address:data.address,city:data.city,state:data.state,scope:data.scope,
          timing:data.timing,preferredDate:data.preferredDate,preferredWindow:data.preferredWindow,shopping:(data.shopping||'').slice(0,500),shopping_tail:(data.shopping||'').slice(500),
          message:details.filter(([,value])=>value).map(([label,value])=>label+': '+value).join('\n')};
        const response=await fetch(legacy.endpoint,{method:'POST',headers:{'Content-Type':'application/json','X-Website-Token':legacy.token||''},body:JSON.stringify(payload),referrerPolicy:'no-referrer'});
        const result=await response.json();
        if(!response.ok||!result.ok)throw Error('Your request could not be saved. Please try again.');
        confirm();return;
      }
      const response=await fetch(api+'/api/homeowner/request',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,ticket:page.ticket}),referrerPolicy:'no-referrer'});
      const result=await response.json();
      if(!response.ok||!result.saved){
        if(response.status===400 && typeof result.detail==='string' && result.detail.startsWith('Refresh the page')){
          context=null;contextRequest=null;contextElement.textContent='';
          throw Error('Your session expired. Try sending again; your details are still here.');
        }
        throw Error(typeof result.detail==='string'?result.detail:'Your request could not be saved. Please try again.');
      }
      status.textContent='';confirm(result);
    }catch(error){status.textContent=error.message||'Your request could not be saved. Please try again.';}
    finally{submit.disabled=false;}
  });
  getContext().then(page=>{document.querySelector('.beta-note').hidden=!page.test;submit.disabled=false;}).catch(error=>{submit.disabled=true;status.textContent=error.message;});
})();
