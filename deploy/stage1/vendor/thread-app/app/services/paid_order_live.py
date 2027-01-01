"""Newly paid Spec orders into the live Airtable base, for a person to review.

Nothing is written unless all of these hold: the server permit, the switch in Thread (read fresh for every order),
the separate live write key, and a base that has every field this needs. Payments come from Thread's own record of
verified Spec payments and are checked again with Shopify, so no public address is involved. Orders paid before the
switch was last turned on are left alone.
"""
from base64 import b64encode
from contextlib import closing
from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import json
import logging
import os
from pathlib import Path
import secrets
import sqlite3
from zoneinfo import ZoneInfo

import httpx

from ..config import settings
from .airtable_live import LiveOrders
from .orders_sync import _shop_host, _shopify_gql, shopify_access_token, shopify_configured
from .paid_order_entry import paid_order_plan
from .paid_order_inbox import PaidOrderInbox
from .paid_order_worker import PAYMENT_QUERY, vendor_groups, vendor_policy

log = logging.getLogger(__name__)
PERMITS = {'airtableOrders': 'TXTUR_ALLOW_LIVE_AIRTABLE_ORDERS', 'vendorEmails': 'TXTUR_ALLOW_LIVE_VENDOR_EMAILS'}
RETRY, CHECK = timedelta(minutes=10), timedelta(minutes=10)


def configured():
    return bool(settings.airtable_live_orders_token and settings.paid_order_live_ledger_path
                and settings.paid_order_registry_path and shopify_configured())


def registry():
    return closing(sqlite3.connect(Path(settings.paid_order_registry_path).resolve().as_uri()+'?mode=ro', uri=True))


def activated_at(name='airtableOrders'):
    """When this switch was last turned on, or None while anything says off."""
    if os.environ.get(PERMITS[name]) != '1':
        return None
    with registry() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='automation_control'").fetchone():
            return None
        row = db.execute('SELECT enabled,at FROM automation_control WHERE name=?', (name,)).fetchone()
    if not row or not row[0]:
        return None
    at = datetime.fromisoformat(row[1].replace('Z', '+00:00'))
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def new_payments():
    with registry() as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='spec_payment'").fetchone():
            return []
        return [row[0].rsplit('/', 1)[-1] for row in db.execute("SELECT order_id FROM spec_payment WHERE state='New'")]


class LiveLedger(PaidOrderInbox):
    def __init__(self, path):
        super().__init__(path, shop='live', secret='unused')
        with closing(self.connect()) as db:
            db.execute('CREATE TABLE IF NOT EXISTS live_state (name TEXT PRIMARY KEY, value TEXT NOT NULL, at TEXT NOT NULL)')
            db.commit()

    def receive(self, *args, **kwargs):
        raise ValueError('Live orders are read from Shopify, not received.')

    def known(self, order_id):
        with closing(self.connect()) as db:
            return bool(db.execute('SELECT 1 FROM paid_orders WHERE order_id=?', (order_id,)).fetchone())

    def add(self, order_id, raw, paid_date, skipped=''):
        with closing(self.connect()) as db:
            db.execute('INSERT OR IGNORE INTO paid_orders(order_id,event_id,raw,signature,paid_date,result) VALUES(?,?,?,?,?,?)',
                       (order_id, 'shopify', raw, '', paid_date, json.dumps({'skipped': skipped}) if skipped else None))
            db.commit()

    def due(self, now):
        with closing(self.connect()) as db:
            return [r['order_id'] for r in db.execute('SELECT order_id,last_attempt FROM paid_orders WHERE result IS NULL ORDER BY rowid')
                    if not r['last_attempt'] or datetime.fromisoformat(r['last_attempt'].replace('Z', '+00:00')) < now-RETRY]

    def state(self, name):
        with closing(self.connect()) as db:
            row = db.execute('SELECT value,at FROM live_state WHERE name=?', (name,)).fetchone()
        return (json.loads(row['value']), datetime.fromisoformat(row['at'])) if row else (None, None)

    def save_state(self, name, value, now):
        with closing(self.connect()) as db:
            db.execute('INSERT INTO live_state VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value,at=excluded.at',
                       (name, json.dumps(value), now.isoformat()))
            db.commit()


def shopify_order(order_id):
    """The order as Shopify holds it now, and when its last payment cleared."""
    if not str(order_id).isdigit():
        raise ValueError('Invalid Shopify order identity.')
    with httpx.Client(timeout=30) as client:
        data = _shopify_gql(client, PAYMENT_QUERY, {'id': f'gid://shopify/Order/{order_id}'})['order']
        response = client.get(f'https://{_shop_host()}/admin/api/2025-07/orders/{order_id}.json',
                              headers={'X-Shopify-Access-Token': shopify_access_token()})
        response.raise_for_status()
    return data, response.json()['order']


