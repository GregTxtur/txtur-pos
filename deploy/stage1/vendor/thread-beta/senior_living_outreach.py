"""Owner-reviewed outreach batches; each recipient is reserved exactly once."""
import json
import os
import re
from datetime import timedelta
from uuid import uuid4

import do_not_contact
import drafting_work as work

ACTIONS = {'seniorLivingImport', 'seniorLivingPrepareBatch', 'seniorLivingReleaseBatch', 'seniorLivingTestEmail', 'seniorLivingCancelBatch', 'seniorLivingReconcileOutreach', 'seniorLivingSaveTemplate'}
FIELDS = {'contact_name', 'operator', 'state', 'region', 'email', 'link', 'greeting'}
VARIABLE = re.compile(r'\{\{\s*([a-z0-9_]+)\s*\}\}')
COLUMNS = {'email', 'name', 'organization', 'state', 'region', 'sourceUrl', 'website'}
# Added to every outreach email and checked again at sending. US law asks for a postal address and a way to opt out.
FOOTER = '\n\n--\nTXTUR\n13 Church Ave SE, Roanoke, VA 24011\n\nIf you’d prefer I didn’t reach out again about TXTUR, just reply and let me know.'
STALE = timedelta(hours=12)


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS senior_living_contact_detail (
        recipient TEXT PRIMARY KEY REFERENCES senior_living_recipient(id), state TEXT NOT NULL,
        region TEXT NOT NULL, source_url TEXT NOT NULL, website TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS senior_living_batch (
        id TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES senior_living_campaign(id),
        name TEXT NOT NULL, created TEXT NOT NULL, released TEXT NOT NULL DEFAULT '');
      CREATE TABLE IF NOT EXISTS senior_living_outreach_mail (
        id TEXT PRIMARY KEY, batch TEXT NOT NULL REFERENCES senior_living_batch(id),
        recipient_id TEXT REFERENCES senior_living_recipient(id), sender TEXT NOT NULL,
        recipient TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
        status TEXT NOT NULL, ready_at TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '', is_test INTEGER NOT NULL DEFAULT 0);
      CREATE UNIQUE INDEX IF NOT EXISTS senior_living_outreach_once ON senior_living_outreach_mail(recipient_id)
        WHERE is_test=0 AND status<>'Canceled';
      CREATE TABLE IF NOT EXISTS senior_living_template (
        campaign TEXT PRIMARY KEY REFERENCES senior_living_campaign(id), subject TEXT NOT NULL,
        body TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);''')
    if 'extra' not in {column['name'] for column in db.execute('PRAGMA table_info(senior_living_contact_detail)')}:
        db.execute("ALTER TABLE senior_living_contact_detail ADD COLUMN extra TEXT NOT NULL DEFAULT '{}'")


def enabled():
    return os.environ.get('TXTUR_SENIOR_LIVING_OUTREACH_ENABLED') == '1'


def extra_columns(row):
    """Any other spreadsheet column becomes a variable: "Bed Count" is {{bed_count}}."""
    result = {}
    for header, value in row.items():
        if header in COLUMNS or not str(header).strip():
            continue
        name = re.sub(r'[^a-z0-9]+', '_', str(header).casefold()).strip('_')
        if not name or name in FIELDS or name in result:
            raise ValueError(f'Rename the column "{str(header)[:60]}". Its name is already used.')
        if not isinstance(value, str) or len(value) > 500 or '\x00' in value:
            raise ValueError(f'Shorten the values in the column "{str(header)[:60]}".')
        result[name] = value.strip()
    if len(result) > 25:
        raise ValueError('Import no more than 25 extra columns.')
    return result


def cancel_blocked(db):
    """Stop anything not yet sent to an address on the Do Not Contact list."""
    db.execute('''UPDATE senior_living_outreach_mail SET status='Canceled',detail='Do Not Contact'
        WHERE status IN ('Draft','Queued') AND is_test=0 AND recipient IN (SELECT email FROM marketing_do_not_contact)''')


def import_rows(db, data):
    import senior_living as sl
    rows = data.get('rows')
    if not isinstance(rows, list) or not 1 <= len(rows) <= 1000:
        raise ValueError('Import between 1 and 1,000 contacts at a time.')
    campaign = data.get('campaign')
    if campaign and not db.execute('SELECT 1 FROM senior_living_campaign WHERE id=?', (campaign,)).fetchone():
        raise ValueError('Campaign not found.')
    validated = []
    for row in rows:
        if not isinstance(row, dict):
            raise ValueError('Invalid recipient row.')
        address = sl.email(sl.text(row, 'email', 254, True))
        name = sl.text(row, 'name', 120)
        operator = sl.text(row, 'organization', 160)
        state = sl.text(row, 'state', 100)
        region = sl.text(row, 'region', 100)
        source = sl.text(row, 'sourceUrl', 1000)
        website = sl.text(row, 'website', 1000)
        validated.append((address, name, operator, state, region, source, website, json.dumps(extra_columns(row))))
    if not campaign:
        campaign = sl.create_campaign(db, sl.text(data, 'name', 160, True))
    for address, name, operator, state, region, source, website, extra in validated:
        # Existing links are reused, including for repeat imports.
        sl.add_recipient(db, campaign, {'email':address, 'name':name or 'Contact', 'organization':operator or 'Organization', 'geography':region or state})
        recipient = db.execute('SELECT id FROM senior_living_recipient WHERE campaign=? AND email=?',(campaign,address)).fetchone()[0]
        db.execute('UPDATE senior_living_recipient SET name=?,organization=?,geography=? WHERE id=?',(name,operator,region or state,recipient))
        db.execute('INSERT INTO senior_living_contact_detail(recipient,state,region,source_url,website,extra) VALUES(?,?,?,?,?,?) ON CONFLICT(recipient) DO UPDATE SET state=excluded.state,region=excluded.region,source_url=excluded.source_url,website=excluded.website,extra=excluded.extra', (recipient,state,region,source,website,extra))
    return campaign


def render(template, row):
    values = {'contact_name':row['name'], 'operator':row['organization'], 'state':row['state'] or '', 'region':row['region'] or row['geography'], 'email':row['email'], 'link':row['assigned_url'], 'greeting': 'Hello '+row['name']+',' if row['name'] else 'Hello,'}
    values = {**json.loads(row['extra'] or '{}'), **values}
    used = set(VARIABLE.findall(template))
    if used - set(values):
        raise ValueError('Unknown template variable: ' + ', '.join(sorted(used - set(values))))
    blank = sorted(name for name in used if not values[name])
    if blank:
        raise ValueError(f"{row['email']} has no {', '.join(blank)}. Add it to the spreadsheet and import again, or take it out of the message.")
    return VARIABLE.sub(lambda match: values[match.group(1)], template)


def message_text(data):
    import senior_living as sl
    subject = sl.text(data, 'subject', 200, True)
    body = sl.text(data, 'body', 12000, True)
    if '\n' in subject or '\r' in subject:
        raise ValueError('Email subject must be one line.')
    if not re.search(r'\{\{\s*link\s*\}\}',body):
        raise ValueError('Include {{link}} in the email body.')
    return subject, body


def save_template(db, data, owner):
    import senior_living as sl
    campaign = sl.text(data, 'campaign', 40, True)
    if not db.execute('SELECT 1 FROM senior_living_campaign WHERE id=?', (campaign,)).fetchone():
        raise ValueError('Campaign not found.')
    subject, body = message_text(data)
    unknown = set(VARIABLE.findall(subject + body)) - set(variables(db, campaign))
    if unknown:
        raise ValueError('Unknown template variable: ' + ', '.join(sorted(unknown)))
    db.execute('''INSERT INTO senior_living_template VALUES(?,?,?,?,?) ON CONFLICT(campaign)
        DO UPDATE SET subject=excluded.subject,body=excluded.body,actor=excluded.actor,at=excluded.at''',
        (campaign, subject, body, owner, work.clock().isoformat()))


def variables(db, campaign):
    extra = set()
    for row in db.execute('SELECT d.extra FROM senior_living_contact_detail d JOIN senior_living_recipient r ON r.id=d.recipient WHERE r.campaign=?', (campaign,)):
        extra |= set(json.loads(row['extra']))
    return sorted(FIELDS) + sorted(extra)


def prepare(db, data, owner):
    import senior_living as sl
    campaign = sl.text(data, 'campaign', 40, True)
    name = sl.text(data, 'name', 160, True)
    subject, body = message_text(data)
    ids = data.get('recipients')
    if not isinstance(ids,list) or not ids or len(ids)>1000 or len(set(ids))!=len(ids):
        raise ValueError('Select unique recipients for this batch.')
    rows=[]
    for rid in ids:
        row=db.execute('''SELECT r.*,d.state,d.region,d.extra FROM senior_living_recipient r LEFT JOIN senior_living_contact_detail d ON d.recipient=r.id WHERE r.id=? AND r.campaign=? AND r.suppressed=0''',(rid,campaign)).fetchone()
        if not row or db.execute("SELECT 1 FROM senior_living_outreach_mail WHERE recipient_id=? AND is_test=0 AND status<>'Canceled'",(rid,)).fetchone():
            raise ValueError('One or more recipients are unavailable or already included in an outreach batch.')
        if do_not_contact.blocked(db, row['email']):
            raise ValueError(f"{row['email']} is on the Do Not Contact list.")
        rendered_subject=render(subject,row)
        if '\n' in rendered_subject or '\r' in rendered_subject:
            raise ValueError('Email subject must be one line.')
        rows.append((row,rendered_subject,render(body,row)+FOOTER))
    batch=uuid4().hex
    db.execute('INSERT INTO senior_living_batch(id,campaign,name,created) VALUES(?,?,?,?)',(batch,campaign,name,work.clock().isoformat()))
    for row,subject,body in rows:
        db.execute('INSERT INTO senior_living_outreach_mail(id,batch,recipient_id,sender,recipient,subject,body,status) VALUES(?,?,?,?,?,?,?,?)',(uuid4().hex,batch,row['id'],owner,row['email'],subject,body,'Draft'))
    return batch


def release(db,data,owner):
    batch=db.execute('SELECT * FROM senior_living_batch WHERE id=?',(data.get('batch'),)).fetchone()
    if not batch:raise ValueError('Batch not found.')
    if data.get('confirmed') is not True or not enabled():raise ValueError('Confirm the batch and enable outreach delivery before release.')
    if batch['released']:return
    count=db.execute("SELECT count(*) FROM senior_living_outreach_mail WHERE batch=? AND status='Draft' AND is_test=0",(batch['id'],)).fetchone()[0]
    if data.get('count')!=count or count==0:raise ValueError('Review the current batch recipient count before release.')
    if db.execute('''SELECT 1 FROM senior_living_outreach_mail m JOIN senior_living_recipient r ON r.id=m.recipient_id WHERE m.batch=? AND r.suppressed=1''',(batch['id'],)).fetchone():raise ValueError('A recipient is suppressed; cancel or rebuild the batch.')
    if db.execute("SELECT 1 FROM senior_living_outreach_mail WHERE batch=? AND status='Draft' AND recipient IN (SELECT email FROM marketing_do_not_contact)",(batch['id'],)).fetchone():raise ValueError('A recipient is on the Do Not Contact list; cancel or rebuild the batch.')
    now=work.clock().isoformat()
    db.execute('UPDATE senior_living_batch SET released=? WHERE id=?',(now,batch['id']))
    db.execute("UPDATE senior_living_outreach_mail SET status='Queued',ready_at=? WHERE batch=? AND status='Draft' AND is_test=0",(now,batch['id']))


def overview(db,campaign):
    rows=[]
    for batch in db.execute('SELECT * FROM senior_living_batch WHERE campaign=? ORDER BY created DESC',(campaign,)):
        messages=[dict(m) for m in db.execute('SELECT id,recipient_id,recipient,subject,body,status,sent_at,detail,is_test FROM senior_living_outreach_mail WHERE batch=? ORDER BY recipient',(batch['id'],))]
        rows.append({**dict(batch),'messages':messages})
    return rows


def dispatch(db,data,owner):
    action=data['action']
    if action=='seniorLivingImport':return {'campaign':import_rows(db,data)}
    if action=='seniorLivingSaveTemplate':save_template(db,data,owner);return {}
    if action=='seniorLivingPrepareBatch':return {'batch':prepare(db,data,owner)}
    if action=='seniorLivingReleaseBatch':release(db,data,owner);return {}
    if action=='seniorLivingReconcileOutreach':
        if data.get('confirmed') is not True:raise ValueError('Check Sent Items and confirm the result.')
        row=db.execute('SELECT * FROM senior_living_outreach_mail WHERE id=?',(data.get('message'),)).fetchone()
        if not row or row['status']!='Delivery review':raise ValueError('Only delivery-review messages can be reconciled.')
        result=data.get('result')
        if result=='sent':db.execute("UPDATE senior_living_outreach_mail SET status='Sent',sent_at=?,detail='Confirmed in Sent Items' WHERE id=?",(work.clock().isoformat(),row['id']))
        elif result=='not-sent' and not row['is_test'] and do_not_contact.blocked(db,row['recipient']):db.execute("UPDATE senior_living_outreach_mail SET status='Canceled',detail='Do Not Contact' WHERE id=?",(row['id'],))
        elif result=='not-sent' and enabled():db.execute("UPDATE senior_living_outreach_mail SET status='Queued',ready_at=?,detail='' WHERE id=?",(work.clock().isoformat(),row['id']))
        else:raise ValueError('Select a valid outcome with delivery enabled.')
        return {}
    if action=='seniorLivingCancelBatch':
        batch=db.execute('SELECT released FROM senior_living_batch WHERE id=?',(data.get('batch'),)).fetchone()
        if not batch or batch['released']:raise ValueError('Only an unreleased batch can be canceled.')
        db.execute("UPDATE senior_living_outreach_mail SET status='Canceled' WHERE batch=? AND status='Draft' AND is_test=0",(data.get('batch'),))
        return {}
    if action=='seniorLivingTestEmail':
        if not enabled():raise ValueError('Outreach delivery is disabled.')
        row=db.execute('''SELECT m.*,r.assigned_url FROM senior_living_outreach_mail m JOIN senior_living_recipient r ON r.id=m.recipient_id WHERE m.batch=? AND is_test=0 ORDER BY m.recipient LIMIT 1''',(data.get('batch'),)).fetchone()
        if not row:raise ValueError('Prepare the batch first.')
        from senior_living import PAGE
        db.execute('INSERT INTO senior_living_outreach_mail(id,batch,sender,recipient,subject,body,status,ready_at,is_test) VALUES(?,?,?,?,?,?,?,?,1)',(uuid4().hex,row['batch'],owner,owner,'[TEST] '+row['subject'],row['body'].replace(row['assigned_url'],PAGE),'Queued',work.clock().isoformat()))
        return {}
    raise ValueError('Unknown campaign action.')


def hold_old(db, now, restarting=False):
    """After an outage or a crash, unsent outreach waits for a person instead of going out late or twice."""
    db.execute('''UPDATE senior_living_outreach_mail SET status='Delivery review',detail='Check the sender’s Sent Items before retrying.'
        WHERE status='Queued' AND ready_at<? OR status='Sending' AND ?''', ((now-STALE).isoformat(), restarting))


def deliver_one(connect,send,now=None):
    if not enabled():return False
    now=now or work.clock()
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        db.execute("UPDATE senior_living_outreach_mail SET status='Canceled',detail='Recipient suppressed' WHERE status='Queued' AND is_test=0 AND recipient_id IN (SELECT id FROM senior_living_recipient WHERE suppressed=1)")
        cancel_blocked(db)
        row=db.execute("SELECT * FROM senior_living_outreach_mail WHERE status='Queued' AND ready_at<=? ORDER BY ready_at,id LIMIT 1",(now.isoformat(),)).fetchone()
        if not row:return False
        job={**dict(row),'kind':'seniorLivingOutreach'}
        if not job['body'].endswith(FOOTER):
            db.execute("UPDATE senior_living_outreach_mail SET status='Canceled',detail='The address and opt-out line were missing. Prepare this message again.' WHERE id=?",(job['id'],))
            return True
        db.execute("UPDATE senior_living_outreach_mail SET status='Sending' WHERE id=?",(job['id'],))
    try:
        send(job)
        status,detail='Sent',''
    except Exception:
        status,detail='Delivery review','Check the sender’s Sent Items before retrying.'
    with connect() as db:
        db.execute('UPDATE senior_living_outreach_mail SET status=?,detail=?,sent_at=? WHERE id=?',(status,detail,now.isoformat() if status=='Sent' else '',job['id']))
    return True
