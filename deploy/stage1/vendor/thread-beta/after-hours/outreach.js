(() => {
  const reports = [
    {id:'today', label:'Today · Morning review', brief:'Three sample B2B applicants are ready for review. Check recipient fit and personalize each draft before release.', applicants:[
      {id:'alder', name:'Alderline Studio', contact:'Maya', type:'Interior designer', context:'A residential design studio requesting trade pricing and upholstery samples.'},
      {id:'grove', name:'Grovewell Hospitality', contact:'Sam', type:'Hospitality', context:'A boutique hotel operator sourcing seating for a lobby renovation.'},
      {id:'field', name:'Fieldward Furnishings', contact:'Jordan', type:'Retail partner', context:'An independent store looking for a small initial collection.'}
    ]},
    {id:'previous', label:'Previous weekday · Morning review', brief:'Two sample applications were reviewed in this fictional report.', applicants:[
      {id:'mere', name:'Mere & Pine', contact:'Casey', type:'Interior designer', context:'A design practice asking about COM and lead times.'},
      {id:'haven', name:'Haven House Market', contact:'Avery', type:'Retail partner', context:'A showroom evaluating floor samples.'}
    ]}
  ];
  const defaults = {
    'Interior designer':'Hi {{first_name}},\n\nThanks for reaching out to TXTUR on behalf of {{company}}. I’d be happy to share our trade program and help narrow down upholstery samples for your current project.\n\nWhat pieces are you sourcing, and when do you need them?',
    'Hospitality':'Hi {{first_name}},\n\nThanks for telling us about {{company}}. We can help review seating, finishes, and production timing. Could you send your quantities, installation window, and any performance requirements?',
    'Retail partner':'Hi {{first_name}},\n\nThanks for introducing {{company}}. I’d love to hear more about your showroom and the pieces you’re considering so we can suggest a starting assortment.'
  };
  const key='txtur-comms-outreach-demo';
  let data={decisions:{},templates:{}};
  try {data={...data,...JSON.parse(localStorage.getItem(key))};} catch {}
  const byId=id=>document.getElementById(id);
  const create=(tag,text,cls)=>{const node=document.createElement(tag);if(text)node.textContent=text;if(cls)node.className=cls;return node;};
  const button=(text,action,cls)=>{const node=create('button',text,cls);node.type='button';node.onclick=action;return node;};
  let tab='Today', historical=reports[1].id, templateType=Object.keys(defaults)[0];
  const status=message=>byId('outreach-status').textContent=message;
  const persist=()=>localStorage.setItem(key,JSON.stringify(data));
  const decision=applicant=>data.decisions[applicant.id]||'Needs review';
  const personalized=applicant=>(data.templates[applicant.type]??defaults[applicant.type])
    .replaceAll('{{first_name}}',()=>applicant.contact).replaceAll('{{company}}',()=>applicant.name);
  const reportCount=()=>reports[0].applicants.filter(applicant=>decision(applicant)==='Needs review').length;
  function render(){
    const content=byId('outreach-content');
    status('');
    byId('outreach-count').textContent=reportCount()+' awaiting review';
    byId('outreach-tabs').replaceChildren(...['Today','Report history','Templates'].map(name=>{
      const control=button(name,()=>{tab=name;render();});control.setAttribute('aria-pressed',String(name===tab));return control;
    }));
    content.replaceChildren();
    if(tab==='Templates'){
      const types=create('div',null,'tools');
      types.append(...Object.keys(defaults).map(type=>button(type,()=>{templateType=type;render();})));
      const label=create('label',templateType);
      const draft=create('textarea');draft.rows=9;draft.value=data.templates[templateType]??defaults[templateType];
      label.append(draft);
      const variables=create('div',null,'template-variables');
      variables.append(create('span','Available fields'),create('code','{{first_name}}'),create('code','{{company}}'));
      content.append(types,label,variables,button('Save template',()=>{
        if(!draft.value.trim()){status('Enter a template before saving.');return;}
        data.templates[templateType]=draft.value;persist();status('Template saved in this browser.');
      },'primary-action'));
      return;
    }
    const report=tab==='Today'?reports[0]:reports.find(record=>record.id===historical);
    if(tab==='Report history'){
      const label=create('label','Past reports');
      const choices=create('select');
      for(const record of reports.slice(1)){const opt=create('option',record.label);opt.value=record.id;choices.append(opt);}
      choices.value=historical;choices.onchange=()=>{historical=choices.value;render();};label.append(choices);content.append(label);
    }
    content.append(create('h3',report.label),create('p',report.brief,'outreach-brief'));
    for(const applicant of report.applicants){
      const article=create('article',null,'applicant');
      const state=tab==='Today'?decision(applicant):'Reviewed · Sample';
      article.append(create('h4',applicant.name),create('small',applicant.type+' · '+state),create('p',applicant.context));
      const disclosure=create('details');disclosure.append(create('summary','Preview draft'),create('blockquote',personalized(applicant)));article.append(disclosure);
      if(tab==='Today'&&state!=='Released (demo)'){
        const actions=create('div',null,'tools');
        for(const [label,next] of (state==='Approved'?[['Release (demo)','Released (demo)'],['Return to review','Needs review']]:[['Approve draft','Approved'],['Hold','On hold']])){
          actions.append(button(label,()=>{data.decisions[applicant.id]=next;persist();render();status(next==='Released (demo)'?'Demo release recorded. No message was sent.':applicant.name+' · '+next);},label.startsWith('Approve')?'primary-action':''));
        }
        article.append(actions);
      }
      content.append(article);
    }
  }
  byId('open-outreach').onclick=()=>{
    document.querySelector('main').hidden=true;byId('outreach').hidden=false;
    tab='Today';render();byId('exit-outreach').focus();
  };
  byId('exit-outreach').onclick=()=>{
    document.querySelector('main').hidden=false;byId('outreach').hidden=true;
    if(typeof updateCategoryIndex==='function')updateCategoryIndex();
    byId('open-outreach').focus();
  };
  render();
})();
