"""Sales-ID commitments, verified evidence and calendar-day attention rules.

The stored deadlines are immutable. A postponement changes the effective due
 date while retaining the underlying action and its audit trail.
"""
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo
from uuid import uuid4
import json
import workflow_settings

ET = ZoneInfo('America/New_York')
WINDOW = {key: workflow_settings.DEFAULTS[key] for key in ('Respond','Follow up','Samples','Layout','Invoice')}
ICON_TYPES = ('Layout', 'Review', 'Invoice', 'Appointment')


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS drafting_work (
        opportunity TEXT PRIMARY KEY REFERENCES opportunity(id), version INTEGER NOT NULL, data TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS drafting_owner (
        opportunity TEXT PRIMARY KEY REFERENCES opportunity(id), email TEXT NOT NULL, name TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS drafting_mail_thread (
        conversation TEXT PRIMARY KEY, opportunity TEXT NOT NULL REFERENCES opportunity(id));
        CREATE TABLE IF NOT EXISTS drafting_mail_message (
        internet_id TEXT PRIMARY KEY, opportunity TEXT NOT NULL REFERENCES opportunity(id), conversation TEXT NOT NULL);''')


def clock():
    return datetime.now(timezone.utc)


def instant(value):
    value = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if value.tzinfo is None:
        raise ValueError('A time zone is required.')
    return value.astimezone(timezone.utc)


def localdate(value):
    return value.astimezone(ET).date()


def deadline(day):
    return datetime.combine(day, time(8), ET).astimezone(timezone.utc)


def primary(db, record):
    row = db.execute('SELECT email,name FROM drafting_owner WHERE opportunity=?', (record['id'],)).fetchone()
    if row:
        return dict(row)
    import staff_registry
    if staff_registry.enabled():
        associates=[person for person in record.get('associates',[]) if (staff_registry.lookup(db,person['email']) or {}).get('role') in {'Sales','Management'}]
    else:associates=record.get('associates', [])
    # Preserve the single known owner. Multiple legacy assignments need review.
    return associates[0] if len(associates) == 1 else None


def set_primary(db, identity, actor):
    db.execute('INSERT OR IGNORE INTO drafting_owner VALUES(?,?,?)',
               (identity, actor['email'].casefold(), actor.get('name') or actor['email']))


def empty():
    return {'actions': [], 'evidence': {}, 'events': {}, 'holds': [], 'flag': None,
            'memo': '', 'appointment': None, 'history': [], 'mail': {}}


def load(db, identity):
    row = db.execute('SELECT version,data FROM drafting_work WHERE opportunity=?', (identity,)).fetchone()
    return (row['version'], json.loads(row['data'])) if row else (0, empty())


def save(db, identity, version, state):
    assigned=db.execute('SELECT email,name FROM drafting_owner WHERE opportunity=?',(identity,)).fetchone()
    if not assigned:
        candidates=db.execute('SELECT email,name FROM project_associate WHERE opportunity=?',(identity,)).fetchall()
        assigned=candidates[0] if len(candidates)==1 else None
    for item in state['actions']:
        if 'ownerAtCreation' not in item:item['ownerAtCreation']=dict(assigned) if assigned else None
        if 'createdBy' not in item and state['history']:item['createdBy']=state['history'][-1]['by']
    db.execute('''INSERT INTO drafting_work VALUES(?,?,?) ON CONFLICT(opportunity)
        DO UPDATE SET version=excluded.version,data=excluded.data''', (identity,version+1,json.dumps(state)))


def audit(state, actor, label, now, detail='', **evidence):
    state['history'].append({'label':label,'by':actor.get('name') or actor['email'],
                             'email':actor['email'],'at':now.isoformat(),'detail':detail,**evidence})


def text(fields, key, limit=500, required=False):
    value=fields.get(key,'')
    if not isinstance(value,str) or len(value)>limit or required and not value.strip():
        raise ValueError('Enter '+key.replace('_',' ')+'.')
    return value.strip()


def action(state, kind, title, due, now, key, *, source='', conversation=''):
    item={'id':uuid4().hex,'kind':kind,'title':title,'due':due.isoformat(),'createdAt':now.isoformat(),
          'key':key,'source':source,'conversation':conversation,'status':'Open'}
    state['actions'].append(item)
    return item


def finish(state, item, actor, now, status, reason):
    if item['status']!='Open':
        return
    item.update(status=status,resolvedAt=now.isoformat(),resolvedBy=actor.get('name') or actor['email'],
                resolvedEmail=actor['email'],reason=reason)
    audit(state,actor,kind_label(item,status),now,reason)


def kind_label(item,status):
    return item['kind']+' · '+status.lower()


def pending(state, kind=None, key=None):
    return [a for a in state['actions'] if a['status']=='Open' and (kind is None or a['kind']==kind)
            and (key is None or a['key']==key)]


def current_hold(state, now):
    day=localdate(now)
    return next((h for h in reversed(state['holds']) if not h.get('ended') and now<deadline(date.fromisoformat(h['until']))),None)


def effective_due(item,state,now):
    due=date.fromisoformat(item['due'])
    if item['kind']!='Respond':
        created=localdate(instant(item['createdAt']))
        for hold in state['holds']:
            start=max(created, date.fromisoformat(hold['since']))
            end=date.fromisoformat(hold.get('ended') or hold['until'])
            if end>start:
                due+=end-start
    return due


def projection(db,record,now=None):
    now=now or clock();version,state=load(db,record['id']);hold=current_hold(state,now);day=localdate(now)
    actions=[]
    for item in state['actions']:
        row=dict(item);due=effective_due(item,state,now)
        row['effectiveDue']=due.isoformat()
        if item['status']!='Open':row['urgency']='Resolved'
        elif hold and item['kind']!='Respond':row['urgency']='Waiting'
        elif now>=deadline(due):row['urgency']='Overdue' if day>due else 'Due today'
        else:row['urgency']='Upcoming'
        actions.append(row)
    if hold:
        reviewed=date.fromisoformat(hold.get('lastReview') or hold['since']);review_due=reviewed+timedelta(days=workflow_settings.get(db)['Postponement'])
        if day>=review_due and now>=deadline(review_due):
            actions.append({'id':'hold-review','kind':'Postponement','title':'Review postponed project','status':'Open',
                            'due':review_due.isoformat(),'effectiveDue':review_due.isoformat(),'urgency':'Review'})
    elif state['holds']:
        last=state['holds'][-1]
        if not last.get('ended') and now>=deadline(date.fromisoformat(last['until'])):
            actions.append({'id':'hold-resume','kind':'Postponement','title':'Resume project','status':'Open',
                            'due':last['until'],'effectiveDue':last['until'],'urgency':'Due today' if day.isoformat()==last['until'] else 'Overdue'})
    appointment=state.get('appointment')
    if appointment and appointment['status']=='Confirmed':
        start,end=instant(appointment['start']),instant(appointment['end'])
        title=None
        if now>=end:title='Record appointment outcome'
        elif now>=start-timedelta(hours=workflow_settings.get(db)['Appointment late']):hours=workflow_settings.get(db)['Appointment late'];title='Appointment within one hour' if hours==1 else f'Appointment within {hours} hours'
        elif now>=start-timedelta(hours=workflow_settings.get(db)['Appointment early']):hours=workflow_settings.get(db)['Appointment early'];title=f'Appointment within {hours} hours'
        if title:
            due=localdate(end if now>=end else start)
            actions.append({'id':'appointment-reminder','kind':'Appointment','title':title,'status':'Open',
                'due':due.isoformat(),'effectiveDue':due.isoformat(),'urgency':'Overdue' if now>=end and day>due else 'Due today'})
    priority=['Overdue','Due today','Flagged','Review','Upcoming','Waiting','Resolved']
    if state['flag']:
        actions.append({'id':'attention-flag','kind':'Attention','title':state['flag']['reason'],'status':'Open','urgency':'Flagged'})
    opened=sorted([a for a in actions if a['status']=='Open'],key=lambda a:(priority.index(a['urgency']),a.get('effectiveDue','9999'),a.get('createdAt','')))
    icons=dict(state['evidence'])
    documents={}
    for row in db.execute('SELECT app,record,title FROM artifact WHERE opportunity=?',(record['id'],)):
        kind={'Area':'Layout','Spec Compare':'Review'}.get(row['app'])
        if kind and kind not in icons:
            revisions=db.execute('SELECT revision FROM project_artifact_revision WHERE app=? AND record=?',(row['app'],row['record'])).fetchall()
            latest=max((r['revision'] for r in revisions),key=lambda x:int(x) if x.isdigit() else 0,default='1')
            icons[kind]={'status':'Internal','record':row['record'],'title':row['title'],'revision':latest}
        if kind:
            revisions=[r['revision'] for r in db.execute('SELECT revision FROM project_artifact_revision WHERE app=? AND record=?',(row['app'],row['record']))] or ['1']
            documents.setdefault(kind,[]).append({'record':row['record'],'title':row['title'],'revisions':revisions})
    if appointment and appointment['status'] in {'Proposed','Confirmed'}:
        icons['Appointment']={'status':'Shared' if appointment['status']=='Confirmed' else 'Internal','start':appointment['start']}
    return {'version':version,'owner':primary(db,record),'actions':actions,'headline':opened[0] if opened else None,
            'manualMaxDays':workflow_settings.get(db)['Manual'],'openCount':len(opened),'urgency':opened[0]['urgency'] if opened else 'Waiting' if hold else 'No next step',
            'icons':icons,'documents':documents,'hold':hold,'flag':state['flag'],'memo':state['memo'],'appointment':appointment,'history':state['history']}


def signal(db,record,actor,kind,source,*,revision='',conversation='',occurred=None,now=None):
    """Idempotent event processing for trusted integrations and explicit confirmations."""
    now=now or clock();at=instant(occurred) if occurred else now
    version,state=load(db,record['id']);key=f'{kind}:{source}:{revision}'
    if key in state['events']:return False
    if record['archivedStatus']:return False
    state['events'][key]=at.isoformat();day=localdate(at)
    def new(kind,title,source_key,source_ref=''):
        if not pending(state,kind,source_key):
            action(state,kind,title,day+timedelta(days=workflow_settings.get(db)[kind]),at,source_key,source=source_ref,conversation=conversation)
    if kind=='layoutSaved':
        previous=state['evidence'].get('Layout',{})
        if previous.get('record')==source and previous.get('revision') and str(previous['revision'])==str(revision):return False
        evidence={**previous,'status':'Shared' if previous.get('sharedRevision') else 'Internal','record':source,'revision':revision}
        state['evidence']['Layout']=evidence
        new('Layout','Share the Area layout',f'layout:{source}',source)
    elif kind in {'layoutShared','reviewShared','invoiceSent'}:
        icon={'layoutShared':'Layout','reviewShared':'Review','invoiceSent':'Invoice'}[kind]
        previous=state['evidence'].get(icon,{})
        state['evidence'][icon]={**previous,'status':'Shared','record':previous.get('record') or source,'sharedRecord':source,'sharedRevision':revision,
                                 'revision':previous.get('revision') or revision,'sharedAt':at.isoformat()}
        if kind=='layoutShared' and previous.get('record',source)==source and str(previous.get('revision',revision))==str(revision):
            for item in pending(state,'Layout',f'layout:{source}'):finish(state,item,actor,at,'Completed','Layout shared with client')
        if kind=='invoiceSent':
            new('Invoice','Follow up on payable invoice',f'invoice:{source}',source)
            db.execute("UPDATE sales_customer SET stage='Quoted',version=version+1 WHERE opportunity=? AND stage<>'Quoted'",(record['id'],))
        else:new('Follow up','Awaiting customer input',f'follow:{source}:{revision}',source)
    elif kind=='quoteShared':
        for item in pending(state,'Follow up'):
            if item['key'].startswith(f'quote:{source}:'):
                finish(state,item,actor,at,'Completed','Revised quote sent')
        new('Follow up','Follow up on customer quote',f'quote:{source}:{revision}',source)
    elif kind=='reviewSaved':
        old=state['evidence'].get('Review',{})
        state['evidence']['Review']={**old,'status':'Shared' if old.get('sharedRevision') else 'Internal','record':source,'revision':revision}
    elif kind=='invoiceDrafted':state['evidence']['Invoice']={'status':'Internal','record':source,'revision':revision}
    elif kind=='samplesRequested':new('Samples','Follow up on mailed samples',f'samples:{source}',source)
    elif kind=='awaitInput':new('Follow up','Awaiting customer input',f'input:{source}',source)
    elif kind in {'emailReceived','emailSent'}:
        if not conversation:raise ValueError('A verified email conversation is required.')
        mail=state['mail'].setdefault(conversation,{})
        direction='received' if kind=='emailReceived' else 'sent';other='sent' if direction=='received' else 'received'
        if not mail.get(direction) or at>instant(mail[direction]):mail[direction]=at.isoformat()
        for item in pending(state):
            if item['conversation']==conversation and instant(item['createdAt'])<=at and item['kind']==('Follow up' if direction=='received' else 'Respond'):
                finish(state,item,actor,at,'Completed','Verified customer reply' if direction=='received' else 'Verified staff reply')
        if direction=='received':
            for item in pending(state,'Follow up'):
                if not item['conversation'] and instant(item['createdAt'])<=at:finish(state,item,actor,at,'Completed','Customer responded on the linked sales record')
            for item in pending(state,'Samples'):
                if item['conversation']==conversation and instant(item['createdAt'])<=at:finish(state,item,actor,at,'Completed','Customer responded about samples')
        # A conversation moves the next invoice reminder. Only payment or closing the project resolves it.
        for item in pending(state,'Invoice'):
            later=day+timedelta(days=workflow_settings.get(db)['Invoice'])
            if instant(item['createdAt'])<=at and later>date.fromisoformat(item['due']):item['due']=later.isoformat()
        if not mail.get(other) or instant(mail[other])<at:
            if direction=='received':new('Respond','Respond to customer email','respond:'+conversation,source)
            else:
                for item in pending(state,'Follow up','follow:'+conversation):
                    if instant(item['createdAt'])<at:finish(state,item,actor,at,'Completed','Follow-up sent')
                new('Follow up','Awaiting customer input','follow:'+conversation,source)
    elif kind=='paymentReceived':
        for item in pending(state,'Invoice'):finish(state,item,actor,at,'Completed','Payment verified')
    else:raise ValueError('Unknown drafting event.')
    audit(state,actor,kind,at,source+(f' · revision {revision}' if revision else ''),record=source,revision=revision)
    save(db,record['id'],version,state);return True


def mutate(db,record,actor,fields,now=None,*,paid=False):
    now=now or clock();identity=record['id'];version,state=load(db,identity)
    if fields.get('version')!=version:raise ValueError('Project commitments changed. Reopen it before editing.')
    operation=text(fields,'operation',80,True);day=localdate(now)
    if record['archivedStatus']:raise ValueError('Reopen this archived sale before editing commitments.')
    if operation=='add':
        due=date.fromisoformat(text(fields,'due',10,True))
        limit=workflow_settings.get(db)['Manual']
        if not day<=due<=day+timedelta(days=limit):raise ValueError(f'Choose a date within the next {limit} calendar days.')
        title=text(fields,'title',160,True);action(state,'Manual',title,due,now,'manual:'+uuid4().hex)
        audit(state,actor,'Action added',now,title)
    elif operation in {'complete','dismiss'}:
        item=next((a for a in pending(state) if a['id']==fields.get('actionId')),None)
        if not item:raise ValueError('This commitment has already been resolved.')
        if item['kind']=='Invoice' and not paid:raise ValueError('An invoice stays open until Shopify confirms payment or the project is archived.')
        reason=text(fields,'reason',500,operation=='dismiss' or item['kind'] in WINDOW)
        if operation=='complete' and item['kind'] in {'Layout','Respond'}:raise ValueError('Use verified sharing or reply evidence, or dismiss with a reason.')
        finish(state,item,actor,now,'Completed' if operation=='complete' else 'Dismissed',reason)
    elif operation=='flag':
        reason=text(fields,'reason',300,True);state['flag']={'reason':reason,'at':now.isoformat()};audit(state,actor,'Flag added',now,reason)
    elif operation=='clearFlag':
        state['flag']=None;audit(state,actor,'Flag cleared',now)
    elif operation=='memo':
        state['memo']=text(fields,'memo',1000);audit(state,actor,'Project memo updated',now,state['memo'])
    elif operation=='postpone':
        until=date.fromisoformat(text(fields,'until',10,True))
        if until<=day:raise ValueError('Choose a future reactivation date.')
        reason=text(fields,'reason',500,True)
        if current_hold(state,now):raise ValueError('Resume the current hold before starting another.')
        state['holds'].append({'since':day.isoformat(),'until':until.isoformat(),'reason':reason});audit(state,actor,'Project postponed',now,reason+' · resume '+until.isoformat())
    elif operation in {'resume','holdReview'}:
        hold=state['holds'][-1] if state['holds'] else None
        if not hold or hold.get('ended'):raise ValueError('There is no open postponement.')
        reason=text(fields,'reason',500,True)
        if operation=='resume':hold['ended']=min(day,date.fromisoformat(hold['until'])).isoformat()
        else:hold['lastReview']=day.isoformat()
        audit(state,actor,'Project resumed' if operation=='resume' else 'Postponement reviewed',now,reason)
    elif operation=='appointment':
        status=text(fields,'status',20,True)
        if status not in {'Proposed','Confirmed','Cancelled','Completed','Missed'}:raise ValueError('Choose an appointment status.')
        old=state['appointment'] or {}
        if status in {'Cancelled','Completed','Missed'}:
            if not old:raise ValueError('No appointment to update.')
            if old.get('status') not in {'Proposed','Confirmed'}:raise ValueError('This appointment already has an outcome.')
            if status=='Completed' and now<instant(old['end']):raise ValueError('Record the consultation after it has ended.')
            old.update(status=status,outcome=text(fields,'reason',500,True));state['appointment']=old
        else:
            start=instant(text(fields,'start',40,True));end=instant(text(fields,'end',40,True))
            if end<=start:raise ValueError('Appointment end must follow its start.')
            category=text(fields,'category',40) or old.get('category','Other')
            if category not in {'Showroom consultation','Remote consultation','In-home consultation','Other'}:raise ValueError('Choose an appointment type.')
            state['appointment']={'status':status,'start':start.isoformat(),'end':end.isoformat(),'title':text(fields,'title',120,True),'category':category}
        appointment=state['appointment']
        audit(state,actor,'Appointment '+status.lower(),now,appointment.get('outcome') or appointment.get('title',''),
              appointment={'start':appointment['start'],'end':appointment['end'],'category':appointment.get('category','Other')})
    else:raise ValueError('Unknown drafting action.')
    save(db,identity,version,state)
    return projection(db,record,now)


def observe_mail(db, messages, account, record_lookup, *, now=None):
    """Observe verified messages, keeping ambiguous Sales IDs for staff review."""
    now=now or clock();result={}
    for message in sorted(messages,key=lambda m:m.get('at') or ''):
        source=message.get('internetMessageId');conversation=message.get('conversation');sender=(message.get('senderAddress') or '').casefold()
        if not source or not conversation or not sender or not message.get('at') or message.get('isDraft') or message.get('operationalAlert'):continue
        sent=message.get('sent') and sender==account['email'].casefold()
        if message.get('sent') and not sent:continue
        recipients={str(p.get('address','')).casefold() for p in message.get('to',[])+message.get('cc',[])}
        emails=recipients if sent else {sender}
        existing=db.execute('SELECT opportunity,conversation FROM drafting_mail_message WHERE internet_id=?',(source,)).fetchone()
        if not existing and message.get('inReplyTo'):
            existing=db.execute('SELECT opportunity,conversation FROM drafting_mail_message WHERE internet_id=?',(message['inReplyTo'],)).fetchone()
        if not existing:
            binding=db.execute('SELECT opportunity FROM drafting_mail_thread WHERE conversation=?',(conversation,)).fetchone()
            if binding:existing={'opportunity':binding['opportunity'],'conversation':conversation}
        candidates=set()
        for email in emails:
            if not email:continue
            candidates.update(r['opportunity'] for r in db.execute('''SELECT s.opportunity FROM sales_customer s
                JOIN shared_customer c ON c.id=s.customer_id LEFT JOIN sales_archive a ON a.opportunity=s.opportunity
                WHERE c.email=? AND s.stage IN ('Drafting','Quoted') AND a.opportunity IS NULL''',(email,)))
        if existing:
            identity=existing['opportunity'];canonical=existing['conversation']
            if identity not in candidates:continue
        elif len(candidates)==1:
            identity=next(iter(candidates));canonical=conversation
        else:
            if len(candidates)>1:result[message.get('id',source)]={'ambiguous':True}
            continue
        record=record_lookup(db,identity)
        db.execute('INSERT OR IGNORE INTO drafting_mail_thread VALUES(?,?)',(conversation,identity))
        db.execute('INSERT OR IGNORE INTO drafting_mail_message VALUES(?,?,?)',(source,identity,canonical))
        actor=account if sent else {'name':message.get('sender') or sender,'email':sender}
        signal(db,record,actor,'emailSent' if sent else 'emailReceived',source,conversation=canonical,occurred=message['at'],now=now)
        fresh=projection(db,record,now)
        result[message.get('id',source)]={'salesId':record['salesId'],'title':record['title'],
            'owner':(fresh.get('owner') or {}).get('name',''), 'respond':any(a['kind']=='Respond' and a['status']=='Open' and a.get('conversation')==canonical for a in fresh['actions'])}
    for message in messages:
        key=message.get('id',message.get('internetMessageId'));mark=result.get(key)
        if mark and not mark.get('ambiguous'):
            binding=db.execute('SELECT opportunity,conversation FROM drafting_mail_message WHERE internet_id=?',(message.get('internetMessageId'),)).fetchone()
            if binding:
                fresh=projection(db,record_lookup(db,binding['opportunity']),now)
                mark['respond']=any(a['kind']=='Respond' and a['status']=='Open' and a.get('conversation')==binding['conversation'] for a in fresh['actions'])
    return result
