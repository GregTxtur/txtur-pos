"""Native Outlook purchase cards for the isolated purchasing rehearsal."""
from contextlib import closing
from datetime import date
from decimal import Decimal
from hashlib import sha256
from html import escape
from secrets import token_urlsafe
from uuid import UUID
import json
import sqlite3
from urllib.parse import urlsplit

import jwt
from itsdangerous import URLSafeTimedSerializer

from .material_lifecycle import PENDING, vendor_confirmation_updates
from .purchase_review import enqueue, purchase_subjects
from .vendor_requests import validate_vendor_response, pickup_request

ACTION_APP = '48af08dc-f6d2-435f-b2a7-069abd99c086'
REHEARSAL_SALES = {'SALES-LIFECYCLE-REHEARSAL-1', 'SALES-LIFECYCLE-REHEARSAL-2', 'SALES-LIFECYCLE-REHEARSAL-3', 'SALES-LIFECYCLE-REHEARSAL-4', 'SALES-LIFECYCLE-REHEARSAL-5', 'SALES-LIFECYCLE-REHEARSAL-6', 'SALES-LIFECYCLE-REHEARSAL-8', 'SALES-LIFECYCLE-REHEARSAL-9', 'SALES-LIFECYCLE-REHEARSAL-10'}


def authorize_outlook(authorization, tenant, audience, global_audience=""):
    if not authorization.startswith('Bearer ') or not tenant or not audience:
        raise ValueError('Missing Outlook authorization configuration or token.')
    token = authorization.removeprefix('Bearer ')
    if global_audience:
        # Unverified values select among configured audiences and Microsoft tenant endpoints only.
        # The token is fully validated below before any recipient information is trusted.
        preview=jwt.decode(token,options={'verify_signature':False})
        if preview.get('aud')==global_audience:
            tenant=str(UUID(preview['tid']))
            audience=global_audience
    issuer = f'https://login.microsoftonline.com/{tenant}/v2.0'
    keys = jwt.PyJWKClient(f'https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys')
    claims = jwt.decode(token, keys.get_signing_key_from_jwt(token).key,
                        algorithms=['RS256'], audience=audience, issuer=issuer,
                        options={'require': ['exp', 'nbf', 'iss', 'aud']})
    if claims.get('azp') != ACTION_APP or claims.get('tid') != tenant:
        raise ValueError('Unexpected Outlook action application.')
    return claims.get('preferred_username', '').casefold()


def is_live(request):
    # The mark is inside the signed token, so nobody outside can turn a test into a live purchase or back.
    return request.get('live') is True


def allowed(request):
    return is_live(request) != (request['sale_id'] in REHEARSAL_SALES)


def purchase_base(claims):
    """The Airtable base this request belongs to. A test token can never reach the live base."""
    from ..config import settings
    from .airtable_live import LiveOrders
    from .airtable_order_sandbox import OrderSandbox
    base = LiveOrders(settings.airtable_live_orders_token) if is_live(claims['request']) else OrderSandbox(settings.airtable_delivery_sandbox_token)
    base.schema()
    return base


def issue_token(request, recipient, secret):
    addressed = recipient in request.get('contacts',[]) if is_live(request) else recipient.endswith('@txtur.com')
    if len(secret) < 32 or not allowed(request) or not addressed:
        raise ValueError('Use a fictional test sent internally, or a live request sent to its own vendor contact.')
    records = {i['tu']: request['purchase_ids'][i['key']] for i in request['items']}
    return URLSafeTimedSerializer(secret, salt='purchase-card-v1').dumps({
        'request': request, 'records': records, 'recipient': recipient.casefold(),
    })


