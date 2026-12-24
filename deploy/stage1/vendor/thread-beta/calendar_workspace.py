"""Thread calendar: effective pipeline dates, read-only delivery view and staff schedules."""
from datetime import date, datetime, time, timedelta, timezone
import json
import os
from pathlib import Path
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from uuid import uuid4
from zoneinfo import ZoneInfo

import drafting_work
import lead_work
import staff_registry

ACTIONS = {'calendarRead', 'calendarShiftSave', 'calendarShiftRemove', 'calendarTimeOffRequest', 'calendarTimeOffReview', 'calendarTimeOffWithdraw'}
ET = ZoneInfo('America/New_York')
DELIVERY_BASE = 'app0XMkG4uX35gfSt'
DELIVERY_TABLE = 'tbl0Jax06Mf1fsU5P'
DELIVERY_VIEW = 'viwzpUPJHcgsaHuPB'
DELIVERY_FIELDS = ('Delivery Date','Delivery Type','Delivery Status','Customer Name','Shopify # /Chervan P.O.#','Sale ID')


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS calendar_shift (
        id TEXT PRIMARY KEY, staff TEXT NOT NULL, day TEXT NOT NULL, start TEXT NOT NULL,
        end TEXT NOT NULL, location TEXT NOT NULL, updated_by TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1);
        CREATE INDEX IF NOT EXISTS calendar_shift_day ON calendar_shift(day,staff);
        CREATE TABLE IF NOT EXISTS calendar_time_off (
        id TEXT PRIMARY KEY, staff TEXT NOT NULL, start_day TEXT NOT NULL, end_day TEXT NOT NULL,
        reason TEXT NOT NULL, status TEXT NOT NULL, reviewed_by TEXT NOT NULL DEFAULT '',
        created TEXT NOT NULL);
        CREATE INDEX IF NOT EXISTS calendar_time_off_dates ON calendar_time_off(start_day,end_day);''')


def staff(db):
    if staff_registry.enabled():
        return [{'email':r['email'],'name':r['name'],'market':r['market']} for r in staff_registry.profiles(db) if not r['deleted']]
    return [dict(r) for r in db.execute('SELECT email,name,market FROM lead_staff ORDER BY market,name')]


def days_in_range(start, end, limit=62):
    first, last = date.fromisoformat(start), date.fromisoformat(end)
    if not 0 <= (last-first).days < limit:
        raise ValueError('Choose a valid calendar date range.')
    return first,last


def pipeline_events(db, actor, first, last, *, all_staff=False):
    import project_registry as registry
    email = actor['email'].casefold()
    events = []
    def append(day, item):
        if first.isoformat()<=day<=last.isoformat():
            events.append({'day':day,**item})
    for row in db.execute('SELECT opportunity FROM sales_customer WHERE opportunity NOT IN (SELECT opportunity FROM sales_archive)'):
        if not lead_work.visible(db,row['opportunity'],actor,'Thread'):
            continue
        record = registry.project_row(db,row['opportunity'])
        if record['archivedStatus']:
            continue
        lead=record.get('leadIntake') or {}
        owner=record.get('primaryOwner') or {}
        if not owner and lead.get('assigned'):
            assigned=lead['assigned'].casefold()
            owner={'email':assigned,'name':next((p['name'] for p in staff(db) if p['email']==assigned),assigned)}
        if not all_staff and owner.get('email','').casefold()!=email:
            continue
        title = record['title'] or 'Sales project'
        common={'project':record['id'],'salesId':record['salesId'],'owner':owner.get('name',''), 'ownerEmail':owner.get('email','')}
        draft=record.get('drafting') or {}
        for action in draft.get('actions',[]):
            if action['status']=='Open' and action['kind']!='Appointment' and action.get('urgency')!='Waiting':
                append(action['effectiveDue'],{'id':record['id']+':'+action['id'],'kind':'deadline','title':action['title']+' · '+title,**common})
        if lead.get('due') and not lead.get('followed'):
            append(lead['due'],{'id':record['id']+':lead','kind':'deadline','title':'Lead follow-up · '+title,**common})
        appointment=draft.get('appointment') or {}
        if appointment.get('status') in ('Proposed','Confirmed'):
            start=drafting_work.instant(appointment['start']).astimezone(ET)
            end=drafting_work.instant(appointment['end']).astimezone(ET)
            append(start.date().isoformat(),{'id':record['id']+':appointment','kind':'appointment',
                'title':appointment['title']+' · '+title,'time':start.strftime('%H:%M'), 'end':end.isoformat(),
                'status':appointment['status'],**common})
    return events


def delivery_events(records):
    """Group matching order lines into a single calendar stop, retaining distinct visits."""
    groups={}
    for record in records:
        fields=record.get('fields',{})
        raw=fields.get('Delivery Date')
        if not raw:
            continue
        try:
            stamp=datetime.fromisoformat(raw.replace('Z','+00:00'))
            local=stamp.astimezone(ET) if stamp.tzinfo else stamp
        except (TypeError,ValueError):
            continue
        kind=str(fields.get('Delivery Type') or 'Delivery type unspecified').strip()
        status=str(fields.get('Delivery Status') or 'Status unspecified').strip()
        order=fields.get('Shopify # /Chervan P.O.#') or fields.get('Sale ID') or record['id']
        customer=str(fields.get('Customer Name') or '').strip()
        key=(str(order),customer,local.isoformat(),kind,status)
        if key not in groups:
            groups[key]={'id':record['id'],'kind':'delivery','day':local.date().isoformat(),
                         'time':local.strftime('%H:%M') if 'T' in raw else '', 'title':kind+' – '+status,
                         'deliveryType':kind,'status':status,'customer':customer,'order':str(order), 'lines':0}
        groups[key]['lines']+=1
    return list(groups.values())


def read_deliveries(first,last):
    token_path=os.environ.get('TXTUR_CALENDAR_AIRTABLE_TOKEN_FILE')
    token=Path(token_path).read_text().strip() if token_path else os.environ.get('AIRTABLE_TOKEN','')
    if not token:
        return [],'Airtable delivery view is not configured.'
    start=datetime.combine(first,time.min,ET).astimezone(timezone.utc).isoformat()
    stop=datetime.combine(last+timedelta(days=1),time.min,ET).astimezone(timezone.utc).isoformat()
    formula=f'AND({{Delivery Date}},{{Delivery Date}}>=DATETIME_PARSE("{start}"),{{Delivery Date}}<DATETIME_PARSE("{stop}"))'
    base=f'https://api.airtable.com/v0/{DELIVERY_BASE}/{DELIVERY_TABLE}'
    params=[('view',DELIVERY_VIEW),('pageSize','100'),('filterByFormula',formula)]+[('fields[]',field) for field in DELIVERY_FIELDS]
    records,offset,seen=[],None,set()
    try:
        while True:
            query=params+([('offset',offset)] if offset else [])
            request=Request(base+'?'+urlencode(query),headers={'Authorization':'Bearer '+token},method='GET')
            with urlopen(request,timeout=15) as response:
                page=json.load(response)
            records.extend(page['records'])
            offset=page.get('offset')
            if not offset:
                break
            if offset in seen:
                raise RuntimeError('Repeated calendar cursor')
            seen.add(offset)
    except Exception:
        return [],'Airtable delivery view could not be read. Try refreshing.'
    return [r for r in delivery_events(records) if first.isoformat()<=r['day']<=last.isoformat()], ''


def schedule_events(db,first,last,actor,admin):
    people={r['email']:r for r in staff(db)}
    email=actor['email'].casefold()
    events=[]
    for row in db.execute('SELECT * FROM calendar_shift WHERE day BETWEEN ? AND ? ORDER BY day,start',(first.isoformat(),last.isoformat())):
        name=people.get(row['staff'],{}).get('name',row['staff'])
        events.append({'id':row['id'],'kind':'shift','day':row['day'],'title':name+' · '+row['location'],
                       'time':row['start'],'end':row['end'],'staff':row['staff'],'name':name,'location':row['location'],'version':row['version']})
    requests=[]
    for row in db.execute('SELECT * FROM calendar_time_off WHERE end_day>=? AND start_day<=? AND status<>\'Withdrawn\' ORDER BY start_day',(first.isoformat(),last.isoformat())):
        data=dict(row);name=people.get(row['staff'],{}).get('name',row['staff']);data['name']=name
        if admin or row['staff']==email:
            requests.append(data)
        if row['status']=='Approved' or row['status']=='Pending' and (admin or row['staff']==email):
            day=max(first,date.fromisoformat(row['start_day']));end=min(last,date.fromisoformat(row['end_day']))
            while day<=end:
                events.append({'id':row['id']+':'+day.isoformat(),'kind':'timeoff','day':day.isoformat(),
                    'title':name+' · '+('Time off' if row['status']=='Approved' else 'Time off requested'),
                    'status':row['status'],'staff':row['staff']})
                day+=timedelta(days=1)
    return events,requests


def dispatch(db,data,actor,app):
    if app!='Thread' or not actor.get('email'):
        raise ValueError('Open Calendar from your signed-in Thread account.')
    email=actor['email'].casefold();admin=lead_work.is_admin(actor,app,db)
    action=data['action']
    if action=='calendarRead':
        first,last=days_in_range(data['start'],data['end'])
        schedule,requests=schedule_events(db,first,last,actor,admin)
        deliveries,delivery_error=read_deliveries(first,last) if data.get('deliveries') is True else ([], '')
        return {'events':pipeline_events(db,actor,first,last,all_staff=admin and data.get('allStaff') is True)+schedule+deliveries,
                'staff':staff(db),'requests':requests,'admin':admin,'me':email,'deliveryError':delivery_error}
    if action in ('calendarShiftSave','calendarShiftRemove','calendarTimeOffReview'):
        lead_work.require_admin(actor,app,db)
    if action=='calendarShiftSave':
        person=str(data.get('staff','')).casefold();day=date.fromisoformat(data['day']).isoformat()
        start,end=(time.fromisoformat(data[key]).strftime('%H:%M') for key in ('start','end'))
        location=str(data.get('location','')).strip()
        if person not in {row['email'] for row in staff(db)} or start>=end or not location or len(location)>80:
            raise ValueError('Choose staff, a valid shift interval and work location.')
        identity=data.get('id')
        if identity:
            count=db.execute('UPDATE calendar_shift SET staff=?,day=?,start=?,end=?,location=?,updated_by=?,version=version+1 WHERE id=? AND version=?',
                (person,day,start,end,location,email,identity,data.get('version'))).rowcount
            if count!=1:raise ValueError('Shift was changed. Refresh before editing.')
        else:
            db.execute('INSERT INTO calendar_shift(id,staff,day,start,end,location,updated_by) VALUES(?,?,?,?,?,?,?)',(uuid4().hex,person,day,start,end,location,email))
    elif action=='calendarShiftRemove':
        if db.execute('DELETE FROM calendar_shift WHERE id=? AND version=?',(data.get('id'),data.get('version'))).rowcount!=1:
            raise ValueError('Shift was changed. Refresh before removing.')
    elif action=='calendarTimeOffRequest':
        first,last=days_in_range(data['start'],data['end'],limit=366)
        if email not in {row['email'] for row in staff(db)}:
            raise ValueError('Your staff profile must be registered to request time off.')
        reason=str(data.get('reason') or '').strip()[:500]
        if db.execute("SELECT 1 FROM calendar_time_off WHERE staff=? AND start_day<=? AND end_day>=? AND status IN ('Pending','Approved')",(email,last.isoformat(),first.isoformat())).fetchone():
            raise ValueError('An overlapping time-off request already exists.')
        db.execute('INSERT INTO calendar_time_off(id,staff,start_day,end_day,reason,status,created) VALUES(?,?,?,?,?,?,?)',
                   (uuid4().hex,email,first.isoformat(),last.isoformat(),reason,'Pending',datetime.now(timezone.utc).isoformat()))
    elif action=='calendarTimeOffReview':
        status=data.get('status')
        if status not in ('Approved','Declined') or db.execute("UPDATE calendar_time_off SET status=?,reviewed_by=? WHERE id=? AND status='Pending'",(status,email,data.get('id'))).rowcount!=1:
            raise ValueError('Request is no longer awaiting review.')
    elif action=='calendarTimeOffWithdraw':
        if db.execute("UPDATE calendar_time_off SET status='Withdrawn' WHERE id=? AND staff=? AND status='Pending'",(data.get('id'),email)).rowcount!=1:
            raise ValueError('Only your pending request can be withdrawn.')
    else:
        raise ValueError('Unknown calendar action.')
    return {'ok':True}
