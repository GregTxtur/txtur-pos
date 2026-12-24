"""Read verified Shopify snapshots and shared Sales activity for private staff analytics."""
import json
import os
from math import ceil
from datetime import date, datetime, time, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from statistics import median

import drafting_work as work
import lead_work
import staff_registry

ACTIONS = {'salesPerformance', 'salesCreditSave'}


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS sales_credit (
        order_id TEXT PRIMARY KEY, opportunity TEXT NOT NULL REFERENCES opportunity(id), owner TEXT NOT NULL,
        allocations TEXT NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0);
        CREATE TABLE IF NOT EXISTS sales_credit_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, actor TEXT NOT NULL, recorded TEXT NOT NULL,
        before TEXT NOT NULL, after TEXT NOT NULL, reason TEXT NOT NULL);''')


def snapshot():
    path = Path(os.environ.get('TXTUR_SALES_SHOPIFY_SNAPSHOT', Path(__file__).parent / 'after-hours/shopify-snapshot.private.js'))
    if not path.is_file(): return {}, 'Shopify snapshot is unavailable.'
    try:
        text=path.read_text(); prefix='window.threadShopifySnapshot = '
        data=json.loads(text[len(prefix):].strip().removesuffix(';')) if text.startswith(prefix) else json.loads(text)
        if not isinstance(data.get('orders'),list) or 'orders' in data.get('unavailable',[]): raise ValueError
        return data, ''
    except (ValueError, OSError, TypeError): return {}, 'Shopify snapshot could not be read.'


def order_key(value):
    return str(value or '').rsplit('/',1)[-1]


CONSULTATION_TYPES = {'Showroom consultation', 'Remote consultation', 'In-home consultation'}
RULE = 'One point per completed design consultation and one point per substantive Area plan shared with the client. A single assisting associate with at least 50% of all qualifying points receives 50% of the revenue; otherwise the owner receives 100%.'


def contribution_ledger(db, identity, through, eligible=None):
    """Retain all actor evidence; award only distinct, completed design milestones."""
    _, state = work.load(db, identity)
    events = []
    first_layout = {}
    awarded_layouts = set()
    consultations = set()

    def permitted(email):
        return bool(email) and (eligible is None or email in eligible)

    def append(event, points=0, why='Recorded activity'):
        actor = str(event.get('email') or '').casefold()
        events.append({'at': event['at'], 'email': actor, 'name': event.get('by') or actor,
                       'action': event['label'], 'detail': event.get('detail', ''),
                       'points': points, 'pointReason': why})

    history = sorted((item for item in state['history'] if work.instant(item['at']) <= through),
                     key=lambda item: work.instant(item['at']))
    for event in history:
        label = event['label']
        actor = str(event.get('email') or '').casefold()
        if label in {'layoutSaved', 'layoutShared'}:
            record = event.get('record') or event.get('detail', '').rsplit(' · revision ', 1)[0]
            if label == 'layoutSaved':
                if record:
                    first_layout.setdefault(record, event)
                append(event, why='Saved Area work; awaiting client sharing')
            elif record in first_layout and record not in awarded_layouts:
                author = first_layout[record]
                email = str(author.get('email') or '').casefold()
                awarded_layouts.add(record)
                append(event, why='Client sharing verified')
                if permitted(email):
                    points_event = {**author, 'at': event['at'], 'label': 'Completed Area layout',
                                    'detail': record}
                    append(points_event, 1, 'Substantive saved plan shared with client; credited to original plan author')
            else:
                append(event, why='Previously counted layout or missing substantive saved-plan evidence')
        elif label == 'Appointment completed':
            appointment = event.get('appointment') or {}
            identity_key = (appointment.get('start'), appointment.get('end'))
            qualifies = appointment.get('category') in CONSULTATION_TYPES and all(identity_key)
            if qualifies and identity_key not in consultations and permitted(actor):
                consultations.add(identity_key)
                append(event, 1, 'Completed distinct design consultation')
            else:
                append(event, why='Other, repeated or unverified consultation')
        else:
            append(event)
    for row in db.execute("SELECT actor_email,actor_name,action,detail,occurred FROM project_activity WHERE opportunity=?",(identity,)):
        if work.instant(row['occurred']) > through:
            continue
        # Plan saves have a corresponding Drafting event when substantive; keep both in the original ledgers,
        # but omit the duplicate from the contribution report.
        if row['action'] in {'Plan created','Plan revised'} and any(
            event['label']=='layoutSaved' and event['email'].casefold()==row['actor_email'].casefold()
            and abs((work.instant(event['at'])-work.instant(row['occurred'])).total_seconds())<5 for event in history):
            continue
        append({'email':row['actor_email'],'by':row['actor_name'],'at':row['occurred'],
                'label':row['action'],'detail':row['detail']})
    events.sort(key=lambda event:work.instant(event['at']))
    points = {}
    for event in events:
        if event['points']:
            points[event['email']] = points.get(event['email'],0)+event['points']
    return events, points


def automatic_credit(owner, points):
    total = sum(points.values())
    candidates = [email for email, value in points.items() if email != owner and value*2>=total and total]
    if len(candidates)==1:
        helper=candidates[0]
        return {owner:50,helper:50}, ('Assistant handled at least 75% of qualifying work' if points[helper]*4>=total*3 else '')
    if len(candidates)>1:
        return {owner:100}, 'Multiple assisting associates tied at the threshold'
    return {owner:100}, ''


def verified_orders(db, period):
    data, error = snapshot(); paid=[]; unlinked=0; seen=set()
    start=date.fromisoformat(period['start']);as_of=work.instant(period['asOf'])
    def unlinked_in_period(at):return int(start<=work.localdate(at) and at<=as_of)
    eligible={p['email'] for p in lead_work.staff(db,include_inactive=True) if p['role'] in {'Sales','Management'}}
    links={order_key(row['record']):row['opportunity'] for row in db.execute("SELECT record,opportunity FROM artifact WHERE app='Shopify'")}
    for order in data.get('orders',[]):
        if order.get('displayFinancialStatus')!='PAID' or order.get('cancelledAt'): continue
        key=order_key(order.get('id'))
        if not key or key in seen: continue
        seen.add(key)
        amount=(order.get('totalPriceSet') or {}).get('shopMoney') or {}
        if amount.get('currencyCode')!='USD':continue
        try:
            cents=int((Decimal(str(amount['amount']))*100).quantize(Decimal('1')))
            at=work.instant(order.get('processedAt') or order['createdAt'])
            if cents<=0:continue
        except (ValueError,KeyError,InvalidOperation,TypeError):continue
        identity=links.get(key)
        if not identity:unlinked+=unlinked_in_period(at);continue
        owner=db.execute('SELECT email FROM drafting_owner WHERE opportunity=?',(identity,)).fetchone()
        credit=db.execute('SELECT * FROM sales_credit WHERE order_id=?',(key,)).fetchone()
        if not owner and not credit:unlinked+=unlinked_in_period(at);continue
        original_owner=credit['owner'] if credit else owner['email']
        ledger,points=contribution_ledger(db,identity,at,eligible|{original_owner})
        calculated,review=automatic_credit(original_owner,points)
        if not credit:
            db.execute('INSERT INTO sales_credit VALUES(?,?,?,?,0)',(key,identity,original_owner,json.dumps(calculated)))
            credit=db.execute('SELECT * FROM sales_credit WHERE order_id=?',(key,)).fetchone()
        elif not credit['confirmed'] and json.loads(credit['allocations'])!=calculated:
            db.execute('UPDATE sales_credit SET allocations=? WHERE order_id=?',(json.dumps(calculated),key))
            db.execute('INSERT INTO sales_credit_history(order_id,actor,recorded,before,after,reason) VALUES(?,?,?,?,?,?)',
                       (key,'system',work.clock().isoformat(),credit['allocations'],json.dumps(calculated),'Automatic contribution calculation'))
            credit=db.execute('SELECT * FROM sales_credit WHERE order_id=?',(key,)).fetchone()
        market=db.execute('SELECT showroom FROM sales_customer WHERE opportunity=?',(identity,)).fetchone()['showroom']
        participants={entry['email'] for entry in ledger};participants.add(original_owner)
        number=db.execute('SELECT number FROM sales_reference WHERE opportunity=?',(identity,)).fetchone()
        if credit['confirmed']:
            review='Historical manually confirmed attribution retained'
        paid.append({'id':key,'order':order.get('name') or key,'opportunity':identity,
                     'salesId':f"{number['number']:06d}" if number else '', 'owner':original_owner,'market':market,
                     'cents':cents,'at':at.isoformat(),'allocations':json.loads(credit['allocations']),
                     'confirmed':bool(credit['confirmed']),'participants':sorted(participants),
                     'points':points,'totalPoints':sum(points.values()),'review':review,'activity':ledger})
    for sale in paid:sale['allocationCents']=credit_amounts(sale)
    return paid, unlinked, data.get('syncedAt'), error, bool(data.get('allOrdersAccess'))


def credit_amounts(sale):
    shares={email:sale['cents']*pct//100 for email,pct in sale['allocations'].items()}
    remainder=sale['cents']-sum(shares.values())
    if remainder:
        recipient=sale['owner'] if sale['owner'] in shares else sorted(shares)[0]
        shares[recipient]+=remainder
    return shares


def reporting_period(data, now):
    today=work.localdate(now)
    mode=data.get('period') or 'month'
    try:
        if mode=='month':
            month=data.get('month') or today.strftime('%Y-%m')
            start=date.fromisoformat(str(month)+'-01')
            end=(start.replace(day=28)+timedelta(days=4)).replace(day=1)
            label=start.strftime('%B %Y')
        elif mode=='week':
            anchor=date.fromisoformat(data.get('week') or today.isoformat())
            start=anchor-timedelta(days=anchor.weekday());end=start+timedelta(days=7)
            label='Week of '+start.strftime('%B %d, %Y')
        elif mode=='ytd':
            start=today.replace(month=1,day=1);end=today+timedelta(days=1)
            label=f'{today.year} year to date'
        elif mode=='all':
            start=date(2000,1,1);end=today+timedelta(days=1);label='All recorded history'
        elif mode=='year':
            year=int(data.get('year') or today.year)
            start=date(year,1,1);end=date(year+1,1,1)
            label=f'{year} full year'
        else:raise ValueError
        if start.year<2000 or start>today:raise ValueError
    except (ValueError,TypeError,OverflowError):
        raise ValueError('Choose a valid current or historical week, month or year.')
    boundary=datetime.combine(end,time.min,tzinfo=work.ET)
    as_of=min(now,boundary-timedelta(microseconds=1))
    return {'mode':mode,'start':start.isoformat(),'end':min(end-timedelta(days=1),today).isoformat(),
            'asOf':as_of.isoformat(),'label':label,'today':today.isoformat()}


def state_at(state, at):
    """Reconstruct the postponements applicable at the historical reporting boundary."""
    day=work.localdate(at);holds=[]
    for original in state['holds']:
        if date.fromisoformat(original['since'])>day:continue
        hold=dict(original)
        if hold.get('ended') and date.fromisoformat(hold['ended'])>day:hold.pop('ended')
        holds.append(hold)
    return {**state,'holds':holds}


def stats(db, paid, people, period):
    now=work.instant(period['asOf'])
    cutoff=now-timedelta(days=90); start=date.fromisoformat(period['start'])
    def in_period(at):return at<=now and work.localdate(at)>=start
    result={p['email']:{**p,'monthlyCents':0,'rollingCents':0,'share':None,'leads':0,'leadWins':0,'drafts':0,'draftWins':0,
        'monthlyActivity':0,'monthlyPoints':0,'assistPoints':0,'assistedOrders':0,'onTime':0,'late':0,'currentlyOverdue':0,'activePipeline':0,'overdueDays':0,'missedAppointments':0,'durations':[], 'stageDurations':{'Lead to Drafting':[],'Drafting to Invoiced':[],'Invoiced to Paid':[]}} for p in people if p['role'] in {'Sales','Management'}}
    first_paid={};totals={};market_details={}
    def market_entry(market,email):
        market=market or 'Unassigned showroom'
        person=result[email]
        return market_details.setdefault((market,email),{
            'market':market,'email':email,'name':person['name'],'activity':0,'points':0,
            'assistPoints':0,'assistedOrders':0,'cents':0})
    for sale in paid:
        at=work.instant(sale['at'])
        if at>now:continue
        first_paid[sale['opportunity']]=min(first_paid.get(sale['opportunity'],at),at)
        if in_period(at):totals[sale['market']]=totals.get(sale['market'],0)+sale['cents']
        if in_period(at):
            for email,points in sale['points'].items():
                if email in result and email!=sale['owner'] and points:
                    result[email]['assistedOrders']+=1
                    market_entry(sale['market'],email)['assistedOrders']+=1
        for email,cents in credit_amounts(sale).items():
            if email not in result:continue
            if in_period(at):
                result[email]['monthlyCents']+=cents
                market_entry(sale['market'],email)['cents']+=cents
            if at>=cutoff:result[email]['rollingCents']+=cents
    for row in db.execute('''SELECT s.opportunity,s.created,s.showroom,s.stage,a.archived_at,p.created AS promoted,d.email FROM sales_customer s
        JOIN drafting_owner d ON d.opportunity=s.opportunity LEFT JOIN shared_project p ON p.opportunity=s.opportunity LEFT JOIN sales_archive a ON a.opportunity=s.opportunity'''):
        person=result.get(row['email']);identity=row['opportunity']
        ledger,_=contribution_ledger(db,identity,now,set(result))
        for entry in ledger:
            contributor=result.get(entry['email'])
            if not contributor or not in_period(work.instant(entry['at'])):continue
            market_activity=market_entry(row['showroom'],entry['email'])
            if entry['action']!='Completed Area layout':
                contributor['monthlyActivity']+=1;market_activity['activity']+=1
            contributor['monthlyPoints']+=entry['points'];market_activity['points']+=entry['points']
            if entry['email']!=row['email']:
                contributor['assistPoints']+=entry['points'];market_activity['assistPoints']+=entry['points']
        if not person:continue
        created=work.instant(row['created']);converted=first_paid.get(identity);promoted=work.instant(row['promoted']) if row['promoted'] else None
        if created<=now and not converted and (not row['archived_at'] or work.instant(row['archived_at'])>now) and (row['stage']!='Closed' or row['archived_at']):person['activePipeline']+=1
        if in_period(created):person['leads']+=1;person['leadWins']+=int(converted is not None)
        if promoted and in_period(promoted):person['drafts']+=1;person['draftWins']+=int(converted is not None)
        _,state=work.load(db,identity)
        invoice_dates=[work.instant(value) for key,value in state['events'].items() if key.startswith('invoiceSent:')]
        invoice_dates.extend(work.instant(a['occurred']) for a in db.execute("SELECT occurred FROM project_activity WHERE opportunity=? AND action='Payment link sent' ORDER BY occurred",(identity,)))
        invoice=min(invoice_dates,default=None)
        if converted and in_period(converted):
            person['durations'].append(max(0,(converted-created).total_seconds()/86400))
            for label,a,b in [('Lead to Drafting',created,promoted),('Drafting to Invoiced',promoted,invoice),('Invoiced to Paid',invoice,converted)]:
                if a and b and b>=a:person['stageDurations'][label].append((b-a).total_seconds()/86400)
        for item in state['actions']:
            responsible=item.get('ownerAtCreation') or {}; target=result.get(responsible.get('email'),person)
            created_at=work.instant(item['createdAt'])
            if created_at>now:continue
            resolved=work.instant(item['resolvedAt']) if item.get('resolvedAt') else None
            is_open=not resolved or resolved>now
            end=now if is_open else resolved
            if not in_period(end):continue
            relevant=state_at(state,end);due=work.effective_due(item,relevant,end)
            late=max(0,(work.localdate(end)-due).days)
            if is_open:
                if not work.current_hold(relevant,end) or item['kind']=='Respond':
                    if late:target['currentlyOverdue']+=1;target['late']+=1;target['overdueDays']+=late
            else:
                target['late' if late else 'onTime']+=1;target['overdueDays']+=late
        for event in state['history']:
            if event.get('label')=='Appointment missed' and in_period(work.instant(event['at'])):person['missedAppointments']+=1
        intro=lead_work.info(db,identity)
        if intro and work.instant(intro['created'])<=now:
            due=work.date.fromisoformat(intro['due'])
            followed=work.instant(intro['followed']) if intro['followed'] else None
            resolved=followed is not None and followed<=now
            end=followed if resolved else now
            if in_period(end):
                late=max(0,ceil((end-work.deadline(due)).total_seconds()/86400))
                if resolved:person['late' if late else 'onTime']+=1
                elif late:person['currentlyOverdue']+=1;person['late']+=1
                person['overdueDays']+=late
    for person in result.values():
        market=person['market'];total=totals.get(market,0)
        person['share']=round(market_details.get((market,person['email']),{}).get('cents',0)/total*100,1) if total else None
        person['leadConversion']=round(person['leadWins']/person['leads']*100,1) if person['leads'] else None
        person['draftConversion']=round(person['draftWins']/person['drafts']*100,1) if person['drafts'] else None
        count=person['onTime']+person['late'];person['hygiene']=round(person['onTime']/count*100,1) if count else None
        values=person.pop('durations');person['saleDays']=round(median(values),1) if values else None
        person['stageDurations']={key:round(median(v),1) if v else None for key,v in person['stageDurations'].items()}
        team=sum(p['role']=='Sales' and p['market']==market and not p.get('disabled') for p in people)
        # Experimental component scores remain visible individually; missing evidence remains missing.
        revenue=min(1,person['share']/(100/team)) if team and person['share'] is not None else None
        conversion=(person['leadConversion']+person['draftConversion'])/200 if person['leadConversion'] is not None and person['draftConversion'] is not None else None
        hygiene=max(0,(person['hygiene']-10*person['missedAppointments'])/100) if person['hygiene'] is not None else None
        speed=min(1,30/max(person['saleDays'],1)) if person['saleDays'] is not None else None
        components={name:round(value*weight,1) if value is not None else None for name,value,weight in
                    [('Revenue',revenue,40),('Conversion',conversion,30),('Hygiene',hygiene,20),('Speed',speed,10)]}
        person['scoreComponents']=components
        person['score']=round(40*revenue+30*conversion+20*hygiene+10*speed,1) if all(value is not None for value in (revenue,conversion,hygiene,speed)) else None
    for email,person in result.items():
        market_entry(person['market'],email)
    activity_totals={};point_totals={}
    for item in market_details.values():
        market=item['market'];activity_totals[market]=activity_totals.get(market,0)+item['activity'];point_totals[market]=point_totals.get(market,0)+item['points']
    for item in market_details.values():
        market=item['market']
        item['activityShare']=round(100*item['activity']/activity_totals[market],1) if activity_totals[market] else None
        item['pointShare']=round(100*item['points']/point_totals[market],1) if point_totals[market] else None
        item['revenueShare']=round(100*item['cents']/totals[market],1) if totals.get(market) else None
    return list(result.values()),totals,sorted(market_details.values(),key=lambda item:(item['market'],item['name']))


def dispatch(db, data, actor, app):
    import project_registry as registry
    if app!='Thread':raise ValueError('Open Thread for performance analytics.')
    admin=lead_work.is_admin(actor,app,db);email=registry.actor_key(actor);people=lead_work.staff(db,include_inactive=True)
    if not admin and email not in {p['email'] for p in people}:raise ValueError('No configured sales profile.')
    if data['action']=='salesCreditSave':
        raise ValueError('Revenue attribution is automatic. The activity ledger and bonus review remain available to administrators.')
    now=work.clock();period=reporting_period(data,now)
    orders,unlinked,updated,error,full_history=verified_orders(db,period)
    metrics,totals,market_details=stats(db,orders,people,period)
    if admin and staff_registry.enabled():
        rank_by_email={p['email']:p for p in lead_work.staff_with_ranks(db)}
        for item in metrics:item['rotationRank']=rank_by_email.get(item['email'],{}).get('rotationRank')
    period_orders=[sale for sale in orders if date.fromisoformat(period['start'])<=work.localdate(work.instant(sale['at']))
                   and work.instant(sale['at'])<=work.instant(period['asOf'])]
    ambassadors=[]
    for person in people:
        if person['role']!='Ambassador' or not admin and person['email']!=email:continue
        events=[row for row in db.execute('SELECT created,state FROM lead_intake WHERE creator=?',(person['email'],))
                if date.fromisoformat(period['start'])<=work.localdate(work.instant(row['created'])) and work.instant(row['created'])<=work.instant(period['asOf'])]
        ambassadors.append({'name':person['name'],'market':person['market'],'generated':len(events),
                            'assigned':sum(row['state']=='Assigned' for row in events),
                            'review':sum(row['state']=='Review' for row in events)})
    own=[{k:v for k,v in row.items() if k not in {'score','scoreComponents','priority'}} for row in metrics if row['email']==email]
    if error:
        for item in metrics+own:
            for key in ('monthlyCents','rollingCents','share','leadConversion','draftConversion','saleDays','score'):item[key]=None
            if 'scoreComponents' in item:
                for key in ('Revenue','Conversion','Speed'):item['scoreComponents'][key]=None
    if error:
        for item in market_details:
            item['cents']=None;item['revenueShare']=None
    return {'admin':admin,'marketActivity':market_details if admin else [],'ambassadorMetrics':ambassadors,'metrics':metrics if admin else own,'totals':totals if admin and not error else {},'orders':period_orders if admin else [],'period':period,'attributionRule':RULE if admin else None,'unlinked':unlinked if admin else None,'snapshotAt':updated,'fullOrderHistory':full_history,'error':error}
