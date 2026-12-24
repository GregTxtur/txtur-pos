(() => {
  const element=(tag,text,cls)=>{const node=document.createElement(tag);if(text!=null)node.textContent=text;if(cls)node.className=cls;return node;};
  const request=(action,fields={})=>window.TXTURSalesLink.request(action,fields);
  function button(text,action,cls){const node=element('button',text,cls);node.type='button';node.onclick=action;return node;}
  function field(label,type,value=''){
    const wrap=element('label',label,'staff-field'),input=element('input');input.type=type;input.value=value;wrap.append(input);return [wrap,input];
  }
  function choice(label,options,value){
    const wrap=element('label',label,'staff-field'),select=element('select');for(const item of options)select.append(new Option(item==='Sales'?'Sales Associate':item,item));select.value=value;wrap.append(select);return [wrap,select];
  }
  function check(label,value=false){const wrap=element('label',null,'staff-check'),input=element('input');input.type='checkbox';input.checked=value;wrap.append(input,element('span',label));return [wrap,input];}
  function group(title,...children){const section=element('section',null,'staff-form-section');section.append(element('h4',title),...children);return section;}
  function grid(...children){const area=element('div',null,'staff-form-grid');area.append(...children);return area;}
  function statusLine(person){return [person.microsoftLinked?'Microsoft linked':'Microsoft not linked',person.hasPin?'PIN configured':'PIN needed'].join(' · ');}
  async function mount(target){
    const root=element('section',null,'growth-card staff-directory');target.append(root);
    let viewVersion=0;
    async function draw(message=''){
      const current=++viewVersion;root.replaceChildren();
      const header=element('div',null,'staff-page-header');header.append(element('h3','Staff administration'),button('Add staff member',()=>editor(),'staff-primary'));root.append(header);
      if(message)root.append(element('p',message,'staff-notice'));
      if(!window.TXTUROutlookMail?.centralAdmin){root.append(element('p','Connect your administrator Microsoft account in Comms to manage staff.'));return;}
      try{
        const {staff}=await request('staffList');if(!root.isConnected||current!==viewVersion)return;
        const roster=element('div',null,'staff-roster');
        const heading=element('div',null,'staff-roster-heading');for(const label of ['Name','Showroom','Role','Status',''])heading.append(element('span',label));roster.append(heading);
        for(const person of staff){
          const row=button('',()=>editor(person),'staff-roster-row');
          const identity=element('div',null,'staff-row-identity');identity.append(element('strong',person.name),element('small',person.email));
          const role=(person.role==='Sales'?'Sales Associate':person.role)+(person.admin?' · Administrator':'');
          row.append(identity,element('span',person.market),element('span',role),element('span',person.disabled?'Inactive':'Active','staff-status'+(person.disabled?' is-inactive':'')),element('span','›','staff-chevron'));roster.append(row);
        }
        if(!staff.length)roster.append(element('p','No staff profiles yet.'));
        root.append(roster);
      }catch(error){root.append(element('p',error.message));}
    }
    function editor(person={}){
      viewVersion++;root.replaceChildren();
      root.append(button('← Back to staff',()=>draw(),'staff-back'));
      const header=element('div',null,'staff-profile-header');header.append(element('h3',person.id?person.name:'New staff member'));
      if(person.id)header.append(element('p',[person.market,person.role,person.disabled?'Inactive':'Active'].join(' · '),'growth-muted'),element('p',statusLine(person),'growth-muted'));
      root.append(header);
      const form=element('form',null,'staff-profile-form');
      const [firstWrap,first]=field('First name','text',person.firstName);
      const [lastWrap,last]=field('Last name','text',person.lastName);
      const [emailWrap,email]=field('Company Microsoft email','email',person.email);email.readOnly=Boolean(person.id);
      const [phoneWrap,phone]=field('Phone','tel',person.phone);
      const [pinWrap,pin]=field(person.id?'Reset four-digit PIN (optional)':'Four-digit PIN','password');pin.inputMode='numeric';pin.pattern='[0-9]{4}';pin.maxLength=4;pin.autocomplete='new-password';pin.required=!person.id;
      const [marketWrap,market]=choice('Primary showroom',['Richmond','Roanoke'],person.market||'Richmond');
      const [roleWrap,role]=choice('Role',['Sales','Ambassador','General Staff'],person.role||'Sales');
      const [adminWrap,admin]=check('Administrator access',person.admin);
      const [inactiveWrap,inactive]=check('Deactivate account',person.disabled);
      const [rankWrap,rankMode]=choice('Allocation ranking',['Automatic','Manual override'],person.manualRank?'Manual override':'Automatic');
      const [manualWrap,manual]=field('Manual showroom position','number',person.manualRank??'');manual.min=1;manual.step=1;
      const auto=element('p',person.automaticRank?`Automatic rank ${person.automaticRank} of ${person.rankTeamSize} · ${person.rankMonth}`:'Equal standing until complete monthly data is available.','growth-muted');
      const eligible=['Showroom','Remote','In-home'].map(type=>[type,...check(type,person.eligibility?.includes(type))]);
      first.required=last.required=email.required=true;
      const submit=element('button','Save staff profile','staff-primary');submit.type='submit';
      const notice=element('p',null,'staff-notice');notice.setAttribute('role','status');
      const actions=element('div',null,'staff-profile-actions');actions.append(submit,button('Cancel',()=>draw()),notice);
      const eligibilityGroup=group('Lead allocation',grid(rankWrap,manualWrap),auto,element('p','Eligible consultation types','growth-muted'),grid(...eligible.map(row=>row[1])));
      function updateAllocation(){eligibilityGroup.hidden=role.value!=='Sales';manualWrap.hidden=rankMode.value!=='Manual override';manual.required=!eligibilityGroup.hidden&&!manualWrap.hidden;}
      role.onchange=rankMode.onchange=updateAllocation;updateAllocation();
      form.append(group('Personal details',grid(firstWrap,lastWrap,emailWrap,phoneWrap)),
        group('Role and showroom',grid(roleWrap,marketWrap)),
        group('Sign-in and permissions',grid(pinWrap,element('p',person.id?'Leave blank to retain the current PIN.':'Choose a unique four-digit PIN.','growth-muted')),grid(adminWrap,inactiveWrap),element('p','Deactivation suspends sign-in and lead allocation while keeping the profile available for reactivation.','growth-muted')),
        eligibilityGroup,actions);
      form.onsubmit=async event=>{
        event.preventDefault();if(!form.reportValidity())return;submit.disabled=true;notice.textContent='Saving…';
        try{
          await request('staffSave',{id:person.id||'',firstName:first.value,lastName:last.value,email:email.value,phone:phone.value,pin:pin.value,
            market:market.value,role:role.value,admin:admin.checked,disabled:inactive.checked,manualRank:role.value==='Sales'&&rankMode.value==='Manual override'?Number(manual.value):null,eligibility:eligible.filter(row=>row[2].checked).map(row=>row[0])});
          await window.TXTUROutlookMail.request('status');await draw('Staff profile saved.');
        }catch(error){notice.textContent=error.message;submit.disabled=false;}
        finally{pin.value='';}
      };
      root.append(form);
      if(person.id){
        const removal=element('section',null,'staff-removal');
        removal.append(element('h4','Delete staff profile'),element('p','Permanently removes the account from the staff roster and revokes sign-in. Historical sales attribution is retained.','growth-muted'));
        const confirmation=element('div',null,'staff-delete-confirm');confirmation.hidden=true;
        const warning=element('p','Confirm deletion of '+person.name+'.');
        const message=element('p',null,'staff-notice');message.setAttribute('role','status');
        const remove=button('Delete profile',async()=>{remove.disabled=true;try{await request('staffDelete',{id:person.id});await window.TXTUROutlookMail.request('status');await draw('Staff profile deleted.');}catch(error){message.textContent=error.message;remove.disabled=false;}},'staff-danger');
        const cancel=button('Cancel',()=>{confirmation.hidden=true;show.hidden=false;message.textContent='';});
        confirmation.append(warning,remove,cancel,message);
        const show=button('Delete staff profile',()=>{confirmation.hidden=false;show.hidden=true;remove.focus();},'staff-danger');
        removal.append(show,confirmation);root.append(removal);
      }
      first.focus();
    }
    await draw();
  }
  window.TXTURStaffAdmin={mount};
})();
