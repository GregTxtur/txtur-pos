"""Live Airtable order entry. Installed switched off; see paid_order_live for the two switches that allow it.

It can add order rows held at Confirming Product Spec and Pending material rows, and edit only rows it added.
It never changes the base's design, never releases a row, and never writes a status that emails a vendor.
"""
from .airtable_order_sandbox import OrderSandbox
from .paid_order_entry import HOLD

LIVE_BASE = 'app0XMkG4uX35gfSt'
ORDERS, MATERIALS = 'Active Orders', 'Active Fabric Inventory'
# The live base renamed these. Matching on the permanent field ID survives another rename.
NAMES = {ORDERS: {'fldtTtZXzN0HXx7Rw': 'Paid Date', 'fldnXq6VPQpN0u6tT': 'Submission Date',
                  'fldUfL5vvJJkmZB09': 'Requested Delivery Date', 'flduEKdpAyZHH0tFv': 'Review Note'}, MATERIALS: {}}
NEEDED = {ORDERS: {'Thread Entry Key', 'Entry Status', 'Paid Date', 'Payment', 'Sale ID', 'Shopify # /Chervan P.O.#',
                   'Product Name', 'QTY', 'Sold/Unit', 'Full Product Configuration', 'Suggested SKU', 'Customer Name',
                   'Customer Phone', 'Customer Contact', 'Delivery Type', 'Delivery Address', 'Sales Staff Link',
                   'Product Data Link', 'POC Email', 'yds/sqft used', 'Fabric Inventory & Allocation', 'Review Note'},
          MATERIALS: {'Thread Entry Key', 'TU Autonumber', 'Unallocated QT', 'Status Physical Location', 'Inv Category',
                      'Uph Vendor', 'Uph Type', 'Uph Name', 'Yds or Hids', 'Spec Material ID', 'Linked Active Orders',
                      'QT to Order, QT Received, QT counted at Restock'}}
CHOICES = {(ORDERS, 'Entry Status'): {HOLD}, (ORDERS, 'Payment'): {'Paid in Full'},
           (MATERIALS, 'Status Physical Location'): {'Pending', 'Plant'}}


def fictional(fields):
    return str(fields.get('Customer Contact') or '').casefold().endswith('@example.invalid')


