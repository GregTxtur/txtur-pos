"""Hosted phase-one payment intake worker. The destination is always the isolated base."""
from contextlib import closing
from datetime import date, datetime, timedelta
import json
import logging
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo

import httpx

from ..config import settings
from .airtable_order_sandbox import OrderSandbox
from .material_images import MaterialImages
from .order_materials import normalized
from .orders_sync import _shop_host, _shopify_gql, shopify_configured
from .paid_order_entry import paid_order_plan
from .paid_order_inbox import PaidOrderInbox
from .vendor_requests import group_vendor_requests

log = logging.getLogger(__name__)
PAYMENT_QUERY = '''query PaidOrder($id: ID!) {
  order(id: $id) { id test cancelledAt displayFinancialStatus
    transactions(first: 100) { kind status processedAt }
  }
}'''


def configured():
    return bool(settings.paid_order_sandbox_enabled and settings.paid_order_webhook_secret
                and settings.paid_order_inbox_path and settings.paid_order_spec_catalog
                and settings.paid_order_registry_path and settings.airtable_delivery_sandbox_token
                and shopify_configured())


def inbox():
    return PaidOrderInbox(settings.paid_order_inbox_path, shop=_shop_host(), secret=settings.paid_order_webhook_secret)


def is_test_order(data):
    tags = data.get('tags') or []
    if isinstance(tags, str):
        tags = [tag.strip() for tag in tags.split(',')]
    email = data.get('email') or (data.get('customer') or {}).get('email') or ''
    return (data.get('test') is True and 'TXTUR POS' in tags and 'TXTUR THREAD TEST' in tags
            and email.endswith('@example.invalid'))


def verified_paid_date(data, timezone, *, expected_test=True):
    if not data or data.get('test') is not expected_test or data.get('cancelledAt') or data.get('displayFinancialStatus') != 'PAID':
        raise ValueError('Shopify has not verified the completed payment.')
    completed = [datetime.fromisoformat(t['processedAt'].replace('Z','+00:00'))
                 for t in data.get('transactions', []) if t.get('kind') in ('SALE','CAPTURE')
                 and t.get('status') == 'SUCCESS' and t.get('processedAt')]
    if not completed:
        raise ValueError('No successful Shopify sale or capture timestamp.')
    return max(completed).astimezone(ZoneInfo(timezone)).date()


def payment_date(order_id):
    if not str(order_id).isdigit():
        raise ValueError('Invalid Shopify order identity.')
    with httpx.Client(timeout=30) as client:
        data = _shopify_gql(client, PAYMENT_QUERY, {'id':f'gid://shopify/Order/{order_id}'})
    return verified_paid_date(data['order'], settings.timezone)


def vendor_policy():
    # Reuse the actual purchasing controls saved in Thread's registry. Read-only.
    path = Path(settings.paid_order_registry_path).resolve()
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro', uri=True)) as db:
        row = db.execute('SELECT settings FROM purchasing_policy WHERE id=1').fetchone()
    if not row:
        raise ValueError('Save the purchasing settings in Thread before processing test payments.')
    policy = json.loads(row[0])
    contacts = {normalized(name):[entry['primary']] for name,entry in policy['vendors'].items() if entry.get('primary')}
    return contacts, policy['deliveryDays']


def stock_snapshot(sandbox):
    rows = sandbox.records('Active Fabric Inventory', ['TU Autonumber','Unallocated QT','Status Physical Location',
                 'Inv Category','Uph Vendor','Uph Type','Uph Name','Yds or Hids','Spec Material ID','Thread Entry Key'])
    stock, records = [], {}
    for row in rows:
        fields = row['fields']
        tu = fields.get('TU Autonumber')
        # Only rehearsal inventory may be allocated. Existing copied inventory is unavailable to this test.
        if not tu or not str(fields.get('Thread Entry Key') or '').startswith('TEST-'):
            continue
        if tu in records:
            raise ValueError('Duplicate inventory TU in test base.')
        records[tu] = row['id']
        stock.append({'tu':tu,'vendor':fields.get('Uph Vendor'),'pattern':fields.get('Uph Type'),
                      'color':fields.get('Uph Name'),'unit':{'Yds Fabric':'yd','Sqft Leather':'sq ft'}.get(fields.get('Yds or Hids')),
                      'id':fields.get('Spec Material ID'),'status':fields.get('Status Physical Location'),
                      'category':fields.get('Inv Category'),'unallocated':fields.get('Unallocated QT')})
    return stock, records


def process_one(queue, order_id, sandbox, images):
    def planner(raw, signature, ignored_paid_date):
        order = json.loads(raw)
        if not is_test_order(order):
            raise ValueError('Hosted worker accepts only explicitly marked Shopify test orders.')
        paid = payment_date(order_id)
        contacts, days = vendor_policy()
        stock, _ = stock_snapshot(sandbox)
        choices = {f['name']:[c['name'] for c in f.get('options',{}).get('choices',[])]
                   for f in sandbox.tables['Active Orders']['fields'] if f['type'] in ('singleSelect','multipleSelects')}
        return paid_order_plan(raw, signature=signature, secret=settings.paid_order_webhook_secret,
            paid_date=paid.isoformat(), products=sandbox.records('Product Data',['Vendor Job# Basic','Product Name','Wood Species']),
            staff=sandbox.records('Sales Staff B2C',['Name']), stock=stock, vendor_contacts=contacts,
            choices=choices, needed_by=(paid+timedelta(days=days)).isoformat())

    def writer(plan):
        _, records = stock_snapshot(sandbox)
        result = sandbox.apply(plan, records, material_catalog=images)
        return {**result, 'pending_vendor_requests':vendor_groups(plan, result, sandbox)}

    return queue.process(order_id, planner=planner, writer=writer)


def vendor_groups(plan, result, sandbox):
    table = sandbox.tables['Active Fabric Inventory']['id']
    tu_by_key = {key:sandbox.request('GET', f'/{sandbox.base_id}/{table}/{record_id}')['fields']['TU Autonumber']
                 for key,record_id in result['purchase_ids'].items()}
    # Group pending purchase records now. Actual dates and dispatch status are set only when a real email is sent.
    groups = group_vendor_requests(plan['sale_id'], plan['purchases'], tu_by_key, date.fromisoformat(plan['rows'][0]['fields']['Paid Date']))
    for group in groups:
        del group['sent_on'], group['needed_by']
        group['status'] = 'Pending'
        row_keys={key for item in group['items'] for key in item['line_keys']}
        group['salesperson_emails']=sorted({email for row in plan['rows'] if row['key'] in row_keys for email in row['fields'].get('POC Email',[])})
        for item in group['items']:
            item['contacts'] = list(item['contacts'])
    return groups


def run_pending():
    if not configured():
        return
    queue = inbox()
    pending = queue.pending()
    if not pending:
        return
    sandbox = OrderSandbox(settings.airtable_delivery_sandbox_token)
    sandbox.schema()
    images = MaterialImages(settings.paid_order_spec_catalog)
    for order_id in pending:
        try:
            process_one(queue, order_id, sandbox, images)
        except Exception as exc:
            # No raw customer payload or credentials in logs. The ledger retains error type for operator review.
            log.warning('Paid test order %s needs retry: %s', order_id, type(exc).__name__)
