"""Authenticated paid-sale planning. The caller supplies sandbox catalog snapshots.

This module never sends vendor mail, updates production status, or calls a live
Airtable account. The complete plan is constructed before a writer runs.
"""
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation
import base64
import hashlib
import hmac
import json
import re

from .order_materials import plan_materials, normalized, quantity

HOLD = 'Confirming Product Spec'
DELIVERY = {
    ('roanoke', 'pickup'): 'Pickup at 9th St',
    ('roanoke', 'delivery'): 'Txtur Local Delivery',
    ('richmond', 'pickup'): 'RVA Showroom',
    ('richmond', 'delivery'): 'RVA Local Delivery',
}
DELIVERY_LABELS = {
    'Pickup at 9th St': 'ROA Pick Up (9th Street)',
    'Txtur Local Delivery': 'ROA Delivery',
    'RVA Showroom': 'RVA Pick Up (Showroom)',
    'RVA Local Delivery': 'RVA Delivery',
    'Txtur Regional Delivery': 'Regional Delivery',
    'Txtur Day-Trip Delivery': 'Day-Trip Delivery',
}
VENDORS = {
    'crypton home performance fabric': 'Crypton', 'crypton home': 'Crypton',
    'burch fabric': 'Burch', 'carroll leather': 'Carroll Leather',
    'moore & giles leather': 'Moore & Giles',
}
IDENTITY_WORDS = {'a','the','in','of','with','over','seat','deep','modular','unit','inch','inches','left','right','arm','standard','large','long','wide','chair','sofa','sectional','lounge','table','ottoman','stool','loveseat','round','square','taper','frame','wood','leg','beech','oak','walnut','and','swivel'}

def identity_words(title):
    return set(re.findall(r'[a-z]+',str(title).casefold()))-IDENTITY_WORDS

FILL = {'Spring Core': '(CU) Spring Core, Synthetic Casing Purchased Seat',
        'High-Tech Foam': 'Made Foam Seat Cushion'}


def verify_payment_event(raw, signature, secret):
    if not secret or not signature:
        return False
    digest = base64.b64encode(hmac.new(secret.encode(), raw, hashlib.sha256).digest()).decode()
    return hmac.compare_digest(digest, signature)


def properties(line):
    attrs = {}
    for item in line.get('properties') or []:
        key = item.get('name')
        if not key or key in attrs:
            raise ValueError('Missing or duplicate Shopify line property.')
        attrs[key] = str(item.get('value') or '')
    return attrs


def cents(value):
    try:
        amount = Decimal(str(value)) * 100
    except (InvalidOperation, ValueError):
        raise ValueError('Invalid paid line price.') from None
    if not amount.is_finite() or amount < 0 or amount != amount.to_integral_value():
        raise ValueError('Invalid paid line price.')
    return int(amount)


def row_key(shopify_order, line_id):
    return 'TL-' + hashlib.sha256(json.dumps([str(shopify_order), str(line_id)]).encode()).hexdigest()[:28]


