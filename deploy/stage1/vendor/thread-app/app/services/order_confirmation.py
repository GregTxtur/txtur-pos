"""Prepare a branded receipt from the verified paid order and its saved Spec quote."""
from datetime import date
from html import escape
import json
from pathlib import Path
import re
from urllib.parse import urlencode, urljoin, urlsplit

from .paid_order_entry import cents, properties

CARE = (
    ("Crypton Home Fabrics", "Engineered for performance and stain resistance. Clean spills promptly and follow Crypton’s recommended cleaning instructions. Protect fabric from harsh chemicals, abrasive cleaners, excessive heat and prolonged direct sunlight."),
    ("Burch Fabrics", "Regular cleaning helps preserve the appearance and longevity of upholstered fabrics. Blot spills promptly, vacuum regularly using an appropriate upholstery attachment, and follow the cleaning instructions specific to your selected fabric. Avoid excessive scrubbing and incompatible cleaning products."),
    ("Carroll Leather / Moore & Giles Leather", "Natural leather is durable and develops character and patina with use. Protect it from moisture, oils, harsh or abrasive cleaners, excessive heat and prolonged direct sunlight. Blot spills promptly and follow the manufacturer’s recommended care instructions for your selected leather. Variations in grain, markings, color and aging are inherent characteristics of genuine leather and are not considered defects."),
    ("German Beech LVL", "The hardwax-oil finish requires appropriate Osmo or hardwax-oil cleaning and maintenance products. Protect the surface from standing moisture, excessive heat, harsh chemicals and abrasive cleaners. Natural wood grain and color vary and may evolve with age and light exposure."),
    ("Reverse-Varnished Wood", "Clean with a soft, lightly dampened cloth and wipe away spills promptly. Protect from scratches, impacts, standing moisture, excessive heat and prolonged direct sunlight. Avoid abrasive cleaners, solvents, alcohol and harsh chemicals. Color and appearance may change naturally with time."),
)


def order_email(order):
    return str(order.get('email') or (order.get('customer') or {}).get('email') or '').strip().casefold()


def eligible_order(order):
    tags = order.get('tags') or []
    if isinstance(tags,str):
        tags = [tag.strip() for tag in tags.split(',')]
    return ('TXTUR POS' in tags and order.get('financial_status') == 'paid'
            and not order.get('cancelled_at') and str(order.get('id','')).isdigit()
            and bool(order.get('name')) and order.get('currency') == 'USD')


def load_paid_quote(order, directory):
    """Bind the Shopify order, immutable payment record, quote revision, and net amounts."""
    if not eligible_order(order):
        raise ValueError('Only completed Spec payments are eligible.')
    lines = order.get('line_items') or []
    if not lines or len({line.get('id') for line in lines}) != len(lines):
        raise ValueError('Paid order lines are invalid.')
    parsed = [(line,properties(line)) for line in lines]
    numbers = {attrs.get('TXTUR Quote') for _,attrs in parsed}
    if len(numbers) != 1:
        raise ValueError('The payment must match one saved quote.')
    number = next(iter(numbers))
    if not isinstance(number,str) or not re.fullmatch(r'QT-[a-f0-9-]{36}',number):
        raise ValueError('The paid quote identity is invalid.')
    directory = Path(directory)
    record = json.loads((directory/(number+'.json')).read_text())
    payment = json.loads((directory/(number+'.payment')).read_text())
    if record.get('number') != number or payment.get('orderId') != 'gid://shopify/Order/'+str(order['id']):
        raise ValueError('The saved payment is not the paid Shopify order.')
    if payment.get('order') != order.get('name'):
        raise ValueError('The Shopify order number differs from the quote payment.')
    cart = record['cart']
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',order_email(order)) or order_email(order) != str(cart['customer']['email']).strip().casefold():
        raise ValueError('The paid customer differs from the saved quote.')
    groups = {}
    for line, attrs in parsed:
        revision = attrs.get('TXTUR Quote Revision')
        if revision is not None and revision != str(record['revision']):
            raise ValueError('The paid revision differs from the saved quote.')
        if not str(attrs.get('TXTUR Line','')).isdigit():
            raise ValueError('The paid line has no quote line identity.')
        index = int(attrs['TXTUR Line']) - 1
        qty = line['quantity']
        if type(qty) is not int or qty < 1:
            raise ValueError('The paid quantity is invalid.')
        amount = cents(line['price'])*qty-cents(line.get('total_discount') or '0')
        if amount < 0:
            raise ValueError('The paid line amount is invalid.')
        entry = groups.setdefault(index,{'quantity':0,'net':0,'titles':set()})
        entry['quantity'] += qty
        entry['net'] += amount
        entry['titles'].add(line['title'])
    pricing = record['pricing']
    if set(groups) != set(range(len(cart['lines']))) or len(pricing['lineNets']) != len(cart['lines']):
        raise ValueError('The paid lines differ from the saved quote.')
    for index,line in enumerate(cart['lines']):
        group = groups[index]
        if group['quantity'] != line.get('quantity',1) or group['net'] != pricing['lineNets'][index] or group['titles'] != {line['title']}:
            raise ValueError('A paid line differs from the saved quote.')
    subtotal = cents(order['subtotal_price'])
    tax = cents(order['total_tax'])
    total = cents(order['total_price'])
    shipping = total-subtotal-tax
    if (subtotal != cents(record['subtotal']) or subtotal != sum(group['net'] for group in groups.values())
            or tax != cents(record['tax']) or shipping != pricing['deliveryNet']
            or cents(order.get('total_outstanding') or '0') != 0):
        raise ValueError('Paid totals differ from the saved quote.')
    reference = payment.get('reviewLink')
    if isinstance(reference,str) and reference.startswith(f'{number}.{record["revision"]}.'):
        record['confirmationReviewLink'] = reference
    return record, {'subtotal':subtotal,'tax':tax,'delivery':shipping,'total':total}


