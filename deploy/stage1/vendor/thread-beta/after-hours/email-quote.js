(() => {
  const spec = new URL(window.threadHosted?.spec || 'http://127.0.0.1:60445/configurator/staff-study.html');
  const el = (tag, text) => Object.assign(document.createElement(tag), {textContent:text || ''});
  function button(label, run) {
    const control = el('button', label);
    control.type = 'button';
    control.onclick = run;
    return control;
  }
  function labelled(label, input) {
    const wrap = el('label', label);
    wrap.append(input);
    return wrap;
  }
  window.TXTUREmailQuote = {
    async open({title, sender, address, url, messages, load, clean}) {
      const dialog = el('dialog');
      dialog.className = 'email-quote-dialog';
      dialog.setAttribute('aria-labelledby','email-quote-title');
      const heading = el('h2','Start quote in Spec');
      heading.id = 'email-quote-title';
      const status = el('p');
      status.setAttribute('role','status');
      const email = el('input');
      email.type = 'email'; email.required = true; email.maxLength = 200;
      const customer = el('input');
      customer.maxLength = 160;
      const identity = el('div');
      identity.className = 'email-quote-identity';
      identity.append(labelled('Customer name',customer),labelled('Customer email',email));
      const projects = el('fieldset');
      const projectList = el('div');
      projectList.className = 'email-quote-projects';
      projects.append(el('legend','Sales project'),projectList);
      const titleInput = el('input');
      titleInput.maxLength = 160; titleInput.value = title.slice(0,160);
      const titleLabel = labelled('New project name',titleInput);
      titleLabel.className = 'email-quote-new-project';
      const sources = el('fieldset');
      sources.append(el('legend','Emails to use'));
      const review = el('a','Review draft in Spec');
      review.target = '_blank'; review.rel = 'noopener noreferrer'; review.hidden = true;
      let choices = [], listedEmail = '', selectedProject = '', freshProject, lookup = 0, busy = false;
      const addressValue = () => email.value.trim().toLowerCase();
      function invalidate() {
        review.hidden = true; review.removeAttribute('href');
        prepare.hidden = false;
        status.textContent = '';
        refreshControls();
      }
      function refreshControls() {
        prepare.disabled = busy || !selectedProject || !choices.some(({check})=>check.checked);
      }
      email.addEventListener('input', () => {
        lookup++;
        selectedProject = ''; listedEmail = ''; freshProject = null;
        projectList.replaceChildren(el('p','Enter the customer email to see their projects.'));
        invalidate();
      });
      email.addEventListener('change',loadProjects);
      customer.addEventListener('input',invalidate);
      titleInput.addEventListener('input',()=>{freshProject=null;invalidate();});
      function projectRow(projectTitle, value, checked) {
        const radio = el('input');
        radio.type = 'radio'; radio.name = 'email-quote-project'; radio.value = value; radio.checked = checked;
        const label = el('label');
        label.append(radio,el('span',projectTitle));
        radio.addEventListener('change',()=>{
          selectedProject = value;
          titleLabel.hidden = value!=='new';
          invalidate();
        });
        return label;
      }
      let salesCandidates=new Map();
      async function loadProjects() {
        if (!email.validity.valid || listedEmail===addressValue()) return;
        const bridge = window.TXTURSalesLink;
        if (!bridge) {status.textContent='The local Sales link is unavailable.';return;}
        const version = ++lookup;
        const address = addressValue();
        projectList.replaceChildren(el('p','Loading projects…'));
        try {
          const {opportunities,customers} = await bridge.request('list',{email:address});
          const candidates=[...opportunities,...customers.flatMap(item=>item.leads||[])];
          salesCandidates=new Map(candidates.map(item=>[item.id,item]));
          if (!dialog.open || version!==lookup) return;
          listedEmail = address;
          selectedProject = candidates.length===1 ? candidates[0].id : candidates.length===0 ? 'new' : '';
          titleLabel.hidden = selectedProject!=='new';
          projectList.replaceChildren(...candidates.map(({title,id,salesId,projectId})=>projectRow('Sales ID '+salesId+' · '+title+(projectId?'':' · Develop lead'),id,id===selectedProject)),
            projectRow('Create a new project','new',selectedProject==='new'),titleLabel);
          refreshControls();
        } catch (error) {
          if (version!==lookup) return;
          projectList.replaceChildren(el('p',error.message),button('Retry project lookup',loadProjects));
        }
      }
      const prepare = button('Prepare draft',async()=>{
        if (busy || !email.reportValidity() || !selectedProject || listedEmail!==addressValue()) return;
        const address = addressValue();
        const newTitle = titleInput.value.trim();
        if (selectedProject==='new' && !newTitle) {status.textContent='Enter a name for the new project.';titleInput.focus();return;}
        const selected = choices.filter(({check})=>check.checked).map(({source})=>source);
        if (!selected.length) return;
        let id = selectedProject;
        busy = true;
        projects.disabled = sources.disabled = email.disabled = customer.disabled = true;
        refreshControls();
        status.textContent = 'Preparing the draft…';
        try {
          const bridge = window.TXTURSalesLink;
          if (id==='new') {
            freshProject ||= 'SALE-'+crypto.randomUUID();
            id = freshProject;
            await bridge.request('ensure',{id,kind:'project',email:address,title:newTitle,customer:customer.value.trim() || address});
          }
          const candidate=salesCandidates.get(id);
          if(candidate&&!candidate.projectId)await bridge.request('promote',{id,customerId:candidate.customerId});
          const {key} = await bridge.request('quoteStage',{id,title:title.slice(0,200),url:url || '',messages:selected});
          if (!dialog.open) return;
          const destination = new URL(spec);
          destination.hash = 'email-quote='+key;
          review.href = destination.href;
          review.hidden = false; prepare.hidden = true;
          status.textContent = 'Draft ready to review.';
          review.focus();
        } catch (error) {status.textContent=error.message;}
        finally {
          busy = false;
          projects.disabled = sources.disabled = email.disabled = customer.disabled = false;
          refreshControls();
        }
      });
      const footer = el('div');
      footer.className = 'email-quote-actions';
      footer.append(button('Close',()=>dialog.close()),prepare,review);
      dialog.append(heading,el('p',title),identity,projects,sources,status,footer);
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      document.body.append(dialog); dialog.showModal();
      projectList.append(el('p','Loading customer…'));
      refreshControls();
      function populate(rows) {
        const list = rows.slice(-12).filter(message=>clean(message));
        const latest = list.findLast(message=>!message.sent) || list.at(-1);
        email.value = latest?.senderAddress && !latest.sent ? latest.senderAddress : address || '';
        customer.value = (latest && !latest.sent ? latest.sender : sender || '').slice(0,160);
        choices = list.map((message,index)=>{
          const check = el('input');
          check.type = 'checkbox'; check.checked = message===latest;
          check.addEventListener('change',invalidate);
          const text = clean(message).slice(0,6000);
          const details = el('details');
          details.append(el('summary','Preview email'),el('p',text));
          const label = el('label');
          const date = Number.isFinite(Date.parse(message.at)) ? new Date(message.at).toLocaleString() : '';
          label.append(check,el('span',[message.sent?'You':message.sender || 'Email',date].filter(Boolean).join(' · ')));
          sources.append(label,details);
          return {check,source:{number:index+1,sender:(message.sent?'You':message.sender || '').slice(0,160),
            at:message.at || '',text}};
        });
        if (!choices.length) sources.append(el('p','No email text is available for this conversation.'));
        if (email.validity.valid) loadProjects();
        else projectList.replaceChildren(el('p','Enter the customer email to see their projects.'));
        refreshControls();
      }
      try {
        const rows = load ? await load() : messages;
        if (dialog.open) populate(rows.length ? rows : messages);
      } catch {
        if (dialog.open) {populate(messages);status.textContent='Using the email text already loaded in Thread.';}
      }
    }
  };
})();