def paid_order_plan(raw, *, signature, secret, paid_date, products, staff, stock,
                    vendor_contacts, choices, needed_by):
    """Return a complete phase-one plan from a signed Shopify orders/paid body.

    paid_date must be the independently verified successful payment date, not the
    creation date of a pending payment link. Catalog/staff snapshots provide IDs.
    """
    if not verify_payment_event(raw, signature, secret):
        raise ValueError('Shopify signature did not verify.')
    order = json.loads(raw)
    tags = order.get('tags') or []
    if isinstance(tags, str):
        tags = [tag.strip() for tag in tags.split(',')]
    if order.get('financial_status') != 'paid' or order.get('cancelled_at') or 'TXTUR POS' not in tags:
        return None
    if not order.get('id') or not order.get('name') or order.get('currency') != 'USD':
        raise ValueError('Paid sale identity or currency is invalid.')
    paid = date.fromisoformat(paid_date)
    lines = order.get('line_items') or []
    if not lines or any(not line.get('id') for line in lines):
        raise ValueError('Paid sale is missing immutable line identities.')
    if len({line['id'] for line in lines}) != len(lines):
        raise ValueError('Paid sale contains duplicated Shopify line IDs.')
    parsed = [(line, properties(line)) for line in lines]
    sale_ids = {attrs.get('TXTUR Sale ID') for _, attrs in parsed}
    if len(sale_ids) != 1 or not next(iter(sale_ids)):
        raise ValueError('Paid sale needs a single verified Sales ID before entry.')
    sale_id = next(iter(sale_ids))
    by_sku = defaultdict(list)
    for record in products:
        by_sku[str(record['fields'].get('Vendor Job# Basic') or '').strip().upper()].append(record)
    rows, materials = [], []
    customer = order.get('customer') or {}
    address = order.get('shipping_address') or {}
    for line, attrs in parsed:
        review = []
        key = row_key(order['id'], line['id'])
        qty = line.get('quantity')
        if type(qty) is not int or qty < 1:
            raise ValueError('Invalid paid quantity.')
        amount = cents(line.get('price')) * qty - cents(line.get('total_discount') or '0')
        if amount < 0 or amount % qty:
            raise ValueError('Paid line requires an exact per-unit price breakdown.')
        title = str(line.get('title') or '').strip()
        if not title:
            raise ValueError('Paid product title missing.')
        fields = {'Thread Entry Key': key, 'Entry Status': HOLD, 'Paid Date': paid.isoformat(),
                  'Payment': 'Paid in Full', 'Sale ID': sale_id,
                  'Shopify # /Chervan P.O.#': str(order['name']).lstrip('#'),
                  'Product Name': title, 'QTY': qty, 'Sold/Unit': amount / qty / 100,
                  'Full Product Configuration': '\n'.join(f'{k}: {v}' for k,v in attrs.items())}
        def assign(name, value):
            if not value:
                return
            allowed = choices.get(name)
            if allowed is not None and not set(value if isinstance(value,list) else [value]) <= set(allowed):
                review.append(f'Unmapped {name}: {value}')
            else:
                fields[name] = value
        name = ' '.join(str(customer.get(k) or address.get(k) or '').strip() for k in ('first_name','last_name')).strip()
        assign('Customer Name', name)
        assign('Customer Phone', order.get('phone') or customer.get('phone') or address.get('phone'))
        assign('Customer Contact', order.get('email') or customer.get('email'))
        if not name or not fields.get('Customer Contact'):
            review.append('Confirm customer name and email.')
        market, fulfillment = attrs.get('TXTUR Showroom'), attrs.get('TXTUR Fulfillment')
        if market in ('roanoke','richmond'):
            assign('Sold Location', market.title())
        else:
            review.append('Confirm the selling showroom.')
        delivery = DELIVERY.get((market,fulfillment)) or {
            'regional':'Txtur Regional Delivery','daytrip':'Txtur Day-Trip Delivery','ltl':'LTL Carrier'}.get(fulfillment)
        if fulfillment == 'delivery':
            if attrs.get('TXTUR Manual Delivery') == 'Yes':
                delivery = None
                review.append('Confirm delivery method for the custom delivery charge.')
            elif attrs.get('TXTUR Delivery fee'):
                fee = quantity(attrs['TXTUR Delivery fee'])
                if fee == Decimal(495):
                    delivery = 'Txtur Day-Trip Delivery'
                elif fee == Decimal(295) and not (market == 'richmond' and normalized(address.get('city')) == 'richmond' and address.get('province_code') == 'VA'):
                    delivery = 'Txtur Regional Delivery'
                elif fee not in (Decimal(95),Decimal(295)):
                    delivery = None
        if delivery:
            # The live base has renamed values; older isolated bases may still expose their aliases.
            preferred=DELIVERY_LABELS.get(delivery,delivery)
            allowed=choices.get('Delivery Type')
            assign('Delivery Type',preferred if allowed is None or preferred in allowed else delivery)
        else:
            review.append('Confirm delivery type.')
        if address:
            assign('Delivery Address', ', '.join(str(address.get(k)) for k in ('address1','address2','city','province','zip') if address.get(k)))
        if fulfillment != 'pickup' and not fields.get('Delivery Address'):
            review.append('Confirm delivery address.')
        owner = attrs.get('TXTUR Sale Owner','')
        owner_matches = [r for r in staff if normalized(r['fields'].get('Name')) == normalized(owner)]
        if not owner_matches and owner:
            owner_matches = [r for r in staff if normalized(r['fields'].get('Name')) == normalized(owner.split(' ')[0])]
        if len(owner_matches) == 1:
            fields['Sales Staff Link'] = [owner_matches[0]['id']]
            assign('Sales Contact', [owner_matches[0]['fields']['Name']])
        else:
            review.append('Confirm primary sales owner.')
        if attrs.get('TXTUR Owner Email'):
            assign('POC Email', [attrs['TXTUR Owner Email']])
        else:
            review.append('Confirm sales owner email.')
        sku = attrs.get('Factory tabletop SKU') or attrs.get('Factory SKU')
        matches = by_sku.get(str(sku or '').upper(), [])
        if sku and len(matches) == 1:
            product = matches[0]['fields']
            tabletop = bool(attrs.get('Factory tabletop SKU'))
            title_names = identity_words(title)
            catalog_names = identity_words(product.get('Product Name'))
            expected_wood = {'German Beech':'European Beech (EB)','German Beech LVL':'LVL European Beech','White Oak':'Oak','Walnut':'Walnut (WA)'}.get(attrs.get('Tabletop material'))
            mismatch = ((not tabletop and title_names and catalog_names and not title_names & catalog_names) or
                        (tabletop and expected_wood and product.get('Wood Species') and product['Wood Species'] != expected_wood))
            if mismatch:
                review.append('Engineering review: factory SKU conflicts with the selected product or tabletop material.')
                fields['Suggested SKU'] = sku
            else:
                fields['Product Data Link'] = [matches[0]['id']]
        else:
            review.append('Engineering review: no unique verified factory SKU for this configuration.')
            if sku:
                fields['Suggested SKU'] = sku
        if attrs.get('Factory review'):
            review.append(attrs['Factory review'])
        if not fields.get('Product Data Link') and any(k.startswith('Component ') for k in attrs):
            review.append('Modular factory component breakdown requires engineering approval.')
        if attrs.get('Custom cut'):
            fields['Customizations'] = 'Table cut: ' + attrs['Custom cut']
        elif attrs.get('Tabletop'):
            fields['Customizations'] = 'Tabletop cut/size: ' + attrs['Tabletop']
        assign('Finish Wood', attrs.get('Finish'))
        assign('Kickplate', attrs.get('Kickplate'))
        leg = attrs.get('Leg shape') or attrs.get('Leg style')
        wood = {'German Beech':'Beech','White Oak':'Oak','Walnut':'Walnut'}.get(attrs.get('Wood species'))
        if leg:
            taper = re.fullmatch(r'(5¼|7)″ (Round|Square) Taper', leg)
            if taper and wood:
                size = '5 1/4"' if taper[1] == '5¼' else '7"'
                assign('Leg Style', f'{size} {wood} {taper[2]} Taper')
            elif leg == 'Block Leg' and wood:
                assign('Leg Style', 'Rectangle Bed/Block Leg '+wood)
            elif leg == 'Matte Black Steel':
                kind = next((x for x in ('Dining Table','Coffee Table','Side Table') if x.lower() in title.lower()),None)
                options = choices.get('Leg Style', [])
                target = normalized(f'{kind} Leg Metal - Stance') if kind else ''
                match = next((v for v in options if normalized(v)==target),None)
                if match: assign('Leg Style',match)
                else: review.append('Confirm metal leg style.')
                assign('Metal Finish','Matte Black')
            elif leg.startswith('Wood · '):
                kind = next((x for x in ('Dining Table','Coffee Table','Side Table') if x.lower() in title.lower()),None)
                species = {'German Beech':'Beech','White Oak':'Oak','Walnut':'Walnut'}.get(leg.split(' · ',1)[1])
                target = normalized(f'{kind} Leg {species} - Lift') if kind and species else ''
                match = next((v for v in choices.get('Leg Style',[]) if normalized(v)==target),None)
                if match: assign('Leg Style',match)
                else: review.append('Confirm wood table leg style.')
            elif leg != 'Integrated Frame and Legs':
                assign('Leg Style',leg)
        if attrs.get('Seat feel'):
            fill=FILL.get(attrs['Seat feel'])
            if fill:
                assign('Seat Cushion Fill (Modifies Job#)',fill)
                if re.search(r'\b(shelter|sleek|sway|roll|clip|block)\b',title,re.I):
                    assign('Back Cushion Fill','Synthetic Down Back Purchased Cushion (Hypallergenic)')
            else:
                review.append('Confirm seat cushion fill.')
        incomplete = False
        if attrs.get('Upholstery') or attrs.get('Material source'):
            vendor = attrs.get('Upholstery vendor') or VENDORS.get(attrs.get('Upholstery','').casefold())
            swatch = attrs.get('Swatch','').split(' · ',1)
            pattern = attrs.get('Upholstery type') or (swatch[0] if len(swatch)==2 else '')
            color = attrs.get('Upholstery color') or (swatch[1] if len(swatch)==2 else '')
            unit = attrs.get('Material unit')
            per_unit = quantity(attrs.get('Material per unit'))
            required = quantity(attrs.get('Material requirement'))
            if per_unit and (not required or abs(required-per_unit*qty)>Decimal('0.000001')):
                review.append('Material quantity disagrees with the paid price group.')
                required = None
            incomplete = any(normalized(v) in ('','tbd','tobedetermined') for v in (vendor,pattern,color))
            if incomplete:
                review.append('Complete the upholstery selection before submission.')
            if not required or not per_unit or unit not in ('yd','sq ft'):
                review.append('Verify the total Matrix material requirement.')
            if vendor: assign('Uph Vendor',[vendor])
            assign('Uph Type',pattern); assign('Uph Name',color)
            if unit in ('yd','sq ft'):
                assign('Uph Mat','SQFT Leather' if unit=='sq ft' else 'Yds Fabric')
            if required: fields['yds/sqft used'] = float(required)
            source = {'Plant inventory':'inventory','Purchase new':'purchase'}.get(attrs.get('Material source'))
            if not incomplete and required and per_unit and unit in ('yd','sq ft'):
                materials.append({'key':key,'source':source,'tu':attrs.get('Material TU') or None,
                                  'required':str(required),'material':{'vendor':vendor,'pattern':pattern,'color':color,'unit':unit,'id':attrs.get('Material ID')}})
        if not incomplete:
            fields['Submission Date'] = paid.isoformat()
            fields['Requested Delivery Date'] = (paid+timedelta(weeks=6)).isoformat()
        rows.append({'key':key,'fields':fields,'review':review})
    if order.get('subtotal_price') is not None:
        paid_subtotal = sum(cents(str(row['fields']['Sold/Unit'])) * row['fields']['QTY'] for row in rows)
        if paid_subtotal != cents(order['subtotal_price']):
            raise ValueError('Paid merchandise subtotal disagrees with line totals.')
    plan = plan_materials(sale_id=sale_id,paid=True,lines=materials,stock=stock,
                          vendor_contacts=vendor_contacts,needed_by=needed_by,paid_date=paid_date)
    for row in rows:
        if row['key'] in plan.review:
            row['review'].append(plan.review[row['key']])
        if row['review']:
            row['fields']['Review Note']='\n'.join(dict.fromkeys(row['review']))
    return {'sale_id':sale_id,'order_id':str(order['id']),'rows':rows,
            'allocations':plan.allocations,'purchases':plan.purchases,
            'status':HOLD}
