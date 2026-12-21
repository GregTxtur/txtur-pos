(() => {
  const request = async (action, fields = {}) => {
    if (!window.TXTURSalesLink.proxy) throw Error('Sign in before opening shared projects.');
    return window.TXTURSalesLink.proxy({action, ...fields});
  };
  const incoming = new URLSearchParams(location.search).get('sales') || '';
  const label = opportunity => 'Sales ID '+opportunity.salesId+' · '+opportunity.title;
  const displayCustomer = opportunity => ({
    name: opportunity.customer, email: opportunity.email, phone: opportunity.phone,
    ...(opportunity.shopifyId && {shopifyId: opportunity.shopifyId}),
  });
  async function choose(context = {}) {
    return new Promise((resolve, reject) => {
      const dialog = document.createElement('dialog');
      dialog.className = 'txtur-sales-picker';
      dialog.setAttribute('aria-label', 'Choose project');
      const el = (tag, text) => {const node=document.createElement(tag); if(text)node.textContent=text;return node;};
      const button = (name, action) => {
        const node=el('button',name);node.type='button';node.onclick=action;return node;
      };
      const field = (title,type,value='') => {
        const wrap=el('label',title),input=el('input');input.type=type;input.value=value;wrap.append(input);
        return [wrap,input];
      };
      const search=el('input');search.type='search';search.placeholder='Customer, Sales ID or title';search.value=context.email||context.customer||'';
      const results=el('div');const status=el('p');status.setAttribute('role','status');
      let chosen, selection, requestNumber=0;
      const operationId='SALE-'+crypto.randomUUID();
      const [nameWrap,name]=field('Customer name','text',context.customer);
      const [emailWrap,email]=field('Email','email',context.email);
      const [phoneWrap,phone]=field('Phone','tel',context.phone);
      const [titleWrap,title]=field('New project name','text',context.title||'');
      const createGroup=el('section');
      function chooseCustomer(item) {
        selection=item;
        name.value=item.name;email.value=item.email;phone.value=item.phone;
        name.readOnly=email.readOnly=phone.readOnly=true;
        results.replaceChildren(el('p',item.name+' · '+(item.email||item.phone)));
        if(item.projects?.length)results.append(el('h3','Continue an existing project'));
        for(const project of item.projects||[]) {
          results.append(button(label(project),()=>{chosen=project;dialog.close();}));
        }
        if(item.leads?.length)results.append(el('h3','Develop an existing lead'));
        for(const lead of item.leads||[]) {
          results.append(button(label(lead),async event=>{
            if(context.deferPromotion){chosen=lead;dialog.close();return;}
            const title=window.prompt('Project title',lead.title);
            if(title===null)return;
            if(!title.trim()){status.textContent='Enter a project title.';return;}
            const control=event.currentTarget;control.disabled=true;
            try {
              const {opportunity}=await request('promote',{id:lead.id,customerId:item.id,
                ...(title.trim()!==lead.title&&{title:title.trim(),version:lead.version})});
              chosen=opportunity;dialog.close();
            } catch(error){status.textContent=error.message;control.disabled=false;}
          }));
        }
        if(!item.projects?.length&&!item.leads?.length)results.append(el('p','No active sales records.'));
        if(item.archived?.length){
          const archive=el('details');
          archive.append(el('summary','Archived sales records'));
          for(const record of item.archived)archive.append(el('p',label(record)+' · '+record.archivedStatus));
          results.append(archive);
        }
        createGroup.hidden=Boolean(context.existingOnly);
      }
      function newCustomer() {
        selection=undefined;name.readOnly=email.readOnly=phone.readOnly=false;
        name.value=context.customer||'';email.value=context.email||'';phone.value=context.phone||'';
        createGroup.hidden=false;results.replaceChildren(el('p','Enter the new customer and project details.'));
      }
      async function lookup() {
        const number=++requestNumber;
        try {
          const query=search.value.trim();
          if(query.length<2){results.replaceChildren(el('p','Enter at least two characters.'));return;}
          const {customers}=await request('search',{query});
          if(number!==requestNumber)return;
          results.replaceChildren();
          for(const item of customers)results.append(button([item.name,item.email||item.phone].filter(Boolean).join(' · '),()=>chooseCustomer(item)));
          if(!customers.length)results.append(el('p','No matching customer. Create one below.'));
        }catch(error){if(number===requestNumber)status.textContent=error.message;}
      }
      let debounce;
      search.oninput=()=>{clearTimeout(debounce);debounce=setTimeout(lookup,180);};
      const create=button('Start a new project',async()=>{
        if(!title.value.trim()||!name.value.trim()||!email.value.trim()&&!phone.value.trim()){
          status.textContent='Enter a customer name, contact information and project name.';return;
        }
        create.disabled=true;
        try{
          const {opportunity}=await request('create',{kind:'project',id:operationId,
            ...(selection&&{customerId:selection.id}),customer:name.value.trim(),email:email.value.trim(),
            phone:phone.value.trim(),title:title.value.trim(),shopifyId:context.shopifyId||''});
          chosen=opportunity;dialog.close();
        }catch(error){status.textContent=error.message;create.disabled=false;}
      });
      createGroup.append(nameWrap,emailWrap,phoneWrap,titleWrap,create);
      createGroup.hidden=true;
      dialog.append(el('h2','Find a customer and project'),search,results);
      if(!context.existingOnly)dialog.append(button('New customer and project',newCustomer),createGroup);
      dialog.append(status,button('Cancel',()=>dialog.close()));
      dialog.addEventListener('close',()=>{dialog.remove();if(chosen)resolve(chosen);else reject(Error('Project selection canceled.'));},{once:true});
      document.body.append(dialog);dialog.showModal();search.focus();if(search.value)lookup();
    });
  }
  function customerHistoryPanel(customerId) {
    const section = document.createElement('details');
    section.className = 'shared-customer-history';
    const summary = document.createElement('summary');
    summary.textContent = 'Customer revision history';
    const list = document.createElement('div');
    const status = document.createElement('p');
    status.setAttribute('role','status');
    const more = document.createElement('button');
    more.type='button';more.textContent='Load older revisions';more.hidden=true;
    const names={name:'Customer name',email:'Email',phone:'Phone'};
    let next=null, loaded=false, busy=false;
    function text(tag,content) {
      const el=document.createElement(tag);el.textContent=content;return el;
    }
    async function load(older=false) {
      if(busy||older&&next===null)return;
      busy=true;more.disabled=true;status.textContent='Loading revisions…';
      try {
        const data=await request('customerHistory',{customerId,...(older&&{beforeVersion:next})});
        if(!older)list.replaceChildren();
        for(const revision of data.revisions){
          const entry=document.createElement('article');
          entry.className='shared-project-event';
          const date=new Date(revision.occurred);
          entry.append(text('strong','Revision '+revision.version),
            text('small',[revision.associate,revision.app,date.toLocaleString()].join(' · ')));
          for(const change of revision.changes){
            const field=document.createElement('div');
            field.append(text('strong',names[change.field]||change.field),
              text('p','Previous: '+(change.before||'—')),
              text('p','New: '+(change.after||'—')));
            entry.append(field);
          }
          list.append(entry);
        }
        if(!older&&!data.revisions.length)list.append(text('p','No customer revisions recorded yet.'));
        next=data.nextBeforeVersion;more.hidden=next===null;loaded=true;status.textContent='';
      }catch(error){status.textContent=error.message;}
      finally{busy=false;more.disabled=false;}
    }
    section.addEventListener('toggle',()=>{if(section.open&&!loaded)load();});
    more.onclick=()=>load(true);
    section.append(summary,list,status,more);
    return section;
  }
  async function editCustomer(opportunity) {
    return new Promise((resolve,reject)=>{
      const dialog=document.createElement('dialog');dialog.className='txtur-sales-picker';
      const heading=document.createElement('h2');heading.textContent='Edit shared customer';
      const fields={};
      for(const [key,title] of [['customer','Customer name'],['email','Email'],['phone','Phone']]){
        const label=document.createElement('label');label.textContent=title;
        const input=document.createElement('input');input.type=key==='email'?'email':key==='phone'?'tel':'text';
        input.value=opportunity[key]||'';fields[key]=input;label.append(input);dialog.append(label);
      }
      const status=document.createElement('p');status.setAttribute('role','status');
      const save=document.createElement('button');save.type='button';save.textContent='Save shared details';
      const cancel=document.createElement('button');cancel.type='button';cancel.textContent='Cancel';
      let updated;
      save.onclick=async()=>{save.disabled=true;try{
        const data=await request('updateCustomer',{id:opportunity.id,version:opportunity.customerVersion,
          ...Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value.trim()]))});
        updated=data.opportunity;dialog.close();
      }catch(error){status.textContent=error.message;save.disabled=false;}};
      cancel.onclick=()=>dialog.close();
      dialog.prepend(heading);dialog.append(customerHistoryPanel(opportunity.customerId),status,save,cancel);
      dialog.addEventListener('close',()=>{dialog.remove();if(updated)resolve(updated);else reject(Error('Customer edit canceled.'));},{once:true});
      document.body.append(dialog);dialog.showModal();
    });
  }
  window.TXTURSalesLink={request,incoming,choose,label,displayCustomer,editCustomer,customerHistoryPanel};
})();
