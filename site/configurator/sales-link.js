(() => {
  const request = async (action, fields = {}) => {
    if (!window.TXTURSalesLink.proxy) throw Error('Sign in before opening shared projects.');
    return window.TXTURSalesLink.proxy({action, ...fields});
  };
  const incoming = new URLSearchParams(location.search).get('sales') || '';
  const label = opportunity => opportunity.projectId
    ? opportunity.projectId + ' · ' + opportunity.title : 'Lead · ' + opportunity.title;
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
      const search=el('input');search.type='search';search.placeholder='Customer name, email or phone';search.value=context.email||context.customer||'';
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
        for(const project of item.projects||[]) {
          results.append(button(label(project),()=>{chosen=project;dialog.close();}));
        }
        if(!item.projects?.length)results.append(el('p','No active projects. Start a new one below.'));
        createGroup.hidden=false;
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
      const create=button('Create project',async()=>{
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
      dialog.append(el('h2','Find a customer and project'),search,results,button('New customer and project',newCustomer),createGroup,status,button('Cancel',()=>dialog.close()));
      dialog.addEventListener('close',()=>{dialog.remove();if(chosen)resolve(chosen);else reject(Error('Project selection canceled.'));},{once:true});
      document.body.append(dialog);dialog.showModal();search.focus();if(search.value)lookup();
    });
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
      dialog.prepend(heading);dialog.append(status,save,cancel);
      dialog.addEventListener('close',()=>{dialog.remove();if(updated)resolve(updated);else reject(Error('Customer edit canceled.'));},{once:true});
      document.body.append(dialog);dialog.showModal();
    });
  }
  window.TXTURSalesLink={request,incoming,choose,label,displayCustomer,editCustomer};
})();
