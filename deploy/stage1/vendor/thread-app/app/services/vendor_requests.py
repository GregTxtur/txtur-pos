"""Grouped vendor purchase request and response policy. No transport side effects."""
from collections import defaultdict
from datetime import date, timedelta
from hashlib import sha256
import hmac
import json
from secrets import token_urlsafe

from .order_materials import normalized, quantity


VENDOR_PROFILES = {
    'crypton': ('pickup', 'Account terms'), 'crypton home': ('pickup', 'Account terms'),
    'burch': ('ship', 'Account terms'), 'carroll leather': ('ship', 'ACH'),
    'moore & giles': ('pickup', 'Account terms'), 'moore and giles': ('pickup', 'Account terms'),
    'crypton mills': ('ship', 'Account terms'), 'culp': ('manual', 'Card on file'),
    'momtex': ('ship', 'ACH before release'),
}


def pickup_request(request):
    return request.get('fulfillment') == 'pickup'


def group_vendor_requests(sale_id, purchases, tu_by_key, sent_on, *, delivery_days=21):
    """A single purchase request per vendor and paid sale; every line has a TU."""
    if not sale_id or not isinstance(sent_on, date):
        raise ValueError('A sale and actual dispatch date are required.')
    groups = defaultdict(list)
    seen = set()
    for purchase in purchases:
        key = purchase['key']
        if key in seen:
            raise ValueError('Duplicate purchase identity.')
        seen.add(key)
        fields = purchase['fields']
        vendor = fields['Uph Vendor']
        tu = tu_by_key.get(key)
        if not tu or not quantity(fields['QT to Order, QT Received, QT counted at Restock']):
            raise ValueError('A valid TU and material quantity are required before a vendor request.')
        contacts = tuple(sorted(set(fields.get('Vendor Emails') or [])))
        if not contacts:
            raise ValueError('Vendor contact is missing.')
        groups[normalized(vendor)].append({
            'key':key,'tu':tu,'vendor':vendor,'contacts':contacts,
            'pattern':fields['Uph Type'],'color':fields['Uph Name'],
            'quantity':str(quantity(fields['QT to Order, QT Received, QT counted at Restock'])),
            'unit':fields['Yds or Hids'],'line_keys':purchase['line_keys'],
        })
    requests=[]
    for vendor,items in sorted(groups.items()):
        if len({i['contacts'] for i in items})!=1 or len({i['tu'] for i in items})!=len(items):
            raise ValueError('Conflicting recipient sets or duplicate TUs in one vendor request.')
        key=sha256(json.dumps([sale_id,vendor],separators=(',',':')).encode()).hexdigest()[:24]
        requests.append({'id':key,'sale_id':sale_id,'vendor':items[0]['vendor'],
            'contacts':list(items[0]['contacts']),'sent_on':sent_on.isoformat(),
            'fulfillment':VENDOR_PROFILES.get(items[0]['vendor'].casefold(), ('manual','Review'))[0],
            'payment_terms':VENDOR_PROFILES.get(items[0]['vendor'].casefold(), ('manual','Review'))[1],
            'needed_by':(sent_on+timedelta(days=delivery_days)).isoformat(),
            'items':sorted(items,key=lambda i:i['tu'])})
    return requests


def new_response_token():
    token=token_urlsafe(32)
    return token, sha256(token.encode()).hexdigest()


def valid_response_token(token, stored_digest):
    return bool(token and stored_digest and hmac.compare_digest(sha256(token.encode()).hexdigest(),stored_digest))


def request_email(request, response_url, receiving_address, billing_instructions, extra_instructions=''):
    """Plain-text email can be read and answered without opening a form."""
    deadline=date.fromisoformat(request['needed_by']).strftime('%B %d, %Y')
    pickup=pickup_request(request)
    deadline_label='Requested reservation ready for pickup' if pickup else 'Requested arrival at plant'
    lines=[f"Hi {request['vendor']} team,",'',
           f'Txtur Uph Order Request for {request["vendor"]}. {deadline_label}: {deadline}.','']
    for item in request['items']:
        amount=item['quantity'].rstrip('0').rstrip('.') if '.' in item['quantity'] else item['quantity']
        unit='yards' if item['unit']=='Yds Fabric' else 'square feet'
        lines.append(f"{item['tu']} — {item['pattern']} / {item['color']} — {amount} {unit}")
    lines+=['','Confirm each item here:',response_url,'',
            ('Reserve the material and provide the earliest pickup date. Please hold any item that cannot meet the requested date so we can review it.' if pickup else 'Please hold any item that cannot meet the requested date so we can review it. Enter the estimated ship date for delayed material.'), '',
            'Please include the TU numbers on the invoice and shipment.', billing_instructions, '',
            ('TXTUR will arrange pickup.' if pickup else 'Ship to:\n'+receiving_address)]
    if extra_instructions:lines+=['',extra_instructions]
    lines+=['','Thank you,','TXTUR Purchasing']
    return {'subject':f"TXTUR material request | {', '.join(i['tu'] for i in request['items'])}", 'body':'\n'.join(lines)}


def validate_vendor_response(request, responses):
    """A positive reply confirms timely plant arrival. Delays require a ship date."""
    sent = date.fromisoformat(request['sent_on'])
    pickup = pickup_request(request)
    deadline = date.fromisoformat(request['needed_by'])
    expected = {item['tu'] for item in request['items']}
    if set(responses) != expected:
        raise ValueError('Respond to every material on this request.')
    results = []
    for item in request['items']:
        answer = responses[item['tu']]
        status = answer.get('status')
        raw = answer.get('ship_date') or ''
        note = str(answer.get('note') or '').strip()[:1000]
        if status not in ('yes', 'later', 'unavailable', 'other'):
            raise ValueError('Choose a response for every material.')
        if pickup and status in ('yes','later') and not raw:
            raise ValueError('Enter the earliest pickup readiness date.')
        if status == 'later' and not raw:
            raise ValueError('Enter the estimated ship date for delayed material.')
        if status == 'other' and not note:
            raise ValueError('Describe the issue so the purchasing team can review it.')
        if status != 'later' and raw and not (pickup and status=='yes'):
            raise ValueError('An estimated ship date is only required for delayed material.')
        try:
            ship_date = date.fromisoformat(raw) if raw else None
        except ValueError:
            raise ValueError('Enter a valid estimated ship date.') from None
        if ship_date and ship_date < sent:
            raise ValueError('An estimated ship date cannot predate the request.')
        if pickup and status=='yes' and ship_date > deadline:
            status='later'
        result={'tu': item['tu'], 'status': status, 'ship_date': raw, 'note': note, 'review': status != 'yes' or bool(note)}
        if pickup:
            result['fulfillment']='pickup'
        results.append(result)
    return results


def sale_response_status(requests, responses_by_id, unresolved_inventory=False):
    pending=[];exceptions=[]
    for request in requests:
        response=responses_by_id.get(request['id'])
        if response is None:pending.append(request['vendor']);continue
        expected={i['tu'] for i in request['items']}
        if {item['tu'] for item in response}!=expected or len(response)!=len(expected):
            pending.append(request['vendor']);continue
        exceptions.extend({'vendor':request['vendor'],**item} for item in response if item['review'])
    return {'pending_vendors':pending,'exceptions':exceptions,'customer_update_ready':not pending and not exceptions and not unresolved_inventory}
