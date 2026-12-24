"""Native Outlook purchase cards for the isolated purchasing rehearsal."""
from contextlib import closing
from hashlib import sha256
import json
import sqlite3
from urllib.parse import urlsplit

import jwt
from itsdangerous import URLSafeTimedSerializer

from .material_lifecycle import vendor_confirmation_updates
from .vendor_requests import validate_vendor_response

ACTION_APP = '48af08dc-f6d2-435f-b2a7-069abd99c086'


def authorize_outlook(authorization, tenant, audience):
    if not authorization.startswith('Bearer ') or not tenant or not audience:
        raise ValueError('Missing Outlook authorization configuration or token.')
    token = authorization.removeprefix('Bearer ')
    issuer = f'https://login.microsoftonline.com/{tenant}/v2.0'
    keys = jwt.PyJWKClient(f'https://login.microsoftonline.com/{tenant}/discovery/v2.0/keys')
    claims = jwt.decode(token, keys.get_signing_key_from_jwt(token).key,
                        algorithms=['RS256'], audience=audience, issuer=issuer,
                        options={'require': ['exp', 'nbf', 'iss', 'aud']})
    if claims.get('azp') != ACTION_APP or claims.get('tid') != tenant:
        raise ValueError('Unexpected Outlook action application.')
    return claims.get('preferred_username', '').casefold()


def issue_token(request, recipient, secret):
    if len(secret) < 32 or not recipient.endswith('@txtur.com') or not request['sale_id'].startswith('TEST-LIFECYCLE-'):
        raise ValueError('Only the internal fictional test is enabled.')
    records = {i['tu']: request['purchase_ids'][i['key']] for i in request['items']}
    return URLSafeTimedSerializer(secret, salt='purchase-card-v1').dumps({
        'request': request, 'records': records, 'recipient': recipient.casefold(),
    })


def outlook_email(request, recipient, token, endpoint, originator):
    if urlsplit(endpoint).scheme != 'https' or not originator:
        raise ValueError('A registered Outlook originator and HTTPS response endpoint are required.')
    body = [{'type':'TextBlock','text':'TXTUR | Material purchase request','size':'Large','weight':'Bolder','wrap':True},
            {'type':'TextBlock','text':f"Requested arrival at plant: {request['needed_by']}",'wrap':True}]
    answers = {}
    for index, item in enumerate(request['items']):
        prefix = f'm{index}'
        unit = 'yards' if item['unit'] == 'Yds Fabric' else 'square feet'
        body.extend([
            {'type':'TextBlock','text':f"{item['tu']} — {item['pattern']} / {item['color']} · {item['quantity']} {unit}", 'weight':'Bolder','separator':True,'wrap':True},
            {'type':'Input.ChoiceSet','id':prefix+'_status','style':'expanded','choices':[
                {'title':'Available by requested date','value':'yes'}, {'title':'Delayed / backordered','value':'later'},
                {'title':'Unavailable / discontinued','value':'unavailable'}, {'title':'Other issue','value':'other'}]},
            {'type':'TextBlock','text':'Estimated ship date (required if delayed)','wrap':True,'size':'Small'},
            {'type':'Input.Date','id':prefix+'_date'},
            {'type':'Input.Text','id':prefix+'_note','placeholder':'Additional details (required for other issue)','isMultiline':True},
        ])
        answers[item['tu']] = {k:'{{'+prefix+'_'+field+'.value}}' for k,field in [('status','status'),('ship_date','date'),('note','note')]}
    body.extend([{'type':'Input.Text','id':'reference','placeholder':'Vendor reference (optional)'}])
    card = {'$schema':'https://adaptivecards.io/schemas/adaptive-card.json','type':'AdaptiveCard','version':'1.0',
            'originator':originator,'hideOriginalBody':True,'body':body,'actions':[{
                'type':'Action.Http','title':'Submit confirmation','method':'POST','url':endpoint,
                'headers':[{'name':'Content-Type','value':'application/json'}],
                'body':json.dumps({'token':token,'responses':answers,'reference':'{{reference.value}}'})}]}
    embedded = json.dumps(card, ensure_ascii=False).replace('<','\\u003c')
    markup = '<html><head><script type="application/adaptivecard+json">'+embedded+'</script></head><body><p>TXTUR internal test. This email requires Outlook Actionable Messages to display the purchase confirmation form.</p></body></html>'
    return {'subject':'TEST ONLY — TXTUR purchase request | '+', '.join(i['tu'] for i in request['items']),
            'body':{'contentType':'HTML','content':markup},'toRecipients':[{'emailAddress':{'address':recipient}}]}


def receive_response(payload, actor, secret, ledger_path, sandbox):
    token = payload.get('token','')
    claims = URLSafeTimedSerializer(secret, salt='purchase-card-v1').loads(token, max_age=30*86400)
    if actor != claims['recipient'] or not claims['request']['sale_id'].startswith('TEST-LIFECYCLE-'):
        raise ValueError('This response is not authorized for the request.')
    results = validate_vendor_response(claims['request'], payload['responses'])
    reference = str(payload.get('reference') or '').strip()[:200]
    snapshot = json.dumps({'results':results,'reference':reference},sort_keys=True)
    identity = sha256(token.encode()).hexdigest()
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
                if not order.get('Customer Contact','').endswith('@example.invalid'):
                    raise ValueError('A test TU must only link to fictional orders.')
            paths[tu], states[tu] = path, fields.get('Status Physical Location')
        for tu, changes in vendor_confirmation_updates(results, states).items():
            sandbox.request('PATCH',paths[tu],json={'fields':changes})
        db.execute('UPDATE confirmations SET complete=1 WHERE id=?',(identity,))
        db.commit()
    return 'Confirmation received'
