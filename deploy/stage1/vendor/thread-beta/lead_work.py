"""Shared introduction, review and qualification workflow. No mail is sent here."""
import json
import os
import re
from datetime import date, timedelta
from urllib.parse import urlsplit

import drafting_work as work
import staff_registry
import workflow_settings

SCOPES = {'', 'single_piece', 'one_room', 'several_rooms', 'entire_home', 'exploring'}
PREFERENCES = {'', 'Showroom', 'Remote', 'In-home'}
MARKETS = {'Richmond', 'Roanoke'}
SYSTEM = {'email': 'website@txtur.invalid', 'name': 'Website consultation'}
ACTIONS = {'introductionSubmit', 'consultationSubmit', 'leadReview', 'leadStaffSave', 'leadQueue', 'leadFollowup', 'consultationStatus', 'quoteMailQueue'}


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS lead_staff (
        email TEXT PRIMARY KEY, name TEXT NOT NULL, market TEXT NOT NULL, role TEXT NOT NULL,
        eligibility TEXT NOT NULL, priority INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS lead_staff_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, actor TEXT NOT NULL,
        recorded TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lead_rotation (
        market TEXT NOT NULL, preference TEXT NOT NULL, remaining TEXT NOT NULL,
        PRIMARY KEY(market,preference));
        CREATE TABLE IF NOT EXISTS lead_intake (
        opportunity TEXT PRIMARY KEY REFERENCES opportunity(id), creator TEXT NOT NULL,
        source TEXT NOT NULL, market TEXT NOT NULL, preference TEXT NOT NULL, scope TEXT NOT NULL,
        state TEXT NOT NULL, reason TEXT NOT NULL, assigned TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL, due TEXT NOT NULL, followed TEXT NOT NULL DEFAULT '',
        follow_actor TEXT NOT NULL DEFAULT '', introduction TEXT NOT NULL, fields TEXT NOT NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS lead_mail (
        id TEXT PRIMARY KEY, opportunity TEXT NOT NULL REFERENCES opportunity(id),
        kind TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL,
        subject TEXT NOT NULL, body TEXT NOT NULL, ready_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'Queued', detail TEXT NOT NULL DEFAULT '', sent_at TEXT NOT NULL DEFAULT '');''')
    mail_columns = {column['name'] for column in db.execute('PRAGMA table_info(lead_mail)')}
    if 'content_type' not in mail_columns:
        db.execute("ALTER TABLE lead_mail ADD COLUMN content_type TEXT NOT NULL DEFAULT 'Text'")
    if 'cc' not in mail_columns:
        db.execute("ALTER TABLE lead_mail ADD COLUMN cc TEXT NOT NULL DEFAULT ''")
    raw = os.environ.get('TXTUR_SALES_STAFF', '{}')
    for email, item in json.loads(raw).items():
        if not isinstance(item, dict):
            raise ValueError('Configure TXTUR_SALES_STAFF with staff profiles.')
        email = email.strip().casefold()
        row = staff_values(email, item)
        db.execute('INSERT OR IGNORE INTO lead_staff VALUES(?,?,?,?,?,?)', row)


def admins():
    return {x.strip().casefold() for x in os.environ.get('TXTUR_SALES_ADMIN_EMAILS', '').split(',') if x.strip()}


def is_admin(actor, app, db=None):
    if app!='Thread':return False
    if staff_registry.enabled():return db is not None and staff_registry.microsoft_admin(db,actor)
    return actor.get('email','').casefold() in admins()


def require_admin(actor, app, db=None):
    if not is_admin(actor, app, db):
        raise ValueError('Sales administration is restricted to authorized administrators.')


def staff_values(email, data):
    name = data.get('name', '').strip()
    market, role = data.get('market'), data.get('role')
    eligibility = data.get('eligibility', [])
    priority = data.get('priority', 100)
    if (not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email) or not name or len(name) > 120
            or market not in MARKETS or role not in {'Sales', 'Ambassador', 'Management'}
            or not isinstance(eligibility, list) or not set(eligibility) <= PREFERENCES - {''}
            or type(priority) is not int or not 0 <= priority <= 10000):
        raise ValueError('Enter a valid staff name, market, role, eligibility and priority.')
    return email, name, market, role, json.dumps(sorted(set(eligibility))), priority


def staff(db, include_inactive=False):
    if staff_registry.enabled():return staff_registry.profiles(db,include_inactive)
    return [{**dict(row), 'eligibility': json.loads(row['eligibility'])} for row in db.execute(
        'SELECT * FROM lead_staff ORDER BY market,priority,name,email')]


def staff_with_ranks(db,include_inactive=False):
    people=staff(db,include_inactive)
    if not staff_registry.enabled():return people
    month=work.localdate(work.clock()).replace(day=1)
    key=month.isoformat()[:7]
    prior=(month-timedelta(days=1)).strftime('%Y-%m')
    active=[p for p in people if p['role']=='Sales' and not p['disabled']]
    for market in MARKETS:
        members=[p for p in active if p['market']==market]
        if not members:continue
        stored=db.execute('SELECT scores FROM staff_monthly_rank WHERE month=? AND market=?',(key,market)).fetchone()
        if stored:scores=json.loads(stored['scores'])
        else:
            import sales_analytics
            period=sales_analytics.reporting_period({'period':'month','month':prior},work.clock())
            orders,_,_,error,_=sales_analytics.verified_orders(db,period)
            metrics,_,_=sales_analytics.stats(db,orders,staff(db,True),period) if not error else ([],{},[])
            scores={p['email']:p['score'] for p in metrics if p['market']==market and p['score'] is not None and p['role']=='Sales'}
            if not all(p['email'] in scores for p in members):scores={}
            if scores:db.execute('INSERT OR IGNORE INTO staff_monthly_rank VALUES(?,?,?)',(key,market,json.dumps(scores)))
        automatic=sorted(members,key=lambda p:(-scores.get(p['email'],0),p['name'].casefold(),p['email']))
        for index,p in enumerate(automatic,1):p['automaticRank']=index if scores and p['email'] in scores else None
        ordered=[None]*len(members)
        for member in automatic:
            if member['manualRank']:
                index=min(member['manualRank'],len(members))-1
                if ordered[index] is None:ordered[index]=member
        remaining=iter(p for p in automatic if p not in ordered)
        ordered=[p if p is not None else next(remaining) for p in ordered]
        for index,p in enumerate(ordered,1):
            p['rotationRank']=index if scores or any(m['manualRank'] for m in members) else None
            p['rotationOrder']=index;p['rankMonth']=key;p['rankTeamSize']=len(members)
    return people


def candidate_cycle(db, market, preference):
    roster=staff_with_ranks(db) if staff_registry.enabled() else staff(db)
    if staff_registry.enabled():roster.sort(key=lambda row:row.get('rotationOrder',9999))
    candidates = [row['email'] for row in roster if row['market'] == market and row['role'] == 'Sales'
                  and (not preference or preference in row['eligibility'])]
    previous = db.execute('SELECT remaining FROM lead_rotation WHERE market=? AND preference=?',
                          (market, preference)).fetchone()
    remaining = [email for email in json.loads(previous['remaining']) if email in candidates] if previous else []
    return remaining or candidates


def assign(db, identity, email, actor, *, advance=False):
    import project_registry as registry
    row = db.execute('SELECT * FROM lead_intake WHERE opportunity=?', (identity,)).fetchone()
    if not row or row['state'] == 'Assigned':
        raise ValueError('This lead is already assigned or unavailable.')
    profiles = {item['email']: item for item in staff(db)}
    selected = profiles.get(email)
    if not selected or selected['role'] not in {'Sales', 'Management'}:
        raise ValueError('Choose a sales associate or manager.')
    if advance:
        cycle = candidate_cycle(db, row['market'], row['preference'])
        if not cycle or email != cycle[0]:
            raise ValueError('The allocation has changed. Refresh the proposed assignee.')
        db.execute('''INSERT INTO lead_rotation VALUES(?,?,?) ON CONFLICT(market,preference)
                      DO UPDATE SET remaining=excluded.remaining''', (row['market'], row['preference'], json.dumps(cycle[1:])))
    work.set_primary(db, identity, selected)
    db.execute('INSERT OR IGNORE INTO project_associate VALUES(?,?,?)', (identity, email, selected['name']))
    db.execute('UPDATE sales_customer SET showroom=?,version=version+1 WHERE opportunity=?',
               (row['market'] or selected['market'], identity))
    db.execute("UPDATE lead_intake SET state='Assigned',assigned=? WHERE opportunity=?", (email, identity))
    registry.event(db, identity, actor, 'Thread', 'Lead assigned', detail=selected['name'], key='lead-assigned')


def route_ambassador_project(db,identity,profile,actor):
    """Direct Area/Spec drafting retains the ambassador as creator and routes ownership."""
    import project_registry as registry
    now=work.clock()
    market=profile['market']
    db.execute("""INSERT INTO lead_intake(opportunity,creator,source,market,preference,scope,state,reason,created,due,introduction,fields,subject,body)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (identity,profile['email'],('Ambassador project' if profile['role']=='Ambassador' else 'Staff project'),market,'','','Review','No qualified associate available',
         now.isoformat(),(work.localdate(now)+timedelta(days=workflow_settings.get(db)['New lead'])).isoformat(),'Not applicable','{}','',''))
    cycle=candidate_cycle(db,market,'')
    if cycle:assign(db,identity,cycle[0],actor,advance=True)


def field(data, key, limit=255):
    value = data.get(key, '')
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError('Invalid ' + key)
    return value.strip()


def submit(db, data, actor, app):
    import project_registry as registry
    identity = field(data, 'id', 100)
    if not re.fullmatch(r'SALE-[a-zA-Z0-9_-]{1,90}', identity):
        raise ValueError('Invalid introduction reference.')
    website = app == 'Website'
    if (website and data['action'] != 'consultationSubmit') or (not website and app != 'Spec'):
        raise ValueError('Submit from the consultation page or authenticated Spec register.')
    creator = registry.actor_key(actor)
    email = field(data, 'email').casefold()
    if not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+', email):
        raise ValueError('Enter a valid customer email.')
    existing = db.execute('SELECT * FROM lead_intake WHERE opportunity=?', (identity,)).fetchone()
    if existing:
        record = registry.project_row(db, identity)
        if existing['creator'] != creator or record['email'].casefold() != email:
            raise ValueError('The introduction belongs to a different person.')
        return registry.get(db, identity)
    preference, scope = field(data, 'preference', 20), field(data, 'scope', 20)
    if preference not in PREFERENCES or scope not in SCOPES or website and not preference:
        raise ValueError('Choose a valid appointment type and project scope.')
    preferred_date = field(data, 'preferredDate', 10)
    if preferred_date:
        try:
            if date.fromisoformat(preferred_date) < work.localdate(work.clock()): raise ValueError
        except ValueError: raise ValueError('Choose a future preferred date.') from None
    window = field(data, 'preferredWindow', 20)
    if window not in {'', 'Morning', 'Afternoon', 'Evening', 'Flexible'}: raise ValueError('Choose a valid preferred time.')
    fields = {key: field(data, key, limit) for key, limit in [('honorific', 20), ('firstName', 100), ('lastName', 100),
        ('category', 100), ('collection', 100), ('product', 160), ('link', 500), ('note', 1000), ('address', 500), ('zip', 10), ('campaign', 100)]}
    fields.update(preferredDate=preferred_date, preferredWindow=window)
    if fields['link']:
        url = urlsplit(fields['link'])
        if url.scheme != 'https' or url.netloc not in {'www.txtur.com', 'txtur.com'}: raise ValueError('Choose a TXTUR catalog link.')
    name = ' '.join(x for x in (fields['firstName'], fields['lastName']) if x) or field(data, 'name', 100) or email
    profiles = {item['email']: item for item in staff(db)}
    profile = profiles.get(creator)
    market = field(data, 'store', 20) if website else profile['market'] if profile else ''
    if market not in MARKETS: market = ''
    mode = '' if website else field(data, 'mode', 10)
    if not website and mode not in {'Save', 'Send'}: raise ValueError('Choose Save or Send.')
    held = os.environ.get('TXTUR_INTRO_MAIL_HOLD') == '1'
    if held and mode == 'Send': raise ValueError('Introduction emails are turned off. Choose Save.')
    subject, body = ('', '') if website else (field(data, 'subject', 150), field(data, 'body', 6000))
    if not website and (not subject or not body or '\n' in subject or '\r' in subject): raise ValueError('Review the introduction email.')
    title = (' · '.join(x for x in (name, fields['product'] or fields['collection'] or fields['category'] or preference or 'Introduction') if x))[:200]
    # The original registry creates the permanent Sales ID, retains the contributor ledger and deduplicates by ID.
    result = registry.dispatch(db, {'action':'create','id':identity,'kind':'lead','source':'homeowner' if website else 'introduction',
        'customer':name,'email':email,'title':title,'store':market}, actor, 'Thread' if website else 'Spec')
    created = work.clock(); due = work.localdate(created) + timedelta(days=workflow_settings.get(db)['New lead'])
    reason = 'Substantial project' if scope in {'several_rooms','entire_home'} else ''
    if not reason and (not market or not website and not profile): reason = 'Review showroom or staff profile'
    own = profile and profile['role'] == 'Sales' and not website
    cycle = candidate_cycle(db, market, preference)
    if not own and not cycle and not reason: reason = 'No eligible sales associate'
    intro = 'Not applicable' if website else 'Unsent' if mode == 'Save' else 'Queued'
    db.execute('''INSERT INTO lead_intake(opportunity,creator,source,market,preference,scope,state,reason,created,due,introduction,fields,subject,body)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)''', (identity,creator,'Website' if website else 'Introduction',market,preference,scope,'Review' if reason else 'Pending',reason,
        created.isoformat(),due.isoformat(),intro,json.dumps(fields),subject,body))
    if not reason: assign(db,identity,creator if own else cycle[0],actor,advance=not own)
    # While introduction emails are held nothing is queued, so turning them on later cannot send a backlog.
    if held and not website:
        registry.event(db,identity,actor,'Spec','Introduction saved unsent',key='intro-submitted')
    elif not website:
        kind, recipient, ready = ('customer', email, created + timedelta(minutes=30)) if mode == 'Send' else ('copy',creator,created)
        mail_subject = subject if kind == 'customer' else '[Introduction draft] ' + subject
        mail_body = body if kind == 'customer' else f"Unsent introduction · Sales ID {result['opportunity']['salesId']}\nTo: {email}\nSubject: {subject}\n\n{body}"
        db.execute('INSERT INTO lead_mail(id,opportunity,kind,sender,recipient,subject,body,ready_at) VALUES(?,?,?,?,?,?,?,?)',
                   (identity+':'+kind,identity,kind,creator,recipient,mail_subject,mail_body,ready.isoformat()))
        registry.event(db,identity,actor,'Spec','Introduction queued' if mode=='Send' else 'Introduction saved unsent',key='intro-submitted')
    return registry.get(db,identity)


def visible(db, identity, actor, app):
    row = db.execute('SELECT state,source,creator FROM lead_intake WHERE opportunity=?', (identity,)).fetchone()
    return not row or row['state'] == 'Assigned' or is_admin(actor, app, db) or (row['source'] in {'Ambassador project','Staff project'} and row['creator']==actor.get('email','').casefold())


def info(db, identity, include_draft=False):
    row = db.execute('SELECT * FROM lead_intake WHERE opportunity=?', (identity,)).fetchone()
    if not row: return None
    result = {key: row[key] for key in ('source','preference','scope','state','reason','assigned','created','due','followed','follow_actor','introduction')}
    result['overdue'] = not row['followed'] and work.clock() >= work.deadline(date.fromisoformat(row['due']))
    if include_draft:
        result.update({'fields':json.loads(row['fields']), 'subject':row['subject'], 'body':row['body']})
        result['mail'] = [dict(m) for m in db.execute('SELECT kind,status,detail,ready_at,sent_at FROM lead_mail WHERE opportunity=?', (identity,))]
    return result


def dispatch(db, data, actor, app):
    import project_registry as registry
    action = data['action']
    if action == 'quoteMailQueue':
        if app != 'Spec':
            raise ValueError('Send quotes from the authenticated Spec register.')
        identity = field(data,'id',100)
        if not visible(db,identity,actor,app):
            raise ValueError('This Sales opportunity is unavailable.')
        opportunity = registry.project_row(db,identity)
        number = field(data,'number',40)
        revision = data.get('revision')
        recipient = field(data,'recipient',254).casefold()
        sender = registry.actor_key(actor)
        cc = field(data,'cc',254).casefold()
        body, subject = data.get('body'), data.get('subject')
        if not opportunity.get('projectId') or opportunity.get('archivedStatus') or recipient != opportunity['email'].casefold():
            raise ValueError('The quote must belong to the active customer project.')
        if not re.fullmatch(r'QT-[a-f0-9-]{36}',number) or type(revision) is not int or revision < 1:
            raise ValueError('Save the quote revision before sending.')
        if not db.execute("SELECT 1 FROM artifact WHERE app='Spec' AND record=? AND opportunity=?",(number,identity)).fetchone():
            raise ValueError('The saved Spec quote is not linked to this project.')
        if not isinstance(body,str) or not 1 <= len(body) <= 220000 or not body.startswith('<html>') or subject != 'Your TXTUR furniture quote':
            raise ValueError('Invalid branded quote message.')
        job_id = f'{number}:quote:{revision}'
        db.execute("""INSERT OR IGNORE INTO lead_mail(id,opportunity,kind,sender,recipient,subject,body,ready_at,content_type,cc)
            VALUES(?,?,?,?,?,?,?,?,?,?)""",(job_id,identity,'quote',sender,recipient,subject,body,work.clock().isoformat(),'HTML',cc))
        registry.event(db,identity,actor,'Spec','Quote email queued',record=number,key=job_id)
        row = db.execute('SELECT status,recipient,detail FROM lead_mail WHERE id=?',(job_id,)).fetchone()
        return {'status':row['status'],'recipient':row['recipient'],'detail':row['detail']}
    if action == 'consultationStatus':
        ids=data.get('ids')
        if app!='Website' or not isinstance(ids,list) or len(ids)>100 or any(not isinstance(i,str) or not re.fullmatch(r'SALE-HOME-[a-f0-9]{32}',i) for i in ids):raise ValueError('Invalid consultation lookup.')
        return {'opportunities':[registry.project_row(db,i) for i in ids if db.execute("SELECT 1 FROM lead_intake WHERE opportunity=? AND source='Website'",(i,)).fetchone()]}
    if action in {'introductionSubmit','consultationSubmit'}: return submit(db,data,actor,app)
    if app != 'Thread': raise ValueError('Open Thread to manage leads.')
    if action == 'leadFollowup':
        identity = field(data,'id',100); row = db.execute('SELECT * FROM lead_intake WHERE opportunity=?',(identity,)).fetchone()
        if not row or row['state']!='Assigned': raise ValueError('Choose an assigned lead.')
        member = next((p for p in staff(db) if p['email']==registry.actor_key(actor)),None)
        if staff_registry.enabled():
            if not member and not is_admin(actor,app,db):raise ValueError('An active staff account is required.')
        elif not is_admin(actor,app,db) and (not member or member['market']!=row['market'] or member['role']!='Sales'):
            raise ValueError('Only the assigned sales team may record the follow-up.')
        note=field(data,'note',500)
        if not note: raise ValueError('Record how the customer was contacted.')
        if not row['followed']:
            db.execute('UPDATE lead_intake SET followed=?,follow_actor=? WHERE opportunity=?',(registry.now(),registry.actor_key(actor),identity))
            registry.event(db,identity,actor,'Thread','Introduction follow-up recorded',detail=note,key='lead-followup')
        return registry.get(db,identity)
    require_admin(actor,app,db)
    if action == 'leadStaffSave':
        if staff_registry.enabled():raise ValueError('Edit the central staff profile in Thread administration.')
        values=staff_values(field(data,'email').casefold(),data)
        old=db.execute('SELECT * FROM lead_staff WHERE email=?',(values[0],)).fetchone()
        db.execute('''INSERT INTO lead_staff VALUES(?,?,?,?,?,?) ON CONFLICT(email) DO UPDATE SET
            name=excluded.name,market=excluded.market,role=excluded.role,eligibility=excluded.eligibility,priority=excluded.priority''',values)
        updated=db.execute('SELECT * FROM lead_staff WHERE email=?',(values[0],)).fetchone()
        if not old or dict(old)!=dict(updated):
            db.execute('INSERT INTO lead_staff_history(email,actor,recorded,before,after) VALUES(?,?,?,?,?)',(values[0],registry.actor_key(actor),registry.now(),json.dumps(dict(old) if old else {}),json.dumps(dict(updated))))
    elif action == 'leadReview':
        identity=field(data,'id',100); row=db.execute('SELECT * FROM lead_intake WHERE opportunity=?',(identity,)).fetchone()
        if not row or row['state']!='Review':raise ValueError('This lead is no longer awaiting review.')
        market=field(data,'market',20) or row['market']
        if market not in MARKETS:raise ValueError('Choose the showroom.')
        db.execute('UPDATE lead_intake SET market=? WHERE opportunity=?',(market,identity))
        choice=field(data,'assignee'); cycle=candidate_cycle(db,market,row['preference'])
        if choice=='normal':
            own=next((p for p in staff(db) if p['email']==row['creator'] and p['role']=='Sales' and p['market']==market),None)
            if own:assign(db,identity,own['email'],actor)
            elif cycle:assign(db,identity,cycle[0],actor,advance=True)
            else:raise ValueError('No qualified sales associate.')
        else:
            if not field(data,'reason',500):raise ValueError('Record the reason for the discretionary assignment.')
            assign(db,identity,choice,actor);registry.event(db,identity,actor,'Thread','Administrative allocation decision',detail=field(data,'reason',500))
    elif action != 'leadQueue': raise ValueError('Unknown lead action.')
    entries=[]
    for row in db.execute("SELECT * FROM lead_intake WHERE state='Review' ORDER BY created"):
        cycle=candidate_cycle(db,row['market'],row['preference']); own=next((p for p in staff(db) if p['email']==row['creator'] and p['role']=='Sales' and p['market']==row['market']),None)
        entries.append({'opportunity':registry.project_row(db,row['opportunity']), 'intake':info(db,row['opportunity'],True),'market':row['market'],'proposed':own['email'] if own else cycle[0] if cycle else ''})
    return {'staff':staff(db),'review':entries}


def observe_outbound(db, messages, actor):
    """Clear a lead's follow-up only for a verified outbound message by the sales team."""
    import project_registry as registry
    email=registry.actor_key(actor)
    profile=next((p for p in staff(db) if p['email']==email),None)
    if not profile:return
    for message in messages:
        if not message.get('sent') or not message.get('at'):continue
        try:at=work.instant(message['at'])
        except (ValueError,TypeError):continue
        recipients={str(item.get('address','')).casefold() for item in message.get('to',[]) if isinstance(item,dict)}
        if not recipients:continue
        for recipient in recipients:
            rows=db.execute('''SELECT i.* FROM lead_intake i JOIN opportunity o ON o.id=i.opportunity
                WHERE lower(o.email)=? AND i.state='Assigned' AND i.created<=? AND i.followed='' ''',(recipient,at.isoformat())).fetchall()
            if len(rows)!=1:continue
            row=rows[0]; subject=message.get('title','').casefold().strip()
            if subject==row['subject'].casefold().strip() and email==row['creator']:
                if row['introduction']=='Unsent':
                    db.execute("UPDATE lead_intake SET introduction='Sent externally' WHERE opportunity=?",(row['opportunity'],))
                    registry.event(db,row['opportunity'],actor,'Thread','Introduction confirmed in sent mail',key='intro-external')
                # The introduction itself does not satisfy the separate sales follow-up.
                continue
            if profile['role'] in {'Sales','Management'} and (email==row['assigned'] or profile['market']==row['market']):
                db.execute('UPDATE lead_intake SET followed=?,follow_actor=? WHERE opportunity=?',(at.isoformat(),email,row['opportunity']))
                registry.event(db,row['opportunity'],actor,'Thread','Sales follow-up verified in Outlook',key='lead-followup')
