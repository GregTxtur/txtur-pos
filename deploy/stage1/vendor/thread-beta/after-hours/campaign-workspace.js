(function(){
  function create({element,button,postcards,digital,initialDigital=false}){
    const canOpen=()=>Boolean(postcards?.canOpen()||digital?.canOpen());
    let selected=initialDigital?{type:'digital',name:'Senior-living digital outreach'}:null;
    function mount(root){
      const region=element('div',null,'postcard-workspace');
      const nav=element('div',null,'workspace-switcher');
      const content=element('div',null,'postcard-dashboard');
      region.append(nav,content);root.append(region);
      function draw(){
        nav.replaceChildren();content.replaceChildren();
        const home=button('All campaigns',()=>{selected=null;draw();});
        home.setAttribute('aria-pressed',String(!selected));nav.append(home);
        if(selected){
          const current=button(selected.name,()=>{});current.setAttribute('aria-pressed','true');nav.append(current);
          if(selected.type==='postcard')postcards.mount(content,{initialMarket:selected.market});
          else digital.mount(content,{campaignId:selected.id});
          return;
        }
        const title=element('section',null,'growth-card postcard-section');
        title.append(element('h3','Campaigns'),element('p','Browse outreach campaigns and review their activity.','growth-muted'));content.append(title);
        if(postcards?.canOpen()){
          const group=element('section',null,'growth-card postcard-section');
          group.append(element('h3','Postcard outreach'));content.append(group);
          const list=element('div',null,'postcard-scoreboard');group.append(list);
          const manage=button('All postcard campaigns and controls',()=>open({type:'postcard',name:'Postcard outreach',market:'All'}));group.append(manage);
          window.TXTUROutlookMail.campaignRequest('list').then(data=>{
            if(!list.isConnected)return;
            for(const c of data.controls||[])addCard(list,c.name,c.marketTag,'Postcard campaign',{type:'postcard',name:c.name,market:c.marketTag});
            if(!(data.controls||[]).some(c=>/renovat/i.test(c.name)))group.append(element('p','Home renovation postcard outreach · no configured campaign','growth-muted'));
          }).catch(()=>{if(list.isConnected)list.append(element('p','Postcard campaign list unavailable.','growth-muted'));});
        }
        if(digital?.canOpen()){
          const group=element('section',null,'growth-card postcard-section');group.append(element('h3','Digital outreach'));content.append(group);
          const list=element('div',null,'postcard-scoreboard');group.append(list);
          window.TXTURSalesLink.request('seniorLivingOverview').then(data=>{
            if(!list.isConnected)return;
            for(const c of data.campaigns)addCard(list,c.name,String(c.recipients.length)+' recipients','Senior-living digital outreach',{type:'digital',id:c.id,name:c.name});
            if(!data.campaigns.length)addCard(list,'Senior-living digital outreach','No recipient list imported','Digital campaign',{type:'digital',name:'Senior-living digital outreach'});
          }).catch(()=>{if(list.isConnected)addCard(list,'Senior-living digital outreach','Open dashboard','Digital campaign',{type:'digital',name:'Senior-living digital outreach'});});
        }
      }
      function open(next){selected=next;draw();}
      function addCard(list,name,summary,kind,next){const card=button('',()=>open(next));card.classList.add('postcard-score');card.append(element('span',kind),element('strong',name),element('small',summary));list.append(card);}
      draw();
    }
    return {canOpen,mount};
  }
  window.TXTURCampaignWorkspace={create};
})();