def asset_url(source, origin):
    if not isinstance(source,str) or not source:
        return ''
    url = urljoin(origin+'/',source)
    parts = urlsplit(url)
    if (parts.scheme,parts.netloc) != (urlsplit(origin).scheme,urlsplit(origin).netloc) or not parts.path.startswith(('/img/','/configurator/')):
        return ''
    return url


def money(amount):
    return f'${amount/100:,.2f}'


def detail_rows(pairs):
    return ''.join('<tr><td style="padding:5px 0;border-top:1px solid #e0e6df;font-weight:600;color:#53615b">'+escape(str(label))+
                   '</td><td align="right" style="padding:5px 0;border-top:1px solid #e0e6df">'+escape(str(value))+'</td></tr>'
                   for label,value in pairs if value is not None)


def render_confirmation(order,record,totals,paid_date,origin):
    """Render the same customer-facing selections as the quote without another payment link."""
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+',origin):
        raise ValueError('Configure the public HTTPS Spec origin.')
    cart = record['cart']
    products = []
    for index,line in enumerate(cart['lines']):
        photo = asset_url(line.get('photo'),origin)
        details = [(label,value) for label,value in line.get('details',[])
                   if label not in {'Item note','Material source','Factory SKU','Material TU','Material ID'}]
        thumbs = []
        for thumb in line.get('thumbnails',[]):
            src = asset_url(thumb.get('src'),origin)
            if src:
                thumbs.append('<span style="display:inline-block;margin:8px 10px 0 0"><img src="'+escape(src,quote=True)+'" width="36" height="36" alt="" style="vertical-align:middle;border-radius:4px"> '+escape(str(thumb.get('label','')) )+'</span>')
        products.append('<table width="100%" cellspacing="0" cellpadding="0" style="border:1px solid #d3ddd4;border-radius:6px;margin-bottom:16px"><tr><td style="padding:12px 15px;background:#e5ede4;font-weight:650">'+escape(line['title'])+' · Qty '+str(line.get('quantity',1))+
            '</td><td align="right" style="padding:12px 15px;background:#e5ede4;font-weight:650;white-space:nowrap">'+money(record['pricing']['lineNets'][index])+'</td></tr><tr><td colspan="2" style="padding:15px">'+
            ('<img width="140" src="'+escape(photo,quote=True)+'" alt="Reference image" style="float:left;max-width:34%;height:auto;margin:0 15px 10px 0">' if photo else '')+
            '<table width="'+('64%' if photo else '100%')+'" cellspacing="0" cellpadding="0" style="font-size:13px">'+detail_rows(details)+'</table><div style="clear:both;font-size:12px;color:#53615b">'+''.join(thumbs)+'</div></td></tr></table>')
    care = ''.join('<div style="padding:15px 16px;margin:0 0 12px;border:1px solid #d4dfd9;border-radius:7px;background:#fbfcfa"><h3 style="margin:0 0 5px;color:#2f493d;font-size:16px">'+escape(title)+'</h3><p style="margin:0;font-size:14px">'+escape(body)+'</p></div>' for title,body in CARE)
    pricing = record['pricing']
    rows = [('Merchandise',money(pricing['gross']))]
    if pricing.get('merchandiseDiscount'):
        rows.append(('Merchandise adjustments','−'+money(pricing['merchandiseDiscount'])))
    rows += [('Delivery & installation',money(totals['delivery'])),('Tax',money(totals['tax'])),('Order total',money(totals['total'])),('Amount paid',money(totals['total'])),('Balance due',money(0))]
    address = cart.get('address') or {}
    fulfillment = 'Roanoke warehouse pickup' if cart['fulfillment']=='pickup' else 'Delivery & installation · '+', '.join(str(address[k]) for k in ('street','city','state','zip') if address.get(k))
    number = escape(str(order['name']))
    day = date.fromisoformat(str(paid_date)).strftime('%B %d, %Y')
    complete = ''
    if record.get('confirmationReviewLink'):
        url = origin+'/configurator/quote-review.html#'+urlencode({'quote':record['confirmationReviewLink'],'view':'1'})
        complete = '<p style="text-align:center"><a style="color:#365a48" href="'+escape(url,quote=True)+'">View complete order configuration and drawings</a></p>'
    return ('<html><body><div style="font:15px/1.5 Arial,sans-serif;color:#19241f;max-width:680px;margin:auto;padding:24px">'
            '<p style="font-size:26px;letter-spacing:4px;font-weight:bold;color:#2f493d;margin:0 0 12px">TXTUR</p><h1 style="font-size:27px;margin:0">Your order is confirmed</h1>'
            '<p>Thank you for choosing TXTUR. We’ve received your payment, and your order is now being submitted to our plant in Roanoke, Virginia.</p>'
            '<table width="100%" cellpadding="12" cellspacing="0" style="border:1px solid #c6d6ca;background:#edf3ee;border-radius:6px"><tr><td><strong>Paid in full</strong></td><td align="right">Order '+number+'</td></tr></table>'
            '<p style="padding:12px 0;border-bottom:1px solid #d4dfd9"><strong>Customer:</strong> '+escape(str(cart['customer'].get('name') or cart['customer']['email']))+'<br><strong>Payment received:</strong> '+day+'<br><strong>Fulfillment:</strong> '+escape(fulfillment)+'</p>'
            '<div style="margin:0 0 22px;padding:17px 19px;background:#f7f4eb;border:1px solid #ddd3b9;border-left:4px solid #85724c;border-radius:5px">'
            '<h2 style="margin:0 0 6px;font-size:18px;color:#423c2b">Please review your order within 48 hours</h2>'
            '<p style="margin:0 0 8px">Please check the items, quantities, dimensions, upholstery, finishes and fulfillment details below. If anything appears incorrect, please reply to this email within 48 hours. This allows us to make any necessary corrections while your order is still in the early stages of production.</p>'
            '<p style="margin:0;font-size:14px;color:#5a543e">If everything looks correct, no response is needed. We will proceed with your order as specified.</p></div>'+
            ''.join(products)+'<table width="100%" cellspacing="0" cellpadding="6" style="background:#edf3ee;border-radius:7px;margin:24px 0">'+detail_rows(rows)+'</table>'
            +complete+'<h2 style="font-size:22px;margin:24px 0 7px">Caring for your furniture</h2><p style="color:#53615b">Our materials are chosen for lasting performance and natural character. The care guidance below will help protect your furniture and preserve its appearance over time.</p>'+care+
            '<p style="font-size:12px;color:#53615b;text-align:center">TXTUR · Made to order in Roanoke, Virginia</p></div></body></html>')
