"""Durable paid-event inbox for the isolated Airtable rehearsal."""
from contextlib import closing
import json
import fcntl
import sqlite3

from .paid_order_entry import verify_payment_event


class PaidOrderInbox:
    def __init__(self, path, *, shop, secret):
        if not shop or not secret:
            raise ValueError('Configure the sandbox shop and webhook secret.')
        self.path, self.shop, self.secret = path, shop, secret
        with closing(self.connect()) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS paid_orders (
                order_id TEXT PRIMARY KEY, event_id TEXT NOT NULL, raw BLOB NOT NULL,
                signature TEXT NOT NULL, paid_date TEXT NOT NULL,
                plan TEXT, result TEXT, error TEXT, last_attempt TEXT)""")
            if "last_attempt" not in {row[1] for row in db.execute("PRAGMA table_info(paid_orders)")}:
                db.execute("ALTER TABLE paid_orders ADD COLUMN last_attempt TEXT")
            db.commit()

    def connect(self):
        connection = sqlite3.connect(self.path, timeout=30)
        connection.row_factory = sqlite3.Row
        return connection

    def receive(self, raw, *, signature, shop, topic, event_id, paid_date=""):
        """Persist the verified notification before acknowledging Shopify; payment date may be deferred."""
        if shop != self.shop or topic != 'orders/paid' or not event_id:
            raise ValueError('Unexpected shop, event topic or delivery.')
        if not verify_payment_event(raw, signature, self.secret):
            raise ValueError('Invalid Shopify signature.')
        data = json.loads(raw)
        if data.get('financial_status') != 'paid' or data.get('cancelled_at'):
            return 'ignored'
        tags = data.get('tags') or []
        if isinstance(tags,str):
            tags = [t.strip() for t in tags.split(',')]
        if 'TXTUR POS' not in tags:
            return 'ignored'
        email = data.get('email') or (data.get('customer') or {}).get('email') or ''
        if not email.endswith('@example.invalid') or not data.get('id'):
            raise ValueError('This isolated inbox accepts fictional paid orders only.')
        order_id = str(data['id'])
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute('SELECT raw FROM paid_orders WHERE order_id=?',(order_id,)).fetchone()
            if existing:
                if existing['raw'] != raw:
                    raise ValueError('Paid payload differs from recorded order; manual review required.')
                db.commit()
                return 'duplicate'
            db.execute('INSERT INTO paid_orders(order_id,event_id,raw,signature,paid_date) VALUES(?,?,?,?,?)',
                       (order_id,event_id,raw,signature,paid_date))
            db.commit()
        return 'queued'

    def pending(self, limit=10):
        with closing(self.connect()) as db:
            return [row['order_id'] for row in db.execute(
                'SELECT order_id FROM paid_orders WHERE result IS NULL ORDER BY last_attempt, rowid LIMIT ?', (limit,))]

    def process(self, order_id, *, planner, writer):
        """Freeze before writing and serialize sandbox workers across retries."""
        # OS lock releases on process exit. The plan is committed before any
        # remote write so an interruption cannot lose the original allocation.
        with open(str(self.path)+'.worker.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            with closing(self.connect()) as db:
                row = db.execute('SELECT * FROM paid_orders WHERE order_id=?',(str(order_id),)).fetchone()
                if not row:
                    raise ValueError('Unknown paid order.')
                if row['result']:
                    return json.loads(row['result'])
                db.execute("UPDATE paid_orders SET last_attempt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE order_id=?",(str(order_id),))
                db.commit()
                try:
                    plan = json.loads(row['plan']) if row['plan'] else planner(row['raw'],row['signature'],row['paid_date'])
                    if plan is None:
                        raise ValueError('Queued payment produced no order entry.')
                    if not row['plan']:
                        db.execute('UPDATE paid_orders SET plan=? WHERE order_id=?',(json.dumps(plan),str(order_id)))
                        db.commit()
                    result = writer(plan)
                    db.execute('UPDATE paid_orders SET result=?,error=NULL WHERE order_id=?',(json.dumps(result),str(order_id)))
                    db.commit()
                    return result
                except Exception as exc:
                    db.execute('UPDATE paid_orders SET error=? WHERE order_id=?',(type(exc).__name__,str(order_id)))
                    db.commit()
                    raise
