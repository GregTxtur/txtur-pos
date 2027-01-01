"""Persistent introduction delivery worker. Runs only with explicit mail configuration."""
import os
import sys
import time
from pathlib import Path
from urllib.parse import quote

import drafting_work as work
import project_registry as registry
import senior_living_outreach as outreach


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
        elif job['kind']=='seniorLivingNotification':
            registry.event(db,job['opportunity'],{'email':job['sender'],'name':job['sender']},'Thread',
                           'Senior living notification sent' if status=='Sent' else 'Senior living notification requires delivery review',key='senior-living-mail:'+job['id']+':'+status)
        elif job['kind']=='quote':
            registry.event(db,job['opportunity'],{'email':job['sender'],'name':job['sender']},'Thread',
                           'Quote email sent' if status=='Sent' else 'Quote email delivery requires review',
                           key='quote-delivery:'+job['id'])
            if status=='Sent':
                number, _, revision = job['id'].partition(':quote:')
                work.signal(db,registry.project_row(db,job['opportunity']),
                            {'email':job['sender'],'name':job['sender']},'quoteShared',number,
                            revision=revision,occurred=now.isoformat())
    return True


def graph_transport():
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from app.services.crm_mail import CrmMailClient
    allowed={email.strip().casefold() for email in os.environ.get('TXTUR_INTRO_MAIL_SENDERS','').split(',') if email.strip()}
    if not allowed:raise RuntimeError('Configure the permitted introduction sender mailboxes.')
    client=CrmMailClient()
    def send(job):
        if job['kind']=='seniorLivingNotification' and os.environ.get('TXTUR_SENIOR_LIVING_MAIL_ENABLED')!='1':
            raise ValueError('Senior living notification sending is disabled.')
        if job['kind']=='seniorLivingOutreach' and not outreach.enabled():
            raise ValueError('Senior living outreach sending is disabled.')
        sender=job['sender'].casefold()
        if sender not in allowed:raise ValueError('This staff mailbox is not authorized for introduction delivery.')
        client.mailbox_url=f'https://graph.microsoft.com/v1.0/users/{quote(sender,safe="")}'
        message={'subject':job['subject'],'body':{'contentType':job.get('content_type','Text'),'content':job['body']},
                 'toRecipients':[{'emailAddress':{'address':job['recipient']}}]}
        if job.get('cc'):
            message['ccRecipients']=[{'emailAddress':{'address':job['cc']}}]
        client.send(message)
    return send


if __name__=='__main__':
    if os.environ.get('TXTUR_INTRO_MAIL_ENABLED')!='1':raise SystemExit('Introduction sending is disabled.')
    from sales_bridge import connect
    sender=graph_transport()
    while True:
        with connect() as db:outreach.hold_old(db,work.clock())
        if not deliver_one(connect,sender):
            outreach.deliver_one(connect,sender)
            time.sleep(5)
