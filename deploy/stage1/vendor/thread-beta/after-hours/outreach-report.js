(() => {
  const key='txtur-agent-outreach-report';
  const dialog=document.getElementById('outreach-report-dialog');
  const trigger=document.getElementById('open-outreach-report');
  const label=document.getElementById('outreach-report-label');
  const content=document.getElementById('outreach-report-content');
  let report;
  try {report=JSON.parse(localStorage.getItem(key));} catch {}
  const el=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text||''});
  const button=(title,run)=>Object.assign(el('button',title),{type:'button',onclick:run});
  function updateCard(){
    label.textContent=report?.title||'No outreach report added.';
    trigger.textContent=report?'Review report':'Add report';
  }
  function draw(edit=false){
    const actions=el('div');
    actions.className='workspace-actions';
    actions.append(button('Close',()=>dialog.close()));
    if(report&&!edit){
      actions.prepend(button('Replace report',()=>draw(true)));
      content.replaceChildren(el('h3',report.title),el('pre',report.text),actions);
      return;
    }
    const title=Object.assign(el('input'),{value:report?.title||'',maxLength:160});
    const body=Object.assign(el('textarea'),{value:report?.text||'',rows:12,maxLength:100000});
    const titleLabel=el('label','Report title'), bodyLabel=el('label','Paste your agent’s report');
    titleLabel.append(title);bodyLabel.append(body);
    const status=el('p');status.setAttribute('role','status');
    const save=button('Save report',()=>{
      if(!title.value.trim()||!body.value.trim()){status.textContent='Enter a title and the report text.';return;}
      const next={title:title.value.trim(),text:body.value.trim()};
      try{localStorage.setItem(key,JSON.stringify(next));}
      catch{status.textContent='This browser could not save the report.';return;}
      report=next;updateCard();draw();
    });
    save.className='primary-action';
    actions.prepend(save);
    content.replaceChildren(titleLabel,bodyLabel,status,actions);
  }
  trigger.onclick=()=>{draw();dialog.showModal();};
  updateCard();
})();