def browser_email_body(request, browser_url, *, receiving_address='Txtur LLC\n1864 9th St Southeast\nRoanoke, VA 24013', billing_email='ap@txtur.com'):
    """A normal, email-client-compatible purchase order with one confirmation action."""
    if urlsplit(browser_url).scheme!='https':
        raise ValueError('A secure browser confirmation URL is required.')
    vendor=escape(request['vendor'])
    pickup=pickup_request(request)
    deadline_label='Requested readiness for pickup' if pickup else 'Requested arrival at plant'
    instructions=('Please reserve the material for TXTUR and provide the earliest pickup date.' if pickup else 'Use the confirmation below to indicate availability or report any delay or issue for each item.')
    address_label='TXTUR will arrange pickup.' if pickup else 'Shipping address'
    deadline=date.fromisoformat(request['needed_by']).strftime('%B %d, %Y')
    td='padding:12px 10px;border-bottom:1px solid #e3e7e1;vertical-align:top;'
    rows=[]
    for item in request['items']:
        amount=format(Decimal(item['quantity']).normalize(),'f')
        unit='yards' if item['unit']=='Yds Fabric' else 'sq. ft.'
        rows.append('<tr><td style="'+td+'font-weight:600;">'+escape(item['tu'])+'</td><td style="'+td+'">'+escape(item['pattern']+' / '+item['color'])+'</td><td style="'+td+'text-align:right;white-space:nowrap;">'+escape(amount+' '+unit)+'</td></tr>')
    address='<br>'.join(escape(line) for line in receiving_address.splitlines())
    billing=escape(billing_email,quote=True)
    finish='<p style="margin:0 0 14px;"><strong>Order notes:</strong> Please process with the Crypton Home “At Home” finish.</p>' if request['vendor'].casefold()=='crypton' else ''
    return ('<div style="font:15px/1.55 Arial,sans-serif;color:#27332c;max-width:660px;margin:0 auto;">'
        '<div style="padding:0 0 14px;border-bottom:2px solid #355847;">'
        '<span style="font-size:25px;font-weight:bold;letter-spacing:3px;color:#263a31;">TXTUR</span><br>'
        '<span style="font-size:19px;font-weight:bold;">Upholstery purchase request | '+vendor+'</span></div>'
        '<p style="margin:18px 0 10px;">Hi '+vendor+' team,</p>'
        '<p style="margin:0 0 18px;">Please see our purchase request below.</p>'
        '<div style="padding:12px 15px;background:#f1f5ef;border-left:4px solid #355847;margin-bottom:18px;">'
        '<strong>'+deadline_label+':</strong> '+escape(deadline)+'</div>'
        '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="border-collapse:collapse;margin-bottom:20px;font-size:14px;">'
        '<thead><tr style="background:#e8ede7;"><th align="left" style="padding:10px;">Customer PO</th><th align="left" style="padding:10px;">Material</th><th align="right" style="padding:10px;">Quantity</th></tr></thead>'
        '<tbody>'+''.join(rows)+'</tbody></table>'
        '<p style="margin:0 0 13px;">'+instructions+'</p>'
        '<table role="presentation" cellspacing="0" cellpadding="0" style="margin:0 0 9px;"><tr><td bgcolor="#315c46" style="border-radius:5px;">'
        '<a style="display:inline-block;padding:13px 21px;color:#ffffff;text-decoration:none;font-weight:bold;" href="'+escape(browser_url,quote=True)+'">Confirm materials</a></td></tr></table>'
        '<p style="font-size:13px;color:#59655d;margin:0 0 20px;">One short form. No account or sign-in required.</p>'
        '<p style="margin:0 0 16px;"><strong>Please hold any item that cannot meet the requested date.</strong> Enter its estimated '+('pickup readiness' if pickup else 'ship')+' date in the form and we will confirm how to proceed.</p>'
        '<div style="border-top:1px solid #dce2dc;padding-top:14px;margin-top:18px;">'
        '<p style="margin:0 0 14px;">Reply to this email chain with your invoice or order acknowledgment. Include the customer PO (TU) numbers on invoices and shipments. Direct billing questions to <a href="mailto:'+billing+'">'+billing+'</a>.</p>'
        +finish+'<p style="margin:0 0 18px;"><strong>'+address_label+'</strong>'+('' if pickup else '<br>'+address)+'</p>'
        '<p style="margin:0;">Thank you,<br><strong>TXTUR Purchasing</strong></p></div></div>')


def browser_email(request,recipient,browser_url,**formatting):
    return {'subject':purchase_subjects(request)[0],
            'body':{'contentType':'HTML','content':'<html><body>'+browser_email_body(request,browser_url,**formatting)+'</body></html>'},
            'toRecipients':[{'emailAddress':{'address':recipient}}]}


