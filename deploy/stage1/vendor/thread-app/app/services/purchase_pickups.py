"""Pickup coordination notifications. Tests go to an internal tester, live ones to the pickup coordinator."""
from contextlib import closing
from html import escape
from pathlib import Path
import json
import sqlite3
from .purchase_review import read_policy


def pickup_message(vendor, tu, ready, coordinator, recipient, *, test=True):
    return {'subject':('TEST ONLY — ' if test else '')+'Reserved material ready for pickup | '+tu,
            'body':{'contentType':'HTML','content':'<p>Pickup coordinator: '+escape(coordinator)+'</p><p>'+escape(vendor+' · '+tu+' · Earliest ready date '+ready)+'</p><p>Coordinate collection with the next available truck. Material remains Reserved until collected.</p>'},
            'toRecipients':[{'emailAddress':{'address':recipient}}]}


def send_pending(ledger, coordinator, recipient, send, *, live=False):
    if not coordinator or not live and recipient not in {'nick@txtur.com','greg@txtur.com'}:
        raise ValueError('Configure the pickup coordinator and an authorized internal test recipient.')
    with closing(sqlite3.connect(ledger,timeout=30)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_pickups'").fetchone():
            return
        db.execute('CREATE TABLE IF NOT EXISTS purchase_pickup_notices (id TEXT PRIMARY KEY, status TEXT NOT NULL)')
        db.commit()
        sent=db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_dispatches'").fetchone()
        real={tu for (tus,) in (db.execute('SELECT tus FROM purchase_dispatches').fetchall() if sent else []) for tu in json.loads(tus)}
        for identity,vendor,tu,ready in db.execute('SELECT id,vendor,tu,ready FROM purchase_pickups WHERE id NOT IN (SELECT id FROM purchase_pickup_notices)').fetchall():
            if (tu in real) != live:
                continue
            db.execute('BEGIN IMMEDIATE')
            claimed=db.execute("INSERT OR IGNORE INTO purchase_pickup_notices VALUES(?,'Sending')",(identity,)).rowcount
            db.commit()
            if not claimed:
                continue
            try:
                send(pickup_message(vendor,tu,ready,coordinator,recipient,test=not live))
            except Exception:
                status='Review'
            else:
                status='Sent'
            db.execute('UPDATE purchase_pickup_notices SET status=? WHERE id=?',(status,identity));db.commit()


def run_pending():
    from ..config import settings
    from .crm_mail import CrmMailClient
    if not (settings.purchase_review_emails_enabled and settings.purchase_card_ledger and settings.paid_order_registry_path and Path(settings.purchase_card_ledger).is_file()):
        return
    policy=read_policy(settings.paid_order_registry_path);send=CrmMailClient().send
    coordinator=policy.get('pickupRecipient','chris@txtur.com')
    send_pending(settings.purchase_card_ledger,coordinator,coordinator,send,live=True)
    if not settings.purchase_review_test_recipient:
        return
    send_pending(settings.purchase_card_ledger,coordinator,
                 settings.purchase_review_test_recipient.strip().casefold(),send)
