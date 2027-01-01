"""Durable internal mediation notifications for vendor confirmation exceptions."""
from contextlib import closing
from html import escape
from pathlib import Path
import json
import logging
import re
import sqlite3

log = logging.getLogger(__name__)
DEFAULT_REVIEW_RECIPIENT = 'paola@txtur.com'


def purchase_subjects(request):
    tus = ', '.join(item['tu'] for item in request['items'])
    test = '' if request.get('live') is True else 'TEST ONLY — '
    return (test+'Txtur Purchase Request — '+request['vendor']+' | TPO# '+tus,
            test+'TXTUR purchase request | '+tus)


def initialize(db):
    db.execute('''CREATE TABLE IF NOT EXISTS purchase_review_notifications (
        id TEXT PRIMARY KEY, payload TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'Queued',
        recipient TEXT, reason TEXT, last_attempt TEXT)''')


def enqueue(db, identity, claims, results, reference):
    issues = [result for result in results if result['review']]
    if not issues:
        return
    initialize(db)
    payload = {'request':claims['request'], 'original_recipient':claims['recipient'],
               'issues':issues, 'reference':reference}
    db.execute('INSERT OR IGNORE INTO purchase_review_notifications(id,payload) VALUES(?,?)',
               (identity,json.dumps(payload)))


def read_policy(registry_path):
    path = Path(registry_path).resolve()
    with closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True)) as db:
        row = db.execute('SELECT settings FROM purchasing_policy WHERE id=1').fetchone()
    return json.loads(row[0]) if row else {}


def review_recipient(registry_path):
    policy=read_policy(registry_path)
    recipient = (policy.get('reviewRecipient') or DEFAULT_REVIEW_RECIPIENT).strip().casefold()
    if not re.fullmatch(r'[^\s@,;]+@txtur\.com',recipient):
        raise ValueError('Set an internal TXTUR purchasing review contact in Thread.')
    return recipient


def review_message(payload, recipient, correspondence, *, test=True):
    request = payload['request']
    items = {item['tu']:item for item in request['items']}
    descriptions = {'later':'Delayed / backordered','unavailable':'Unavailable / discontinued',
                    'other':'Other issue','yes':'Additional details require review'}
    rows = []
    for issue in payload['issues']:
        item = items[issue['tu']]
        details = [descriptions[issue['status']]]
        if issue.get('ship_date'):
            details.append(('Estimated pickup readiness: ' if issue.get('fulfillment')=='pickup' else 'Estimated ship date: ')+issue['ship_date'])
        if issue.get('note'):
            details.append(issue['note'])
        unit = 'yards' if item['unit']=='Yds Fabric' else 'sq. ft.'
        rows.append('<li><strong>'+escape(issue['tu']+' · '+item['pattern']+' / '+item['color'])+
                    '</strong> · '+escape(item['quantity']+' '+unit)+'<br>'+escape(' · '.join(details))+'</li>')
    body = '<p>A vendor purchase confirmation requires your review. Please coordinate the next step with the responsible salesperson and vendor. For a delay or alternative material, the salesperson must confirm the customer’s decision before proceeding.</p>'
    body += '<p><strong>Vendor:</strong> '+escape(request['vendor'])+'<br><strong>Sale:</strong> '+escape(request['sale_id'])
    body += '<br><strong>'+('Requested pickup readiness' if request.get('fulfillment')=='pickup' else 'Requested plant arrival')+':</strong> '+escape(request['needed_by'])+'</p><ul>'+''.join(rows)+'</ul>'
    if payload.get('reference'):
        body += '<p><strong>Vendor reference:</strong> '+escape(payload['reference'])+'</p>'
    body += '<p>Review the affected TUs in Airtable.</p>'
    links, attachments = correspondence
    if links or attachments:
        body += '<p>The original purchasing correspondence is included below.</p>'
    else:
        body += '<p>The original correspondence could not be retrieved automatically. Search the purchasing mailbox for '+escape(purchase_subjects(request)[0])+' and contact the vendor directly.</p>'
    if links:
        body += '<ul>'+''.join('<li><a href="'+escape(url,quote=True)+'">'+escape(label)+'</a></li>' for label,url in links)+'</ul>'
    if attachments:
        body += '<p>Original messages are attached for reference.</p>'
    if test:
        body = '<p><strong>TEST ONLY — fictional purchase request.</strong></p>'+body
    subject = ('TEST ONLY — ' if test else '')+'Material purchase needs review | '+request['vendor']+' | '+', '.join(i['tu'] for i in payload['issues'])
    return {'subject':subject,'body':{'contentType':'HTML','content':body},
            'toRecipients':[{'emailAddress':{'address':recipient}}], 'attachments':attachments}


