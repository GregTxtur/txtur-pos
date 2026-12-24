"""Side-effect-free material allocation and purchase planning for paid B2C orders.
Each purchase is a single TU per material per sale. Existing stock is allocated
only when the sale specifies an individual TU that covers the full requirement.
"""
from collections import defaultdict
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from hashlib import sha256
import json
import re


def normalized(value):
    return re.sub(r'[^a-z0-9]', '', str(value or '').casefold())


def quantity(value):
    try:
        amount = Decimal(str(value))
    except (ValueError, InvalidOperation):
        return None
    return amount if amount.is_finite() and amount > 0 else None


def material_key(item):
    return tuple(normalized(item.get(field)) for field in ('vendor', 'pattern', 'color', 'unit'))


def request_key(sale_id, material, source, tu=None):
    payload = json.dumps([sale_id, material, source, tu], separators=(',', ':'))
    return 'TU-' + sha256(payload.encode()).hexdigest()[:24]


@dataclass(frozen=True)
class Plan:
    allocations: list
    purchases: list
    review: dict


def plan_materials(*, sale_id, paid, lines, stock, vendor_contacts, needed_by=None, paid_date=None):
    if not paid or not sale_id:
        return Plan([], [], {})
    groups = defaultdict(list)
    review = {}
    def flag(group, reason):
        for line in group:
            review[line['key']] = reason
    keys = [line['key'] for line in lines]
    if len(set(keys)) != len(keys):
        raise ValueError('Duplicate immutable order line keys')
    for line in lines:
        material = line.get('material')
        if material is None:
            continue
        key = material_key(material)
        if not all(key) or any(x in ('tbd', 'tobedetermined') for x in key):
            flag([line], 'Complete the upholstery selection before allocating or purchasing material.')
            continue
        source, tu = line.get('source'), line.get('tu')
        if (source == 'inventory' and not tu) or (source == 'purchase' and tu) or source not in ('inventory','purchase'):
            flag([line], 'Confirm whether this line uses a new purchase or a selected inventory TU.')
            continue
        groups[(key, source, tu)].append(line)
    allocations, purchases = [], []
    for (key, source, selected_tu), group in groups.items():
        material = group[0]['material']
        if key[0] == 'com':
            flag(group, 'Customer-owned material requires its separate COM process.')
            continue
        amounts = [quantity(item.get('required')) for item in group]
        if not all(amounts):
            flag(group, 'Verify the total material quantity for every line using this material.')
            continue
        total = sum(amounts, Decimal(0))
        ids = {item['material'].get('id') for item in group if item['material'].get('id')}
        if len(ids) > 1:
            flag(group, 'Conflicting material identities for the same material name.')
            continue
        line_keys = [item['key'] for item in group]
        if source == 'inventory' and selected_tu:
            matches = [row for row in stock if row.get('tu') == selected_tu]
            if len(matches) != 1:
                flag(group, 'The selected TU cannot be uniquely identified.')
                continue
            row = matches[0]
            available = quantity(row.get('unallocated'))
            if row.get('status') != 'Plant' or row.get('category') == 'COM' or material_key(row) != key or not available or available < total or (ids and row.get('id') and row['id'] not in ids):
                flag(group, 'The selected TU no longer covers the entire material requirement at the plant. Confirm a replacement or purchase new material.')
                continue
            allocations.append({'key':request_key(sale_id,key,source,selected_tu), 'tu':selected_tu, 'line_keys':line_keys, 'quantity':str(total), 'remaining':str(available-total)})
            continue
        if source != 'purchase' or selected_tu:
            flag(group, 'Confirm whether this material is a new purchase or a selected inventory TU.')
            continue
        contacts = vendor_contacts.get(key[0])
        if not contacts or not needed_by or not paid_date:
            flag(group, 'Confirm vendor contact, paid date and material needed-by date before releasing the material purchase.')
            continue
        request = request_key(sale_id,key,source)
        fields = {'Inv Category':'Cut Ydg Inv.', 'Status Physical Location':'Pending', 'Uph Vendor':material['vendor'],
                  'Uph Type':material['pattern'], 'Uph Name':material['color'],
                  'Yds or Hids':'Sqft Leather' if key[3] == 'sqft' else 'Yds Fabric',
                  'QT to Order, QT Received, QT counted at Restock':float(total),
                  'NEED By/ ETA/Received Date':needed_by,
                  'Vendor Emails':list(contacts)}
        if key[3] not in ('yd','sqft'):
            flag(group, 'Unsupported purchasing unit; confirm the material order quantity.');continue
        if ids:
            fields['Spec Material ID']=next(iter(ids))
        purchases.append({'key':request,'line_keys':line_keys,'quantity':str(total),'fields':fields})
    return Plan(allocations,purchases,review)
