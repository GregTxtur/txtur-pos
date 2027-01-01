"""Check response and fulfillment deadlines for signed fictional purchases."""
from contextlib import closing
from datetime import date,timedelta
import logging
from pathlib import Path
import sqlite3
from itsdangerous import BadSignature
from .actionable_purchase import decode_request, is_live, purchase_base, confirmation_identity, test_material_records
from .material_lifecycle import SENT, CONFIRMED, ISSUE
from .purchase_review import enqueue


def response_deadline(sent):
    day=sent
    for _ in range(2):
        day+=timedelta(days=1)
        while day.weekday()>=5:
            day+=timedelta(days=1)
    return day


def scan_request(claims, sandbox, ledger, today):
    request=claims['request'];identity=confirmation_identity(claims)
    due=date.fromisoformat(request['needed_by']);response_due=response_deadline(date.fromisoformat(request['sent_on']))
    with closing(sqlite3.connect(ledger,timeout=30)) as db:
        db.execute('BEGIN IMMEDIATE')
        paths,states=test_material_records(claims,sandbox)
        for tu,state in states.items():
            pickup=request.get('fulfillment')=='pickup'
            if today>due and state in ({SENT} if pickup else {SENT,CONFIRMED,'In Transit'}):
                reason='Material has not '+('been confirmed ready for pickup' if pickup else 'arrived at the plant')+' by '+due.isoformat()+'. Follow up with the vendor.'
                # Hold the same ledger lock used by form submissions while
                # applying the overdue status, so a concurrent reply cannot be overwritten.
                enqueue(db,identity+':overdue:'+tu,claims,[{'tu':tu,'status':'other','note':reason,'review':True}], '')
                sandbox.request('PATCH',paths[tu],json={'fields':{'Status Physical Location':ISSUE,'Review Note':reason}})
            elif state==SENT and today>response_due:
                enqueue(db,identity+':no-response:'+tu,claims,[{'tu':tu,'status':'other','note':'No vendor confirmation after two business days. Follow up with the vendor.','review':True}], '')
        db.commit()


def run_pending():
    from ..config import settings
    from datetime import datetime
    from zoneinfo import ZoneInfo
    if not (settings.purchase_review_emails_enabled and settings.purchase_card_ledger and settings.purchase_card_secret and Path(settings.purchase_card_ledger).is_file()):
        return
    with closing(sqlite3.connect(settings.purchase_card_ledger)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='browser_confirmations'").fetchone():return
        tokens={row[0] for row in db.execute('SELECT card_token FROM browser_confirmations')}
    bases={}
    today=datetime.now(ZoneInfo(settings.timezone)).date()
    for token in tokens:
        try:
            claims=decode_request(token,settings.purchase_card_secret)
        except (BadSignature,ValueError):
            continue
        live=is_live(claims['request'])
        if not (settings.airtable_live_orders_token if live else settings.airtable_delivery_sandbox_token):
            continue
        try:
            if live not in bases:
                bases[live]=purchase_base(claims)
            scan_request(claims,bases[live],settings.purchase_card_ledger,today)
        except (ValueError,RuntimeError) as error:
            # One request that a person has since changed must not stop the rest from being checked.
            logging.getLogger(__name__).warning('Purchase follow-up skipped: %s',type(error).__name__)
