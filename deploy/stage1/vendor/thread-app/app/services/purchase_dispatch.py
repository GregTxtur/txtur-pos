"""Send live purchase requests to vendors. Installed switched off.

A request goes out only when the server permit and the Thread switch are both on, the order was entered after the
switch was turned on, a person has released every linked order from Confirming Product Spec, and the material is
still Pending. Anything a person has already started is left to them.
"""
from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import logging
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo

from ..config import settings
from .actionable_purchase import browser_email, browser_token, decode_request, issue_token, purchase_base, test_material_records
from .material_lifecycle import CONFIRMED, ISSUE, PENDING, SENT, transition
from .paid_order_entry import HOLD
from .paid_order_live import LiveLedger, activated_at
from .purchase_review import read_policy

log = logging.getLogger(__name__)
TABLE = '''CREATE TABLE IF NOT EXISTS purchase_dispatches (id TEXT PRIMARY KEY, sale_id TEXT NOT NULL,
    vendor TEXT NOT NULL, tus TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL, at TEXT NOT NULL)'''


def configured():
    return bool(settings.airtable_live_orders_token and settings.paid_order_live_ledger_path and settings.purchase_card_secret
                and settings.purchase_card_ledger and settings.purchase_browser_endpoint.startswith('https://')
                and settings.paid_order_registry_path and Path(settings.paid_order_live_ledger_path).is_file())


def candidates(started):
    with closing(LiveLedger(settings.paid_order_live_ledger_path).connect()) as db:
        rows = db.execute('SELECT result,last_attempt FROM paid_orders WHERE result IS NOT NULL AND last_attempt IS NOT NULL').fetchall()
    for row in rows:
        if datetime.fromisoformat(row['last_attempt'].replace('Z', '+00:00')) < started:
            continue
        result = json.loads(row['result'])
        for group in result.get('pending_vendor_requests', []):
            keys = {item['key'] for item in group['items']}
            yield {**group, 'live': True, 'purchase_ids': {k: v for k, v in result['purchase_ids'].items() if k in keys}}


def missing_setup(base):
    present = base.choices('Active Fabric Inventory', 'Status Physical Location')
    fields = {f['name'] for f in base.tables['Active Fabric Inventory']['fields']}
    return [f'the choice "{s}"' for s in (SENT, CONFIRMED, ISSUE) if s not in present] + ([] if 'Review Note' in fields else ['the field "Review Note"'])


def released(claims, base):
    """True once a person has moved every order that uses this material past Confirming Product Spec."""
    materials, orders = base.tables['Active Fabric Inventory']['id'], base.tables['Active Orders']['id']
    links = {order for item in claims['request']['items'] for order in base.request(
        'GET', f'/{base.base_id}/{materials}/{claims["records"][item["tu"]]}')['fields'].get('Linked Active Orders') or []}
    return bool(links) and all(base.request('GET', f'/{base.base_id}/{orders}/{order}')['fields'].get('Entry Status') not in (HOLD, None)
                               for order in links)


def run_pending(*, base=None, send=None, today=None):
    if not configured():
        return
    started = activated_at('vendorEmails')
    if started is None:
        return
    policy = read_policy(settings.paid_order_registry_path)
    days = policy.get('deliveryDays', 21)
    today = today or datetime.now(ZoneInfo(settings.timezone)).date()
    with closing(sqlite3.connect(settings.purchase_card_ledger, timeout=30)) as db:
        db.execute(TABLE)
        db.commit()
        done = {row[0] for row in db.execute('SELECT id FROM purchase_dispatches')}
        for group in candidates(started):
            if group['id'] in done:
                continue

            def record(status, reason='', group=group):
                db.execute('''INSERT INTO purchase_dispatches VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE
                    SET status=excluded.status,reason=excluded.reason,at=excluded.at''',
                    (group['id'], group['sale_id'], group['vendor'], json.dumps([i['tu'] for i in group['items']]),
                     status, reason, datetime.now(timezone.utc).isoformat()))
                db.commit()
            try:
                if group['fulfillment'] == 'manual' or not group['contacts']:
                    record('By hand', 'This vendor is ordered from by a person.')
                    continue
                contacts = [c.casefold() for c in group['contacts']]
                request = {**group, 'contacts': contacts, 'sent_on': today.isoformat(), 'needed_by': (today+timedelta(days=days)).isoformat()}
                token = issue_token(request, contacts[0], settings.purchase_card_secret)
                claims = decode_request(token, settings.purchase_card_secret)
                if base is None:
                    base = purchase_base(claims)
                lacking = missing_setup(base)
                if lacking:
                    log.warning('Vendor emails wait: Active Fabric Inventory needs %s', ', '.join(lacking))
                    return
                paths, states = test_material_records(claims, base)
                if set(states.values()) != {PENDING}:
                    record('By hand', 'Someone already started this purchase in Airtable.')
                    continue
                if not released(claims, base):
                    continue
                link = settings.purchase_browser_endpoint+'#'+browser_token(token, settings.purchase_card_secret, settings.purchase_card_ledger)
                formatting = {k: policy[p] for k, p in (('receiving_address', 'receivingAddress'), ('billing_email', 'billingRecipient')) if policy.get(p)}
                message = browser_email(request, contacts[0], link, **formatting)
                copies = {c.casefold() for c in [*contacts[1:], *policy.get('purchaseCc', [])]}-{contacts[0]}
                message['ccRecipients'] = [{'emailAddress': {'address': c}} for c in sorted(copies)]
                if send is None:
                    from .crm_mail import CrmMailClient
                    send = CrmMailClient().send
            except Exception as error:
                log.warning('Vendor request %s could not be prepared: %s', group['id'], type(error).__name__)
                continue
            if activated_at('vendorEmails') is None:
                return
            # Claim before sending, so an unclear outcome is checked by a person and never sent twice.
            record('Sending')
            try:
                send(message)
            except Exception:
                record('Review', 'Delivery could not be confirmed. Check Sent Items before sending again.')
                continue
            try:
                for path in paths.values():
                    base.request('PATCH', path, json={'fields': transition(PENDING, 'request_sent', occurred_on=today, delivery_days=days)})
            except Exception:
                record('Review', 'The email was sent, but Airtable was not fully updated. Set these TUs to '+SENT+'.')
            else:
                record('Sent')
