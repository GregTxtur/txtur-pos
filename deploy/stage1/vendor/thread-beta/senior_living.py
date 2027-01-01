"""First-party senior-living outreach in the existing Thread Sales registry.

Recipients are prospects, not leads. Only a valid submitted request creates a lead.
The public handler never returns recipient identity or access credentials.
"""
import hashlib
import json
import os
import re
import secrets
from datetime import date, timedelta
from uuid import UUID, uuid4
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import do_not_contact
import drafting_work as work
import lead_work
import workflow_settings
import senior_living_outreach as outreach

OWNER = 'nick@txtur.com'
SOURCE = 'Senior living campaign'
PAGE = 'https://www.txtur.com/commercial/senior-living/'
ACTIONS = {'seniorLivingOverview', 'seniorLivingSuppress', 'seniorLivingRetryMail', *outreach.ACTIONS}
TYPES = {'project': 'Start a conversation', 'appointment': 'Request an appointment',
         'catalog': 'Request catalog access', 'visit': 'Arrange a visit'}
EVENTS = {'visit', 'engaged', 'cta-project', 'cta-appointment', 'cta-catalog', 'cta-visit', 'cta-explore'}
METHODS = {'Video call', 'Phone call', 'Factory & showroom visit'}
TOKEN = re.compile(r'[A-Za-z0-9_-]{43}\Z')


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS senior_living_campaign (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, created TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS senior_living_recipient (
        id TEXT PRIMARY KEY, campaign TEXT NOT NULL REFERENCES senior_living_campaign(id),
        token_hash TEXT UNIQUE NOT NULL, assigned_url TEXT NOT NULL, name TEXT NOT NULL,
        organization TEXT NOT NULL, email TEXT NOT NULL, geography TEXT NOT NULL,
        recipient_type TEXT NOT NULL, suppressed INTEGER NOT NULL DEFAULT 0,
        UNIQUE(campaign,email));
      CREATE TABLE IF NOT EXISTS senior_living_event (
        recipient TEXT NOT NULL REFERENCES senior_living_recipient(id), visit TEXT NOT NULL,
        kind TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(recipient,visit,kind));
      CREATE TABLE IF NOT EXISTS senior_living_request (
        id TEXT PRIMARY KEY, digest TEXT NOT NULL, campaign TEXT REFERENCES senior_living_campaign(id),
        recipient TEXT REFERENCES senior_living_recipient(id), opportunity TEXT NOT NULL REFERENCES opportunity(id),
        requester_email TEXT NOT NULL, request_type TEXT NOT NULL, fields TEXT NOT NULL, at TEXT NOT NULL,
        forwarded INTEGER NOT NULL DEFAULT 0, mail_id TEXT UNIQUE NOT NULL REFERENCES lead_mail(id));
      CREATE INDEX IF NOT EXISTS senior_living_request_email ON senior_living_request(requester_email,campaign);
      CREATE TABLE IF NOT EXISTS senior_living_rate (
        key TEXT NOT NULL, bucket INTEGER NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL,
        PRIMARY KEY(key,bucket,kind));''')
    outreach.initialize(db)


def text(data, key, limit, required=False):
    value = data.get(key, '')
    if not isinstance(value, str) or len(value) > limit or '\x00' in value:
        raise ValueError('Invalid ' + key + '.')
    value = value.strip()
    if required and not value:
        raise ValueError('Please complete ' + key + '.')
    return value


def email(value):
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', value) or len(value) > 254:
        raise ValueError('Enter a valid email address.')
    return value.casefold()


def identity(value):
    try:
        return str(UUID(value))
    except (ValueError, TypeError, AttributeError):
        raise ValueError('Invalid request reference.') from None


def create_campaign(db, name):
    campaign = uuid4().hex
    db.execute('INSERT INTO senior_living_campaign VALUES(?,?,?)', (campaign, name, work.clock().isoformat()))
    return campaign


def add_recipient(db, campaign, values, origin=PAGE):
    address = email(text(values, 'email', 254, True))
    existing = db.execute('SELECT assigned_url FROM senior_living_recipient WHERE campaign=? AND email=?', (campaign,address)).fetchone()
    if existing:
        return existing['assigned_url']
    # Keep the assigned URL only in the access-controlled Staff record. Lookups use its digest.
    token = secrets.token_urlsafe(32)
    url = origin + '?r=' + token
    db.execute('''INSERT INTO senior_living_recipient(id,campaign,token_hash,assigned_url,name,organization,email,geography,recipient_type)
                   VALUES(?,?,?,?,?,?,?,?,?)''', (uuid4().hex,campaign,hashlib.sha256(token.encode()).hexdigest(),url,
        text(values,'name',120,True),text(values,'organization',160,True),address,text(values,'geography',100),text(values,'recipientType',100)))
    return url


def recipient(db, raw):
    if not isinstance(raw,str) or not TOKEN.fullmatch(raw):
        return None
    return db.execute('SELECT * FROM senior_living_recipient WHERE token_hash=?', (hashlib.sha256(raw.encode()).hexdigest(),)).fetchone()


def garbage_collect(db):
    cutoff = (work.clock()-timedelta(days=180)).isoformat()
    db.execute('DELETE FROM senior_living_event WHERE at<?',(cutoff,))
    db.execute('DELETE FROM senior_living_rate WHERE bucket<?',(int(work.clock().timestamp())//3600-2,))


def rate_limit(db,key,kind):
    bucket = int(work.clock().timestamp())//3600
    db.execute('''INSERT INTO senior_living_rate VALUES(?,?,?,1)
        ON CONFLICT(key,bucket,kind) DO UPDATE SET count=count+1''',(key,bucket,kind))
    count = db.execute('SELECT count FROM senior_living_rate WHERE key=? AND bucket=? AND kind=?',(key,bucket,kind)).fetchone()[0]
    return count <= (25 if kind=='submit' else 600)


def record_event(db,data,scanner=False):
    # Do not treat an HTTP GET or an automated prefetch as recipient-link activity.
    if scanner or data.get('visible') is not True or data.get('interaction') is not True:
        return {'accepted':True}
    kind = text(data,'kind',30)
    if kind not in EVENTS:
        raise ValueError('Unknown engagement event.')
    visit = identity(data.get('visit'))
    row = recipient(db,data.get('token'))
    if row and not row['suppressed']:
        db.execute('INSERT OR IGNORE INTO senior_living_event VALUES(?,?,?,?)',(row['id'],visit,kind,work.clock().isoformat()))
    return {'accepted':True}


def request_fields(data):
    kind = text(data,'intent',20,True)
    if kind not in TYPES:
        raise ValueError('Choose a request type.')
    address = email(text(data,'email',254,True))
    if address != email(text(data,'confirmEmail',254,True)):
        raise ValueError('Your email addresses must match.')
    if text(data,'website',200):
        raise ValueError('Unable to accept this request.')
    fields = {'intent':kind, 'name':text(data,'name',120,True), 'company':text(data,'company',160,True),
              'email':address,'phone':text(data,'phone',60),'notes':text(data,'notes',2000)}
    if kind in {'appointment','visit'}:
        method = text(data,'method',50,True)
        if method not in METHODS or kind=='visit' and method!='Factory & showroom visit':
            raise ValueError('Choose a meeting preference.')
        preferred = text(data,'date',10)
        zone = text(data,'timeZone',80,True)
        window = text(data,'time',20)
        if window not in {'','Morning','Afternoon'}:
            raise ValueError('Choose a business-hour preference.')
        try:
            tz = ZoneInfo(zone)
            if preferred:
                day = date.fromisoformat(preferred)
                if day <= work.clock().astimezone(tz).date() or day.weekday()>=5:
                    raise ValueError
        except (ValueError,ZoneInfoNotFoundError):
            raise ValueError('Choose a future weekday and valid time zone.') from None
        fields.update(method=method,date=preferred,time=window,timeZone=zone)
    return fields


def submit(db,data):
    import project_registry as registry
    request_id = identity(data.get('requestId'))
    fields = request_fields(data)
    link = recipient(db,data.get('token'))
    # Suppressed links do not accumulate new attribution; the independent requester can still contact us.
    if link and link['suppressed']:
        link = None
    campaign = link['campaign'] if link else None
    link_id = link['id'] if link else None
    raw_token = data.get('token')
    token_digest = hashlib.sha256(raw_token.encode()).hexdigest() if isinstance(raw_token,str) and TOKEN.fullmatch(raw_token) else ''
    digest = hashlib.sha256(json.dumps({'fields':fields,'tokenDigest':token_digest},sort_keys=True).encode()).hexdigest()
    previous = db.execute('SELECT digest FROM senior_living_request WHERE id=?',(request_id,)).fetchone()
    if previous:
        if previous['digest']!=digest:
            raise ValueError('This request was already submitted with different details. Start a new request.')
        return {'saved':True,'requestId':request_id}
    staff = next((p for p in lead_work.staff(db) if p['email']==OWNER and p['role'] in {'Sales','Management'} and not p.get('disabled')),None)
    if not staff:
        raise ValueError('The request service is temporarily unavailable. Please try again.')
    actor = {'email':OWNER,'name':staff['name'],'showroom':staff['market']}
    # Match this campaign's open lead by the submitted email, never the recipient's email.
    old = db.execute('''SELECT r.opportunity FROM senior_living_request r JOIN sales_customer s ON s.opportunity=r.opportunity
        JOIN lead_intake l ON l.opportunity=r.opportunity
        WHERE r.requester_email=? AND r.campaign IS ? AND s.stage='Lead' AND l.assigned=?
        AND NOT EXISTS (SELECT 1 FROM sales_archive a WHERE a.opportunity=r.opportunity)
        ORDER BY r.at DESC LIMIT 1''',(fields['email'],campaign,OWNER)).fetchone()
    now = work.clock(); deadline=(work.localdate(now)+timedelta(days=workflow_settings.get(db)['New lead'])).isoformat()
    forwarded = bool(link and link['email']!=fields['email'])
    attribution = {'campaign':campaign,'recipient':link_id,'forwarded':forwarded}
    intake = {**fields,'requestType':TYPES[fields['intent']],'campaign':campaign or 'Direct senior living',
              'recipientReference':link_id or '', 'lastRequestId':request_id,'sourceUrl':PAGE,'submittedAt':now.isoformat(),
              'forwarded':forwarded}
    if old:
        opportunity = old['opportunity']
        db.execute('UPDATE lead_intake SET fields=?,due=? WHERE opportunity=?',(json.dumps(intake),deadline,opportunity))
    else:
        opportunity='SALE-'+uuid4().hex
        # A common organization phone is not proof of customer identity. Resolve by submitted email.
        phone=fields['phone']; key=registry.phone_key(phone)
        if key and any(registry.phone_key(row['phone'])==key and row['email']!=fields['email'] for row in db.execute("SELECT phone,email FROM shared_customer WHERE phone<>''")):
            phone=''
        result=registry.dispatch(db,{'action':'create','id':opportunity,'kind':'lead','source':'senior-living',
            'title':(fields['company']+' · '+TYPES[fields['intent']])[:200],'customer':fields['name'],
            'email':fields['email'],'phone':phone,'store':staff['market']},actor,'Thread')
        preference='Showroom' if fields.get('method')=='Factory & showroom visit' else 'Remote' if fields.get('method') else ''
        db.execute('''INSERT INTO lead_intake(opportunity,creator,source,market,preference,scope,state,reason,assigned,created,due,introduction,fields,subject,body)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)''',(opportunity,OWNER,SOURCE,staff['market'],preference,'','Assigned','',OWNER,now.isoformat(),deadline,'Not applicable',json.dumps(intake),'',''))
    registry.event(db,opportunity,actor,'Thread','Senior living website request received',record=request_id,detail=TYPES[fields['intent']],key='senior-living:'+request_id)
    sale=registry.project_row(db,opportunity)
    subject='TXTUR Senior Living | '+TYPES[fields['intent']]+' | '+fields['company'].replace('\r',' ').replace('\n',' ')
    body='\n'.join([f'Request ID: {request_id}',f'Sales ID: {sale["salesId"]}',f'Request: {TYPES[fields["intent"]]}',
        f'Name: {fields["name"]}',f'Organization: {fields["company"]}',f'Email: {fields["email"]}',f'Phone: {fields["phone"]}',
        *([f'Meeting: {fields["method"]}',f'Preferred date: {fields["date"] or "Flexible"}',f'Time: {fields["time"] or "Flexible"} ({fields["timeZone"]})'] if 'method' in fields else []),
        f'Project details: {fields["notes"]}',f'Campaign: {campaign or "Direct"}',f'Recipient reference: {link_id or "None"}',f'Forwarded/different requester: {forwarded}',
        f'Thread: https://thread.txturtools.com/?view=senior-living&lead={opportunity}',f'Source: {PAGE}'])
    mail_id='senior-living:'+request_id
    status='Queued' if os.environ.get('TXTUR_SENIOR_LIVING_MAIL_ENABLED')=='1' or os.environ.get('TXTUR_SENIOR_LIVING_TEST_SINK')=='1' else 'Held for review'
    db.execute('INSERT INTO lead_mail(id,opportunity,kind,sender,recipient,subject,body,ready_at,status) VALUES(?,?,?,?,?,?,?,?,?)',
        (mail_id,opportunity,'seniorLivingNotification',OWNER,OWNER,subject,body,now.isoformat(),status))
    db.execute('INSERT INTO senior_living_request VALUES(?,?,?,?,?,?,?,?,?,?,?)',
        (request_id,digest,campaign,link_id,opportunity,fields['email'],fields['intent'],json.dumps(fields),now.isoformat(),int(forwarded),mail_id))
    # The lead, request and notification outbox are committed in the same transaction by the registry handler.
    return {'saved':True,'requestId':request_id}


def overview(db):
    rows=[]
    for c in db.execute('SELECT * FROM senior_living_campaign ORDER BY created DESC').fetchall():
        recipients=[]
        for r in db.execute('SELECT * FROM senior_living_recipient WHERE campaign=? ORDER BY organization,name',(c['id'],)).fetchall():
            events=db.execute('SELECT kind,at FROM senior_living_event WHERE recipient=? ORDER BY at',(r['id'],)).fetchall()
            visits=[e['at'] for e in events if e['kind']=='visit'];requests=db.execute('''SELECT q.id,q.request_type,q.requester_email,q.forwarded,q.at,q.opportunity,m.status FROM senior_living_request q JOIN lead_mail m ON m.id=q.mail_id WHERE q.recipient=? ORDER BY q.at DESC''',(r['id'],)).fetchall()
            recipients.append({'id':r['id'],'name':r['name'],'organization':r['organization'],'email':r['email'],'geography':r['geography'],
                'recipientType':r['recipient_type'],'url':r['assigned_url'],'suppressed':bool(r['suppressed']),'doNotContact':do_not_contact.blocked(db,r['email']),
                'firstVisit':visits[0] if visits else '', 'lastVisit':visits[-1] if visits else '', 'visits':len(visits),
                'engaged':any(e['kind']=='engaged' or e['kind'].startswith('cta-') for e in events),
                'clicks':sum(e['kind'].startswith('cta-') for e in events),'requests':[dict(q) for q in requests]})
        template=db.execute('SELECT subject,body,at FROM senior_living_template WHERE campaign=?',(c['id'],)).fetchone()
        rows.append({'id':c['id'],'name':c['name'],'template':dict(template) if template else None,'variables':outreach.variables(db,c['id']),'footer':outreach.FOOTER.strip(),'recipients':recipients,'batches':outreach.overview(db,c['id'])})
    direct=[dict(r) for r in db.execute('''SELECT q.id,q.request_type,q.requester_email,q.at,q.opportunity,m.status FROM senior_living_request q JOIN lead_mail m ON m.id=q.mail_id WHERE q.recipient IS NULL ORDER BY q.at DESC''')]
    return {'campaigns':rows,'directRequests':direct}


def dispatch(db,data,actor,app):
    if app!='Thread' or actor.get('email','').casefold()!=OWNER:
        raise ValueError('Senior living campaign review is restricted to its owner.')
    garbage_collect(db)
    action=data['action']
    if action in outreach.ACTIONS:
        return {**outreach.dispatch(db,data,OWNER),**overview(db)}
    if action=='seniorLivingSuppress':
        if type(data.get('suppressed')) is not bool:raise ValueError('Choose suppression status.')
        db.execute('UPDATE senior_living_recipient SET suppressed=? WHERE id=?',(int(data['suppressed']),text(data,'id',40,True)))
    elif action=='seniorLivingRetryMail':
        if data.get('confirmedNotSent') is not True:raise ValueError('Confirm delivery was not made before retrying.')
        # Explicit staff reconciliation only for uncertain delivery; never automatically duplicate provider sends.
        if os.environ.get('TXTUR_SENIOR_LIVING_MAIL_ENABLED')!='1' and os.environ.get('TXTUR_SENIOR_LIVING_TEST_SINK')!='1':
            raise ValueError('Notification sending is disabled.')
        db.execute("UPDATE lead_mail SET status='Queued',detail='' WHERE id=? AND kind='seniorLivingNotification' AND status='Delivery review'",('senior-living:'+identity(data.get('id')),))
    return overview(db)
