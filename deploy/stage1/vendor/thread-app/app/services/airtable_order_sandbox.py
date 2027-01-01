"""Airtable write adapter limited to the separately approved TXTUR test base."""
import httpx
import base64
from decimal import Decimal
from .paid_order_entry import HOLD

# Explicitly restricted. No configurable production destination or status release.
SANDBOX_BASE = 'appCmeHQZVYOmjFz0'
API = 'https://api.airtable.com/v0'

class OrderSandbox:
    def __init__(self, token, *, base_id=SANDBOX_BASE, client=None):
        if not token or base_id != SANDBOX_BASE:
            raise ValueError('Use the approved isolated order-entry base.')
        self.base_id = base_id
        self.client = client or httpx.Client(timeout=30)
        self.headers = {'Authorization':'Bearer '+token}
        self.tables = {}

    def request(self, method, path, **kwargs):
        response = self.client.request(method, API+path, headers=self.headers, **kwargs)
        if not response.is_success:
            raise RuntimeError(f'Airtable sandbox {method} failed (HTTP {response.status_code}).')
        return response.json()

    def schema(self):
        self.tables = {t['name']:t for t in self.request('GET',f'/meta/bases/{self.base_id}/tables')['tables']}
        return self.tables

    def records(self, table, fields=None):
        offset = None
        result = []
        seen = set()
        while True:
            params = [('pageSize','100')]
            if fields:
                params += [('fields[]',field) for field in fields]
            if offset:
                params.append(('offset',offset))
            page=self.request('GET',f'/{self.base_id}/{self.tables[table]["id"]}',params=params)
            result.extend(page['records'])
            offset=page.get('offset')
            if not offset:
                return result
            if offset in seen:
                raise RuntimeError('Airtable sandbox pagination repeated.')
            seen.add(offset)

    def ensure_key(self, table):
        if table not in ('Active Orders','Active Fabric Inventory'):
            raise ValueError('Only the two sandbox entry tables can be updated.')
        if not any(f['name']=='Thread Entry Key' for f in self.tables[table]['fields']):
            self.request('POST',f'/meta/bases/{self.base_id}/tables/{self.tables[table]["id"]}/fields',
                         json={'name':'Thread Entry Key','type':'singleLineText','description':'Idempotent key for isolated Thread paid-sale testing.'})
            self.schema()

    def upsert(self, table, fields):
        if table not in ('Active Orders','Active Fabric Inventory') or not fields.get('Thread Entry Key'):
            raise ValueError('Sandbox entry requires a stable identity.')
        if table=='Active Orders':
            if fields.get('Entry Status')!=HOLD or not fields.get('Customer Contact','').endswith('@example.invalid'):
                raise ValueError('Only fictional phase-one order rows can be written.')
        elif fields.get('Status Physical Location') not in ('Pending','Plant'):
            raise ValueError('Only test inventory or pending purchases are allowed.')
        match=[r for r in self.records(table,['Thread Entry Key']) if r['fields'].get('Thread Entry Key')==fields['Thread Entry Key']]
        if len(match)>1:
            raise RuntimeError('Duplicate entry identity in Airtable sandbox.')
        if match:
            # Preserve prior manual edits and linked records when replayed.
            return match[0]['id']
        response=self.request('PATCH',f'/{self.base_id}/{self.tables[table]["id"]}',
            json={'performUpsert':{'fieldsToMergeOn':['Thread Entry Key']},'records':[{'fields':fields}]})
        return response['records'][0]['id']

    def link_material(self, order_id, tu_id):
        # Existing material link is preserved on a retry; conflicting link blocks.
        path=f'/{self.base_id}/{self.tables["Active Orders"]["id"]}/{order_id}'
        row=self.request('GET',path)
        fields=row['fields']
        if fields.get('Entry Status')!=HOLD or not fields.get('Customer Contact','').endswith('@example.invalid') or not fields.get('Thread Entry Key'):
            raise ValueError('Cannot alter this order record.')
        existing=fields.get('Fabric Inventory & Allocation') or []
        if existing and existing!=[tu_id]:
            raise ValueError('Conflicting material allocation; review required.')
        if not existing:
            self.request('PATCH',path,json={'fields':{'Fabric Inventory & Allocation':[tu_id]}})

    def attach_material_photo(self, tu_id, catalog, *, repair_test_placeholder=False):
        table = self.tables['Active Fabric Inventory']
        path = f'/{self.base_id}/{table["id"]}/{tu_id}'
        fields = self.request('GET',path)['fields']
        links = fields.get('Linked Active Orders') or []
        if not links:
            raise ValueError('Only TUs linked to fictional order rows can receive test artwork.')
        order_table = self.tables['Active Orders']['id']
        for order_id in links:
            order = self.request('GET',f'/{self.base_id}/{order_table}/{order_id}')['fields']
            if not order.get('Customer Contact','').endswith('@example.invalid'):
                raise ValueError('Cannot modify a non-fictional material record.')
        repair = repair_test_placeholder and fields.get('Spec Material ID')=='test-material' and bool(fields.get('Thread Entry Key'))
        material = catalog.resolve(vendor=fields.get('Uph Vendor'),pattern=fields.get('Uph Type'),color=fields.get('Uph Name'),
                                   material_id=None if repair else fields.get('Spec Material ID'))
        if not material:
            return 'unresolved'
        if repair or not fields.get('Spec Material ID'):
            self.request('PATCH',path,json={'fields':{'Spec Material ID':material['id']}})
        if any(attachment.get('filename')==material['filename'] for attachment in fields.get('Fabric Photo') or []):
            return 'existing'
        if fields.get('Fabric Photo'):
            return 'existing-photo-review'
        field_id = next(f['id'] for f in table['fields'] if f['name']=='Fabric Photo')
        content_type, data = catalog.image(material)
        response = self.client.post(f'https://content.airtable.com/v0/{self.base_id}/{tu_id}/{field_id}/uploadAttachment',
            headers=self.headers,json={'contentType':content_type,'filename':material['filename'],'file':base64.b64encode(data).decode()})
        if not response.is_success:
            raise RuntimeError(f'Airtable sandbox photo upload failed (HTTP {response.status_code}).')
        updated=self.request('GET',path)['fields']
        if not any(a.get('filename')==material['filename'] for a in updated.get('Fabric Photo') or []):
            raise RuntimeError('Airtable did not confirm the uploaded thumbnail.')
        return 'uploaded'

    def attach_purchase_invoice(self, tu_id, filename, data):
        table=self.tables['Active Fabric Inventory']
        path=f'/{self.base_id}/{table["id"]}/{tu_id}'
        fields=self.request('GET',path)['fields']
        if not fields.get('Thread Entry Key') or not fields.get('Linked Active Orders'):
            raise ValueError('Invoice requires a verified fictional TU.')
        for order_id in fields['Linked Active Orders']:
            order=self.request('GET',f'/{self.base_id}/{self.tables["Active Orders"]["id"]}/{order_id}')['fields']
            if not order.get('Customer Contact','').endswith('@example.invalid'):
                raise ValueError('Invoice attachment is restricted to fictional orders.')
        if any(a.get('filename')==filename for a in fields.get('Receipt',[])):
            return
        field_id=next(f['id'] for f in table['fields'] if f['name']=='Receipt' and f['type']=='multipleAttachments')
        result=self.client.post(f'https://content.airtable.com/v0/{self.base_id}/{tu_id}/{field_id}/uploadAttachment',
            headers=self.headers,json={'contentType':'application/pdf','filename':filename,'file':base64.b64encode(data).decode()})
        result.raise_for_status()
        if not any(a.get('filename')==filename for a in self.request('GET',path)['fields'].get('Receipt',[])):
            raise RuntimeError('Airtable did not confirm invoice upload.')

    def apply(self, plan, tu_records, *, material_catalog=None):
        """Apply a frozen test plan. Retry by the same entry keys; never release."""
        if plan['status']!=HOLD:
            raise ValueError('All phase-one records must remain in review.')
        order_ids={r['key']:self.upsert('Active Orders',r['fields']) for r in plan['rows']}
        purchase_ids={}
        for allocation in plan['allocations']:
            tu_id=tu_records[allocation['tu']]
            inventory_path=f'/{self.base_id}/{self.tables["Active Fabric Inventory"]["id"]}/{tu_id}'
            current=self.request('GET',inventory_path)['fields']
            if current.get('TU Autonumber')!=allocation['tu'] or current.get('Status Physical Location')!='Plant':
                raise ValueError('Selected inventory TU is no longer at the plant.')
            outstanding=[]
            required=Decimal(0)
            for key in allocation['line_keys']:
                order_path=f'/{self.base_id}/{self.tables["Active Orders"]["id"]}/{order_ids[key]}'
                fields=self.request('GET',order_path)['fields']
                existing=fields.get('Fabric Inventory & Allocation') or []
                if existing==[tu_id]:
                    continue
                if existing:
                    raise ValueError('Conflicting existing TU allocation.')
                outstanding.append((key,order_path,fields))
                required+=Decimal(str(fields.get('yds/sqft used') or 0))
            if required>Decimal(str(current.get('Unallocated QT') or 0)):
                for _,path,fields in outstanding:
                    note='The selected TU no longer covers the entire material requirement at the plant.'
                    previous=fields.get('Review Note') or ''
                    if note not in previous:
                        self.request('PATCH',path,json={'fields':{'Review Note':'\n'.join(filter(None,[previous,note]))}})
                continue
            for key,_,_ in outstanding:
                self.link_material(order_ids[key],tu_id)
            if material_catalog:
                self.attach_material_photo(tu_id,material_catalog)
        for purchase in plan['purchases']:
            fields={**purchase['fields'],'Thread Entry Key':purchase['key']}
            tu_id=self.upsert('Active Fabric Inventory',fields)
            purchase_ids[purchase['key']]=tu_id
            for key in purchase['line_keys']:
                self.link_material(order_ids[key],tu_id)
            if material_catalog:
                self.attach_material_photo(tu_id,material_catalog)
        return {'order_ids':order_ids,'purchase_ids':purchase_ids}