def outlook_email(request, recipient, token, endpoint, originator, browser_url=None):
    if urlsplit(endpoint).scheme != 'https' or not originator:
        raise ValueError('A registered Outlook originator and HTTPS response endpoint are required.')
    pickup=pickup_request(request)
    body = [{'type':'TextBlock','text':'TXTUR | Material purchase request','size':'Large','weight':'Bolder','wrap':True},
            {'type':'TextBlock','text':f"{'Requested readiness for pickup' if pickup else 'Requested arrival at plant'}: {request['needed_by']}",'wrap':True}]
    answers = {}
    for index, item in enumerate(request['items']):
        prefix = f'm{index}'
        unit = 'yards' if item['unit'] == 'Yds Fabric' else 'square feet'
        body.extend([
            {'type':'TextBlock','text':f"{item['tu']} — {item['pattern']} / {item['color']} · {item['quantity']} {unit}", 'weight':'Bolder','separator':True,'wrap':True},
            {'type':'Input.ChoiceSet','id':prefix+'_status','style':'expanded','choices':[
                {'title':'Reserve for pickup by requested date' if pickup else 'Available by requested date','value':'yes'}, {'title':'Delayed / backordered','value':'later'},
                {'title':'Unavailable / discontinued','value':'unavailable'}, {'title':'Other issue','value':'other'}]},
            {'type':'TextBlock','text':'Earliest pickup readiness date (required for reservation or delay)' if pickup else 'Estimated ship date (required if delayed)','wrap':True,'size':'Small'},
            {'type':'Input.Date','id':prefix+'_date'},
            {'type':'Input.Text','id':prefix+'_note','placeholder':'Additional details (required for other issue)','isMultiline':True},
        ])
        answers[item['tu']] = {k:'{{'+prefix+'_'+field+'.value}}' for k,field in [('status','status'),('ship_date','date'),('note','note')]}
    body.extend([{'type':'Input.Text','id':'reference','placeholder':'Vendor reference (optional)'}])
    card = {'$schema':'https://adaptivecards.io/schemas/adaptive-card.json','type':'AdaptiveCard','version':'1.0',
            'originator':originator,'hideOriginalBody':not bool(browser_url),'body':body,'actions':[{
                'type':'Action.Http','title':'Submit confirmation','method':'POST','url':endpoint,
                'headers':[{'name':'Content-Type','value':'application/json'}],
                'body':json.dumps({'token':token,'responses':answers,'reference':'{{reference.value}}'})}]}
    embedded = json.dumps(card, ensure_ascii=False).replace('<','\\u003c')
    fallback=browser_email_body(request,browser_url) if browser_url else '<p>TXTUR internal test. This email requires Outlook Actionable Messages to display the purchase confirmation form.</p>'
    markup='<html><head><script type="application/adaptivecard+json">'+embedded+'</script></head><body>'+fallback+'</body></html>'
    return {'subject':purchase_subjects(request)[1],
            'body':{'contentType':'HTML','content':markup},'toRecipients':[{'emailAddress':{'address':recipient}}]}


def decode_request(token, secret):
    claims=URLSafeTimedSerializer(secret, salt='purchase-card-v1').loads(token, max_age=30*86400)
    if not allowed(claims['request']):
        raise ValueError('This is not an approved request.')
    return claims


