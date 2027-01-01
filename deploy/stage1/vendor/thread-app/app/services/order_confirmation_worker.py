"""Independent, deduplicated customer confirmation delivery after verified payment."""
from contextlib import closing
from pathlib import Path
import json
import fcntl
import logging
import sqlite3

import httpx

from ..config import settings
from .crm_mail import CrmMailClient
from .order_confirmation import eligible_order, load_paid_quote, order_email, render_confirmation
from .orders_sync import _shop_host, _shopify_gql, shopify_configured
from .paid_order_entry import verify_payment_event
from .paid_order_worker import PAYMENT_QUERY, is_test_order, verified_paid_date

log = logging.getLogger(__name__)
TEST_RECIPIENTS = {'nick@txtur.com','guacheta91@gmail.com'}


def configured():
    return bool(settings.paid_order_confirmation_enabled and settings.paid_order_webhook_secret
                and settings.paid_order_inbox_path and settings.paid_order_spec_catalog
                and settings.paid_order_confirmation_origin and shopify_configured())


def accepts(order):
    if not eligible_order(order):
        return False
    if order.get('test') is True:
        return is_test_order(order)
    return settings.paid_order_confirmation_live_enabled and order.get('test') is False


class ConfirmationQueue:
    """Separate from Airtable entry so review or retries never delay payment receipts."""
    def __init__(self,path):
        self.path = path
        with closing(self.connect()) as db:
            db.execute("""CREATE TABLE IF NOT EXISTS order_confirmations (
                order_id TEXT PRIMARY KEY, raw BLOB NOT NULL, signature TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'Queued', recipient TEXT, message TEXT,
                reason TEXT, paid_date TEXT)""")
            db.commit()

    def connect(self):
        db = sqlite3.connect(self.path,timeout=30)
        db.row_factory = sqlite3.Row
        return db

    def receive(self,raw,signature):
        if not verify_payment_event(raw,signature,settings.paid_order_webhook_secret):
            raise ValueError('Invalid Shopify signature.')
        order = json.loads(raw)
        if not accepts(order):
            return 'ignored'
        with closing(self.connect()) as db:
            db.execute('BEGIN IMMEDIATE')
            existing = db.execute('SELECT order_id FROM order_confirmations WHERE order_id=?',(str(order['id']),)).fetchone()
            if existing:
                return 'duplicate'
            db.execute('INSERT INTO order_confirmations(order_id,raw,signature) VALUES(?,?,?)',(str(order['id']),raw,signature))
            db.commit()
        return 'queued'

    def pending(self):
        with closing(self.connect()) as db:
            return [row['order_id'] for row in db.execute("SELECT order_id FROM order_confirmations WHERE status='Queued' ORDER BY rowid LIMIT 10")]

    def process(self,order_id,*,verify,prepare,send):
        with open(str(self.path)+'.confirmation.lock','a') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX)
            with closing(self.connect()) as db:
                row = db.execute('SELECT * FROM order_confirmations WHERE order_id=?',(str(order_id),)).fetchone()
            if not row or row['status'] != 'Queued':
                return
            order = json.loads(row['raw'])
            if not verify_payment_event(row['raw'],row['signature'],settings.paid_order_webhook_secret) or not accepts(order):
                self.finish(order_id,'Review','Payment or dispatch authorization could not be verified.')
                return
            try:
                paid_date = verify(order)
                recipient,message = prepare(order,paid_date)
            except (ValueError,KeyError,FileNotFoundError,TypeError) as exc:
                self.finish(order_id,'Review',str(exc)[:180])
                return
            # Persist the actual message and reserve the send before contacting Graph.
            with closing(self.connect()) as db:
                db.execute("UPDATE order_confirmations SET status='Sending',recipient=?,message=?,paid_date=? WHERE order_id=?",
                           (recipient,json.dumps(message),str(paid_date),str(order_id)))
                db.commit()
            try:
                send(message)
                status,reason = 'Sent',''
            except Exception:
                status,reason = 'Review','Delivery could not be confirmed. Check the sent mailbox before retrying.'
            self.finish(order_id,status,reason)

    def finish(self,order_id,status,reason):
        with closing(self.connect()) as db:
            db.execute('UPDATE order_confirmations SET status=?,reason=? WHERE order_id=?',(status,reason,str(order_id)))
            db.commit()


def inbox():
    return ConfirmationQueue(settings.paid_order_inbox_path)


def verify_order(order):
    with httpx.Client(timeout=30) as client:
        result = _shopify_gql(client,PAYMENT_QUERY,{'id':'gid://shopify/Order/'+str(order['id'])})
    data = result['order']
    if not data or data.get('id') != 'gid://shopify/Order/'+str(order['id']):
        raise ValueError('Shopify returned a different order.')
    return verified_paid_date(data,settings.timezone,expected_test=order.get('test'))


def prepare_confirmation(order,paid_date):
    catalogue = Path(settings.paid_order_spec_catalog).resolve()
    directory = Path(settings.paid_order_confirmation_quote_dir or catalogue.parent.parent/'pos-quotes')
    record,totals = load_paid_quote(order,directory)
    recipient = order_email(order)
    subject = 'Your TXTUR order confirmation · '+str(order['name'])
    if order.get('test') is True:
        recipient = settings.paid_order_confirmation_test_recipient.strip().casefold()
        if recipient not in TEST_RECIPIENTS:
            raise ValueError('Configure an approved internal test recipient.')
        subject = 'TEST ONLY — '+subject
    message = {'subject':subject,'body':{'contentType':'HTML','content':render_confirmation(order,record,totals,paid_date,settings.paid_order_confirmation_origin)},
               'toRecipients':[{'emailAddress':{'address':recipient}}]}
    staff_email = str((record.get('staff') or {}).get('email') or '').casefold()
    if staff_email.endswith('@txtur.com'):
        message['replyTo'] = [{'emailAddress':{'address':staff_email}}]
    return recipient,message


def run_pending():
    if not configured():
        return
    queue = inbox()
    for order_id in queue.pending():
        try:
            queue.process(order_id,verify=verify_order,prepare=prepare_confirmation,send=lambda message:CrmMailClient().send(message))
        except Exception as exc:
            log.warning('Order confirmation %s needs retry: %s',order_id,type(exc).__name__)