class LiveOrders(OrderSandbox):
    def __init__(self, token, *, client=None):
        if not token:
            raise ValueError('The live order-entry key is not installed.')
        super().__init__(token, client=client)
        self.base_id = LIVE_BASE

    def schema(self):
        tables = {t['name']: t for t in super().request('GET', f'/meta/bases/{self.base_id}/tables')['tables']}
        self.outgoing, self.incoming = {}, {}
        for name, known in NAMES.items():
            table = tables.get(name)
            if not table:
                continue
            renamed = {known[f['id']]: f['name'] for f in table['fields'] if f['id'] in known}
            for field in table['fields']:
                field['name'] = known.get(field['id'], field['name'])
            self.outgoing[table['id']] = renamed
            self.incoming[table['id']] = {live: plain for plain, live in renamed.items()}
        self.tables = tables
        return tables

    def readiness(self):
        """Plain-language list of what the base still lacks. Reading only; a person makes the changes in Airtable."""
        missing = []
        for table, names in NEEDED.items():
            fields = {f['name']: f for f in self.tables.get(table, {}).get('fields', [])}
            missing += [f'{table} needs a field named "{name}"' for name in sorted(names - set(fields))]
            for (owner, name), values in CHOICES.items():
                if owner == table and name in fields:
                    missing += [f'{table}, {name} needs the choice "{value}"' for value in sorted(values - self.choices(table, name))]
        for table in ('Product Data', 'Sales Staff B2C'):
            if table not in self.tables:
                missing.append(f'The table "{table}" is missing')
        return missing

    def choices(self, table, name):
        field = next((f for f in self.tables[table]['fields'] if f['name'] == name), {})
        return {c['name'] for c in (field.get('options') or {}).get('choices', [])}

    def request(self, method, path, **kwargs):
        parts = path.split('/')
        table = parts[2] if len(parts) > 2 and parts[1] == self.base_id else ''
        out, back = getattr(self, 'outgoing', {}).get(table, {}), getattr(self, 'incoming', {}).get(table, {})
        rename = lambda fields, names: {names.get(k, k): v for k, v in fields.items()}
        if 'params' in kwargs:
            kwargs['params'] = [(k, out.get(v, v) if k == 'fields[]' else v) for k, v in kwargs['params']]
        if 'json' in kwargs:
            body = dict(kwargs['json'])
            if 'fields' in body:
                body['fields'] = rename(body['fields'], out)
            if 'records' in body:
                body['records'] = [{**r, 'fields': rename(r['fields'], out)} for r in body['records']]
            kwargs['json'] = body
        result = super().request(method, path, **kwargs)
        for record in [result, *result.get('records', [])] if back else []:
            if 'fields' in record:
                record['fields'] = rename(record['fields'], back)
        return result

    def ensure_key(self, table):
        raise ValueError('Live fields are added by a person in Airtable.')

    def upsert(self, table, fields):
        if table not in (ORDERS, MATERIALS) or not fields.get('Thread Entry Key'):
            raise ValueError('Live entry requires a stable identity.')
        if table == ORDERS and (fields.get('Entry Status') != HOLD or fictional(fields)):
            raise ValueError('Live orders are entered only as Confirming Product Spec, and never for test customers.')
        if table == MATERIALS and fields.get('Status Physical Location') != 'Pending':
            raise ValueError('New live material rows must be Pending.')
        match = [r for r in self.records(table, ['Thread Entry Key']) if r['fields'].get('Thread Entry Key') == fields['Thread Entry Key']]
        if len(match) > 1:
            raise RuntimeError('Duplicate entry identity in Airtable.')
        if match:
            return match[0]['id']
        return self.request('PATCH', f'/{self.base_id}/{self.tables[table]["id"]}',
                            json={'performUpsert': {'fieldsToMergeOn': ['Thread Entry Key']}, 'records': [{'fields': fields}]})['records'][0]['id']

    def link_material(self, order_id, tu_id):
        path = f'/{self.base_id}/{self.tables[ORDERS]["id"]}/{order_id}'
        fields = self.request('GET', path)['fields']
        existing = fields.get('Fabric Inventory & Allocation') or []
        if existing == [tu_id]:
            return
        if fields.get('Entry Status') != HOLD or not fields.get('Thread Entry Key') or existing:
            raise ValueError('A person has already changed this order; allocate its material by hand.')
        self.request('PATCH', path, json={'fields': {'Fabric Inventory & Allocation': [tu_id]}})

    def attach_material_photo(self, tu_id, catalog, **_):
        return 'skipped'

    def attach_purchase_invoice(self, *_):
        raise ValueError('Invoice filing is not enabled on the live base.')

    def entered_by_hand(self, number):
        """True when someone already typed this Shopify order in, so it is not added twice."""
        name = 'Shopify # /Chervan P.O.#'
        return any(str(r['fields'].get(name) or '').strip().lstrip('#') == number and not r['fields'].get('Thread Entry Key')
                   for r in self.records(ORDERS, [name, 'Thread Entry Key']))

    def prepare(self, plan):
        """Fit a plan to the live base before it is frozen: anything it cannot hold becomes a note for the reviewer."""
        for row in plan['rows']:
            fields, notes = row['fields'], list(filter(None, [row['fields'].get('Review Note')]))
            # In the live base these mean a person finalized the order, and they start reminder emails.
            fields.pop('Submission Date', None)
            due = fields.pop('Requested Delivery Date', None)
            if due:
                notes.append(f'Six weeks from payment is {due}. Set Order Finalized and the need date once the spec is confirmed.')
            known = {f['name'] for f in self.tables[ORDERS]['fields']}
            for name in [n for n in fields if n not in known]:
                notes.append(f'{name}: {fields.pop(name)}')
            if notes:
                fields['Review Note'] = '\n'.join(notes)
        kept = []
        for purchase in plan['purchases']:
            fields, problem = purchase['fields'], ''
            types = {f['name']: f['type'] for f in self.tables[MATERIALS]['fields']}
            for name, value in list(fields.items()):
                select = types.get(name) in ('singleSelect', 'multipleSelects')
                if name in types and not (select and not set(value if isinstance(value, list) else [value]) <= self.choices(MATERIALS, name)):
                    continue
                if name == 'Vendor Emails':
                    del fields[name]
                else:
                    problem = f'{name} "{value}" is not in Airtable'
            if not problem:
                kept.append(purchase)
                continue
            for row in plan['rows']:
                if row['key'] in purchase['line_keys']:
                    row['fields']['Review Note'] = '\n'.join(filter(None, [row['fields'].get('Review Note'), f'Create the material purchase by hand: {problem}.']))
        plan['purchases'] = kept
        return plan
