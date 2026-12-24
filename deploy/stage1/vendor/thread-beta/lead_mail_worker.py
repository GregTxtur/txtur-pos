"""Persistent introduction delivery worker. Runs only with explicit mail configuration."""
import os
import sys
import time
from pathlib import Path
from urllib.parse import quote

import drafting_work as work
import project_registry as registry


def deliver_one(connect, send, now=None):
    now=now or work.clock()
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        row=db.execute("SELECT * FROM lead_mail WHERE status='Queued' AND ready_at<=? ORDER BY ready_at,id LIMIT 1",(now.isoformat(),)).fetchone()
        if not row:return False
        job=dict(row)
        db.execute("UPDATE lead_mail SET status='Sending' WHERE id=?",(job['id'],))
    # The provider send and local commit cannot be atomic. A crash or ambiguous
    # provider response requires review rather than an automatic duplicate send.
    try:
        send(job)
        status, detail = 'Sent', ''
    except Exception:
        status, detail = 'Delivery review', 'Delivery could not be confirmed. Check the sender’s sent mailbox before any retry.'
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        db.execute('UPDATE lead_mail SET status=?,detail=?,sent_at=? WHERE id=?',(status,detail,now.isoformat() if status=='Sent' else '',job['id']))
        if job['kind']=='customer':
            db.execute('UPDATE lead_intake SET introduction=? WHERE opportunity=?',(status,job['opportunity']))
            registry.event(db,job['opportunity'],{'email':job['sender'],'name':job['sender']},'Thread','Introduction email sent' if status=='Sent' else 'Introduction delivery requires review',key='intro-delivery:'+job['id'])
    return True


def graph_transport():
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from app.services.crm_mail import CrmMailClient
    allowed={email.strip().casefold() for email in os.environ.get('TXTUR_INTRO_MAIL_SENDERS','').split(',') if email.strip()}
    if not allowed:raise RuntimeError('Configure the permitted introduction sender mailboxes.')
    client=CrmMailClient()
    def send(job):
        sender=job['sender'].casefold()
        if sender not in allowed:raise ValueError('This staff mailbox is not authorized for introduction delivery.')
        client.mailbox_url=f'https://graph.microsoft.com/v1.0/users/{quote(sender,safe="")}'
        client.send({'subject':job['subject'],'body':{'contentType':'Text','content':job['body']},
                     'toRecipients':[{'emailAddress':{'address':job['recipient']}}]})
    return send


if __name__=='__main__':
    if os.environ.get('TXTUR_INTRO_MAIL_ENABLED')!='1':raise SystemExit('Introduction sending is disabled.')
    from sales_bridge import connect
    sender=graph_transport()
    while True:
        if not deliver_one(connect,sender):time.sleep(5)