def run_pending(*, client_factory=None):
    """Prepare before claiming a send. An ambiguous send is surfaced for manual review."""
    from ..config import settings
    if not (settings.purchase_review_emails_enabled and settings.purchase_card_ledger and settings.paid_order_registry_path):
        return
    if client_factory is None:
        from .crm_mail import CrmMailClient
        client_factory = CrmMailClient
    with closing(sqlite3.connect(settings.purchase_card_ledger,timeout=30)) as db:
        initialize(db)
        db.commit()
        rows = db.execute("SELECT id,payload FROM purchase_review_notifications WHERE status='Queued' ORDER BY last_attempt,rowid LIMIT 10").fetchall()
        for identity, raw in rows:
            payload = json.loads(raw)
            db.execute("UPDATE purchase_review_notifications SET last_attempt=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?",(identity,))
            db.commit()
            try:
                contact = review_recipient(settings.paid_order_registry_path)
                # The current receiver accepts fictional requests only. Explicitly route
                # rehearsals to an authorized internal test mailbox, never the real contact.
                live = payload['request'].get('live') is True
                recipient = contact if live else settings.purchase_review_test_recipient.strip().casefold()
                if not live and recipient not in {'nick@txtur.com','greg@txtur.com'}:
                    raise ValueError('Set the internal purchasing rehearsal recipient.')
                client = client_factory()
                correspondence_warning = None
                try:
                    correspondence = client.purchase_correspondence(purchase_subjects(payload['request']),payload['original_recipient'])
                except Exception as exc:
                    correspondence = ([], [])
                    correspondence_warning = 'Original correspondence could not be retrieved; review summary sent.'
                    log.warning('Purchase review correspondence unavailable: %s',type(exc).__name__)
                message = review_message(payload,recipient,correspondence,test=not live)
                policy=read_policy(settings.paid_order_registry_path)
                copies=set(policy.get('reviewCc',[]))
                if any(issue['status'] in ('later','unavailable') for issue in payload['issues']):
                    copies.update(payload['request'].get('salesperson_emails',[]))
                if any(re.search(r'\b(payment|credit card|ach|prepay|invoice payment)\b',issue.get('note',''),re.I) for issue in payload['issues']):
                    copies.update(policy.get('paymentRecipients',['adam@txtur.com','ap@txtur.com']))
                    copies.update(policy.get('paymentCc',['nick@txtur.com']))
                if live:
                    message['ccRecipients'] = [{'emailAddress':{'address':address}} for address in sorted(copies-{recipient})]
                    copies = set()
                else:
                    message['body']['content'] += '<p>Configured purchasing contact: '+escape(contact)+'</p>'
                if copies:
                    message['body']['content'] += '<p>Intended CC: '+escape(', '.join(sorted(copies)))+'</p>'
            except Exception as exc:
                db.execute('UPDATE purchase_review_notifications SET reason=? WHERE id=?',
                           ('Review email preparation pending: '+type(exc).__name__,identity))
                db.commit()
                log.warning('Purchase review email preparation failed: %s',type(exc).__name__)
                continue
            reserved = db.execute("UPDATE purchase_review_notifications SET status='Sending',recipient=?,reason=NULL WHERE id=? AND status='Queued'",(recipient,identity)).rowcount
            db.commit()
            if not reserved:
                continue
            try:
                client.send(message)
            except Exception:
                db.execute("UPDATE purchase_review_notifications SET status='Review',reason='Email delivery unverified. Check Sent Items before retrying.' WHERE id=?",(identity,))
            else:
                db.execute("UPDATE purchase_review_notifications SET status='Sent',reason=? WHERE id=?",(correspondence_warning,identity))
            db.commit()


def notification_status(ledger_path):
    if not ledger_path or not Path(ledger_path).is_file():
        return []
    with closing(sqlite3.connect(Path(ledger_path).resolve().as_uri()+'?mode=ro',uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_review_notifications'").fetchone():
            return []
        rows = db.execute('SELECT payload,status,recipient,reason FROM purchase_review_notifications ORDER BY rowid DESC LIMIT 100').fetchall()
    return [{'vendor':data['request']['vendor'],'tus':[issue['tu'] for issue in data['issues']],
             'status':status,'recipient':recipient,'reason':reason}
            for raw,status,recipient,reason in rows for data in [json.loads(raw)]]