def browser_token(card_token, secret, ledger_path):
    """Random, expiring capability for the same confirmation ledger and same test TUs."""
    decode_request(card_token,secret)
    value=token_urlsafe(32)
    with closing(sqlite3.connect(ledger_path,timeout=30)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS browser_confirmations (digest TEXT PRIMARY KEY, card_token TEXT NOT NULL)')
        db.execute('INSERT INTO browser_confirmations VALUES(?,?)',(sha256(value.encode()).hexdigest(),card_token))
        db.commit()
    return value


def resolve_browser_token(value, secret, ledger_path):
    if not isinstance(value,str) or len(value)!=43:
        raise ValueError('The confirmation link is invalid or expired.')
    with closing(sqlite3.connect(ledger_path,timeout=30)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS browser_confirmations (digest TEXT PRIMARY KEY, card_token TEXT NOT NULL)')
        row=db.execute('SELECT card_token FROM browser_confirmations WHERE digest=?',(sha256(value.encode()).hexdigest(),)).fetchone()
    if not row:
        raise ValueError('The confirmation link is invalid or expired.')
    return row[0],decode_request(row[0],secret)


def confirmation_identity(claims):
    return sha256(json.dumps([claims['request']['sale_id'],sorted(claims['records'].items())],separators=(',',':')).encode()).hexdigest()


def confirmation_receipt(claims, ledger_path):
    with closing(sqlite3.connect(ledger_path, timeout=30)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS confirmations (id TEXT PRIMARY KEY, payload TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0)')
        row=db.execute('SELECT payload,complete FROM confirmations WHERE id=?',(confirmation_identity(claims),)).fetchone()
        return json.loads(row[0]) if row and row[1] else None


def receive_response(payload, actor, secret, ledger_path, sandbox):
    token = payload.get('token','')
    claims = decode_request(token,secret)
    if actor != claims['recipient'] or not allowed(claims['request']):
        raise ValueError('This response is not authorized for the request.')
    results = validate_vendor_response(claims['request'], payload['responses'])
    reference = str(payload.get('reference') or '').strip()[:200]
    snapshot = json.dumps({'results':results,'reference':reference},sort_keys=True)
    identity = confirmation_identity(claims)
    with closing(sqlite3.connect(ledger_path, timeout=30)) as db:
        db.execute('CREATE TABLE IF NOT EXISTS confirmations (id TEXT PRIMARY KEY, payload TEXT NOT NULL, complete INTEGER NOT NULL DEFAULT 0)')
        db.execute('BEGIN IMMEDIATE')
        row = db.execute('SELECT payload,complete FROM confirmations WHERE id=?',(identity,)).fetchone()
        if row and row[0] != snapshot:
            raise ValueError('This confirmation has already been submitted with different answers.')
        if row and row[1]:
            return 'Already received'
        db.execute('INSERT OR IGNORE INTO confirmations(id,payload) VALUES(?,?)',(identity,snapshot))
        db.commit()
        db.execute('BEGIN IMMEDIATE')
        paths, states = test_material_records(claims, sandbox)
        if PENDING in states.values():
            raise ValueError('The purchase request has not been dispatched yet. Please retry shortly.')
        for tu, changes in vendor_confirmation_updates(results, states).items():
            sandbox.request('PATCH',paths[tu],json={'fields':changes})
        enqueue(db, identity, claims, results, reference)
        db.execute('CREATE TABLE IF NOT EXISTS purchase_pickups (id TEXT PRIMARY KEY, vendor TEXT NOT NULL, tu TEXT NOT NULL, ready TEXT NOT NULL, record_id TEXT NOT NULL)')
        for result in results:
            if result.get('fulfillment')=='pickup' and not result['review']:
                tu=result['tu']
                db.execute('INSERT OR IGNORE INTO purchase_pickups VALUES(?,?,?,?,?)',
                           (identity+':'+tu,claims['request']['vendor'],tu,result['ship_date'],claims['records'][tu]))
        db.execute('UPDATE confirmations SET complete=1 WHERE id=?',(identity,))
        db.commit()
    return 'Confirmation received'


def test_material_records(claims, sandbox):
    """Verify exact TU identity and order links before writes: fictional for a test, entered by Thread for a live one."""
    live = is_live(claims['request'])
    table = sandbox.tables['Active Fabric Inventory']['id']
    order_table = sandbox.tables['Active Orders']['id']
    paths, states = {}, {}
    for item in claims['request']['items']:
        tu = item['tu']
        path = f'/{sandbox.base_id}/{table}/{claims["records"][tu]}'
        fields = sandbox.request('GET',path)['fields']
        if fields.get('TU Autonumber') != tu or fields.get('Thread Entry Key') != item['key'] or not fields.get('Linked Active Orders'):
            raise ValueError('The test TU no longer matches the request.')
        for order_id in fields['Linked Active Orders']:
            order = sandbox.request('GET',f'/{sandbox.base_id}/{order_table}/{order_id}')['fields']
            fictional = order.get('Customer Contact','').endswith('@example.invalid')
            if live and (fictional or not order.get('Thread Entry Key')):
                raise ValueError('A live TU must only link to orders entered by Thread.')
            if not live and not fictional:
                raise ValueError('A test TU must only link to fictional orders.')
        paths[tu], states[tu] = path, fields.get('Status Physical Location')
    return paths, states
