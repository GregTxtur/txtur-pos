"""On/off switches for automation that changes live records, kept in Thread for administrators.

A switch that reaches outside Thread also needs its permit in the server settings. The permit is set during
an approved installation, so nobody can turn on something the server was not cleared to do.
"""
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3

import drafting_work as work
import lead_work

ACTIONS = {'automationControls', 'automationControlSave'}
CONTROLS = {
    'paidSaleClosing': {'title': 'Close sales when Shopify confirms payment', 'permit': '',
                        'detail': 'Marks a Spec sale Converted once every linked order is paid. Counts only payments made after this update was installed.'},
    'airtableOrders': {'title': 'Send paid Spec orders to Airtable', 'permit': 'TXTUR_ALLOW_LIVE_AIRTABLE_ORDERS',
                       'detail': 'Adds each newly paid Spec order to the live Airtable base as Confirming Product Spec, for a person to review.'},
    'vendorEmails': {'title': 'Email purchase requests to vendors', 'permit': 'TXTUR_ALLOW_LIVE_VENDOR_EMAILS',
                     'detail': 'Sends real purchase requests to material vendors.'},
    'plantSubmission': {'title': 'Submit orders to the plant automatically', 'permit': 'TXTUR_ALLOW_LIVE_PLANT_SUBMISSION',
                        'built': False,
                        'detail': 'Not built yet. A person releases every order to the plant.'},
}


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS automation_control (
        name TEXT PRIMARY KEY, enabled INTEGER NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS automation_control_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, enabled INTEGER NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);''')


def permitted(name):
    permit = CONTROLS[name]['permit']
    if CONTROLS[name].get('built') is False:
        return False
    return not permit or os.environ.get(permit) == '1'


def enabled(db, name):
    row = db.execute('SELECT enabled FROM automation_control WHERE name=?', (name,)).fetchone()
    return bool(row and row['enabled'] and permitted(name))


def live_orders():
    """What the order worker last reported. Read-only; the worker is the only writer."""
    path = os.environ.get('PAID_ORDER_LIVE_LEDGER_PATH')
    status = {'missing': None, 'checkedAt': '', 'entered': 0, 'skipped': 0, 'attention': []}
    if not path or not Path(path).is_file():
        return status
    with closing(sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro', uri=True)) as ledger:
        tables = {row[0] for row in ledger.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        row = ledger.execute("SELECT value,at FROM live_state WHERE name='readiness'").fetchone() if 'live_state' in tables else None
        if row:
            status.update(missing=json.loads(row[0]), checkedAt=row[1])
        for raw, result, error in ledger.execute('SELECT raw,result,error FROM paid_orders ORDER BY rowid DESC LIMIT 500') if 'paid_orders' in tables else []:
            if result:
                status['skipped' if json.loads(result).get('skipped') else 'entered'] += 1
            elif error:
                status['attention'].append(str(json.loads(raw).get('name') or 'Order'))
    return status


def vendor_requests():
    path = os.environ.get('PURCHASE_CARD_LEDGER')
    if not path or not Path(path).is_file():
        return []
    with closing(sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro', uri=True)) as ledger:
        if not ledger.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_dispatches'").fetchone():
            return []
        return [{'vendor': vendor, 'tus': json.loads(tus), 'status': status, 'reason': reason} for vendor, tus, status, reason in
                ledger.execute('SELECT vendor,tus,status,reason FROM purchase_dispatches ORDER BY rowid DESC LIMIT 50')]


def listing(db):
    saved = {row['name']: row for row in db.execute('SELECT * FROM automation_control')}
    return [{'name': name, 'title': control['title'], 'detail': control['detail'], 'permitted': permitted(name),
             'enabled': enabled(db, name), 'changedBy': saved[name]['actor'] if name in saved else '',
             'changedAt': saved[name]['at'] if name in saved else ''} for name, control in CONTROLS.items()]


def dispatch(db, data, actor, app):
    lead_work.require_admin(actor, app, db)
    if data['action'] == 'automationControlSave':
        name, on = data.get('name'), data.get('enabled')
        if name not in CONTROLS or type(on) is not bool:
            raise ValueError('Choose a control and its setting.')
        if on and not permitted(name):
            raise ValueError('This is locked on the server until its live installation is approved.')
        if on and name == 'airtableOrders' and live_orders()['missing'] != []:
            raise ValueError('Airtable is not ready yet. Finish the setup listed under this switch first.')
        if on and data.get('confirmed') is not True:
            raise ValueError('Confirm that testing is complete before turning this on.')
        row = (name, int(on), actor['email'].casefold(), work.clock().isoformat())
        db.execute('INSERT INTO automation_control VALUES(?,?,?,?) ON CONFLICT(name) DO UPDATE SET enabled=excluded.enabled,actor=excluded.actor,at=excluded.at', row)
        db.execute('INSERT INTO automation_control_history(name,enabled,actor,at) VALUES(?,?,?,?)', row)
    return {'controls': listing(db), 'orders': live_orders(), 'vendorRequests': vendor_requests()}
