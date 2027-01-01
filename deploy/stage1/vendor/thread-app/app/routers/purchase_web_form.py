"""Login-free, expiring confirmation option sharing the native Outlook receiver.

The current test scope allows only the two fictional Airtable requests. A GET
never accepts an order, including when an email scanner opens a link.
"""
from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse, JSONResponse
from itsdangerous import BadSignature

from ..config import settings
from ..services.actionable_purchase import purchase_base, resolve_browser_token, receive_response, confirmation_receipt

router=APIRouter(prefix='/webhooks')
HEADERS={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
         'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'"}
PAGE='''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>TXTUR material purchase confirmation</title><style>
body{font:16px/1.5 system-ui,sans-serif;background:#f3f2ed;color:#24332b;margin:0}main{max-width:720px;margin:20px auto;padding:20px}h1{font-size:28px;margin:0 0 8px}section{background:white;border:1px solid #d5d8d1;border-radius:12px;padding:20px;margin:16px 0}h2{font-size:18px;margin:0 0 12px}label{display:block;margin:8px 0}input,textarea{font:inherit;max-width:100%}input[type=date],input[type=text],textarea{box-sizing:border-box;width:100%;border:1px solid #a4aea7;border-radius:5px;padding:8px}button{background:#315c46;color:white;border:0;border-radius:7px;padding:13px 20px;font:600 16px system-ui;cursor:pointer}button:disabled{opacity:.5}small{color:#52635a}#status{font-weight:600;color:#315c46}
</style></head><body><main><h1>TXTUR | Material purchase request</h1><p id="summary">Loading purchase request…</p><form id="form" hidden><div id="items"></div><label>Vendor reference (optional)<input type="text" id="reference" maxlength="200"></label><button type="submit">Submit confirmation</button></form><p id="status" role="status"></p></main><script>
const token=location.hash.slice(1);history.replaceState(null,'',location.pathname);
const status=document.querySelector('#status'), form=document.querySelector('#form'), answers={};
async function call(action,data){const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),25000);try{const r=await fetch(location.pathname+'/'+action,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,...data}),signal:controller.signal});const result=await r.json();if(!r.ok)throw Error(result.message||'Unable to open this confirmation.');return result;}catch(e){if(e.name==='AbortError')throw Error('The connection timed out. You can safely try again.');throw e;}finally{clearTimeout(timeout);}}
function element(tag,text){const e=document.createElement(tag);if(text)e.textContent=text;return e;}
async function load(){try{const result=await call('details',{});const pickup=result.fulfillment==='pickup';document.querySelector('#summary').textContent=(pickup?'Requested readiness for pickup: ':'Requested delivery at plant: ')+result.needed_by;
if(result.receipt){status.textContent='Confirmation already received. Thank you.';const receipt=document.createElement('section');receipt.append(element('h2','Your submitted answers'));for(const answer of result.receipt.results){const labels={yes:'Available by requested date',later:'Delayed',unavailable:'Unavailable',other:'Other issue'};receipt.append(element('p',answer.tu+' — '+labels[answer.status]+(answer.ship_date?(pickup?' · Pickup readiness ':' · Expected ship ')+answer.ship_date:'')+(answer.note?' · '+answer.note:'')));}document.querySelector('main').append(receipt);return;}
for(const item of result.items){const section=element('section');section.append(element('h2',item.tu+' — '+item.pattern+' / '+item.color+' · '+item.quantity+' '+item.unit));const choice=element('div');const entry={};for(const [value,label] of [['yes',pickup?'Reserve for TXTUR pickup by requested date':'Available by requested date'],['later','Delayed / backordered'],['unavailable','Unavailable / discontinued'],['other','Other issue']]){const wrapper=element('label');const input=element('input');input.type='radio';input.name=item.tu;input.value=value;input.required=true;wrapper.append(input,document.createTextNode(' '+label));choice.append(wrapper);input.onchange=()=>{entry.status=value;const needsDate=value==='later'||(pickup&&value==='yes');dateLabel.hidden=!needsDate;date.required=needsDate;if(!needsDate)date.value='';note.required=value==='other';};}section.append(choice);const dateLabel=element('label',pickup?'Earliest pickup readiness date (required)':'Expected ship date (required if delayed)');const date=element('input');date.type='date';dateLabel.append(date);dateLabel.hidden=true;section.append(dateLabel);const noteLabel=element('label','Additional details');const note=element('textarea');note.maxLength=1000;note.rows=2;noteLabel.append(note);section.append(noteLabel);entry.date=date;entry.note=note;answers[item.tu]=entry;document.querySelector('#items').append(section);}form.hidden=false;}catch(e){document.querySelector('#summary').textContent='This confirmation is unavailable.';status.textContent=e.message;}}
form.onsubmit=async e=>{e.preventDefault();if(!form.reportValidity())return;const button=form.querySelector('button');button.disabled=true;status.textContent='Submitting…';try{const responses=Object.fromEntries(Object.entries(answers).map(([tu,a])=>[tu,{status:a.status,ship_date:a.date.value,note:a.note.value}]));const result=await call('submit',{responses,reference:document.querySelector('#reference').value});status.textContent=result.message;form.hidden=true;}catch(e){status.textContent=e.message;button.disabled=false;}};
load();</script></body></html>'''


def enabled():
    return all((settings.purchase_browser_endpoint,settings.purchase_card_secret,settings.purchase_card_ledger)) and bool(settings.airtable_delivery_sandbox_token or settings.airtable_live_orders_token)


@router.get('/purchase-web')
async def form():
    return HTMLResponse(PAGE,status_code=200 if enabled() else 404,headers=HEADERS)


@router.post('/purchase-web/details')
async def details(request: Request):
    if not enabled():return JSONResponse({},status_code=404,headers=HEADERS)
    try:
        body=await request.json()
        _,claims=resolve_browser_token(body.get('token'),settings.purchase_card_secret,settings.purchase_card_ledger)
        order=claims['request']
        items=[{**{key:item[key] for key in ('tu','pattern','color','quantity')},'unit':'yards' if item['unit']=='Yds Fabric' else 'square feet'} for item in order['items']]
        return JSONResponse({'needed_by':order['needed_by'],'fulfillment':order.get('fulfillment','ship'),'items':items,'receipt':confirmation_receipt(claims,settings.purchase_card_ledger)},headers=HEADERS)
    except (BadSignature,ValueError,KeyError,TypeError):
        return JSONResponse({'message':'This confirmation link is invalid or expired.'},status_code=403,headers=HEADERS)


@router.post('/purchase-web/submit')
async def submit(request: Request):
    if not enabled():return JSONResponse({},status_code=404,headers=HEADERS)
    try:
        payload=await request.json()
        card_token,claims=resolve_browser_token(payload.get('token'),settings.purchase_card_secret,settings.purchase_card_ledger)
    except (BadSignature,ValueError,KeyError,TypeError):
        return JSONResponse({'message':'This confirmation link is invalid or expired.'},status_code=403,headers=HEADERS)
    try:
        sandbox=purchase_base(claims)
        message=receive_response({**payload,'token':card_token},claims['recipient'],settings.purchase_card_secret,settings.purchase_card_ledger,sandbox)
        return JSONResponse({'message':message},headers=HEADERS)
    except (BadSignature,ValueError,KeyError,TypeError):
        return JSONResponse({'message':'Check each material response or contact TXTUR if already submitted.'},status_code=400,headers=HEADERS)