def payment_time(data):
    if not data or data.get('test') is not False or data.get('cancelledAt') or data.get('displayFinancialStatus') != 'PAID':
        raise ValueError('Shopify has not verified the completed payment.')
    times = [datetime.fromisoformat(t['processedAt'].replace('Z', '+00:00')) for t in data.get('transactions', [])
             if t.get('kind') in ('SALE', 'CAPTURE') and t.get('status') == 'SUCCESS' and t.get('processedAt')]
    if not times:
        raise ValueError('No successful Shopify sale or capture timestamp.')
    return max(times)


def intake(ledger, started, fetch):
    for order_id in new_payments():
        if ledger.known(order_id):
            continue
        try:
            data, order = fetch(order_id)
            paid = payment_time(data)
        except Exception as error:
            log.warning('Paid order %s could not be checked: %s', order_id, type(error).__name__)
            continue
        tags = order.get('tags') or ''
        tags = [t.strip() for t in tags.split(',')] if isinstance(tags, str) else tags
        skipped = ('Not a Spec order' if 'TXTUR POS' not in tags else
                   'Paid before this was turned on' if paid < started else '')
        ledger.add(order_id, json.dumps(order).encode(), paid.astimezone(ZoneInfo(settings.timezone)).date().isoformat(), skipped)


def stock(base):
    rows = base.records('Active Fabric Inventory', ['TU Autonumber', 'Unallocated QT', 'Status Physical Location', 'Inv Category',
                        'Uph Vendor', 'Uph Type', 'Uph Name', 'Yds or Hids', 'Spec Material ID'])
    found = {}
    for row in rows:
        if row['fields'].get('TU Autonumber') and row['fields'].get('Status Physical Location') == 'Plant':
            found.setdefault(row['fields']['TU Autonumber'], []).append(row)
    only = {tu: group[0] for tu, group in found.items() if len(group) == 1}
    return [{'tu': tu, 'vendor': f.get('Uph Vendor'), 'pattern': f.get('Uph Type'), 'color': f.get('Uph Name'),
             'unit': {'Yds Fabric': 'yd', 'Sqft Leather': 'sq ft'}.get(f.get('Yds or Hids')), 'id': f.get('Spec Material ID'),
             'status': 'Plant', 'category': f.get('Inv Category'), 'unallocated': f.get('Unallocated QT')}
            for tu, f in ((tu, row['fields']) for tu, row in only.items())], {tu: row['id'] for tu, row in only.items()}


def enter(ledger, order_id, base):
    def planner(raw, _signature, paid_date):
        # The planner insists on a signed payload. This one came straight from Shopify, so sign it for this call only.
        secret = secrets.token_hex(32)
        signature = b64encode(hmac.new(secret.encode(), raw, hashlib.sha256).digest()).decode()
        contacts, days = vendor_policy()
        choices = {f['name']: [c['name'] for c in (f.get('options') or {}).get('choices', [])]
                   for f in base.tables['Active Orders']['fields'] if f['type'] in ('singleSelect', 'multipleSelects')}
        return base.prepare(paid_order_plan(raw, signature=signature, secret=secret, paid_date=paid_date,
            products=base.records('Product Data', ['Vendor Job# Basic', 'Product Name', 'Wood Species']),
            staff=base.records('Sales Staff B2C', ['Name']), stock=stock(base)[0], vendor_contacts=contacts, choices=choices,
            needed_by=(datetime.fromisoformat(paid_date).date()+timedelta(days=days)).isoformat()))

    def writer(plan):
        if activated_at() is None:
            raise RuntimeError('Live order entry was turned off.')
        if base.entered_by_hand(plan['rows'][0]['fields']['Shopify # /Chervan P.O.#']):
            return {'skipped': 'Already entered in Airtable by hand'}
        result = base.apply(plan, stock(base)[1])
        return {**result, 'pending_vendor_requests': vendor_groups(plan, result, base)}
    return ledger.process(order_id, planner=planner, writer=writer)


def run_pending(*, now=None, base=None, fetch=shopify_order):
    if not configured():
        return
    now = now or datetime.now(timezone.utc)
    ledger = LiveLedger(settings.paid_order_live_ledger_path)
    started = activated_at()
    missing, checked = ledger.state('readiness')
    if started is None and checked and now-checked < CHECK:
        return
    if started is not None:
        intake(ledger, started, fetch)
    due = ledger.due(now) if started is not None else []
    if not due and checked and now-checked < CHECK:
        return
    base = base or LiveOrders(settings.airtable_live_orders_token)
    base.schema()
    missing = base.readiness()
    ledger.save_state('readiness', missing, now)
    if missing:
        return
    for order_id in due:
        if activated_at() is None:
            return
        try:
            enter(ledger, order_id, base)
        except Exception as error:
            log.warning('Paid order %s needs attention: %s', order_id, type(error).__name__)
