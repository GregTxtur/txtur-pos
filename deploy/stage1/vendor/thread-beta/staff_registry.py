"""Private shared staff identities, register PINs and revocable sessions."""
import hashlib
import hmac
import json
import os
import re
import secrets
import time
from uuid import uuid4

ROLES = {'Sales', 'Ambassador', 'General Staff'}
MARKETS = {'Richmond', 'Roanoke'}
ELIGIBILITY = {'Showroom', 'Remote', 'In-home'}
ACTIONS = {'staffList', 'staffSave', 'staffDelete'}


def enabled():
    return os.environ.get('TXTUR_CENTRAL_STAFF_ENABLED') == '1'


def recovery_admins():
    return {email.strip().casefold() for email in os.environ.get('TXTUR_SALES_ADMIN_EMAILS', '').split(',') if email.strip()}


def initialize(db):
    db.executescript('''
        CREATE TABLE IF NOT EXISTS staff_auth_config (id INTEGER PRIMARY KEY CHECK(id=1), secret TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS staff_identity (
            id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, first_name TEXT NOT NULL, last_name TEXT NOT NULL,
            phone TEXT NOT NULL, market TEXT NOT NULL, role TEXT NOT NULL, admin INTEGER NOT NULL,
            disabled INTEGER NOT NULL DEFAULT 0, eligibility TEXT NOT NULL, priority INTEGER NOT NULL,
            pin_key TEXT UNIQUE, microsoft_subject TEXT NOT NULL DEFAULT '');
        CREATE TABLE IF NOT EXISTS staff_monthly_rank (month TEXT NOT NULL, market TEXT NOT NULL, scores TEXT NOT NULL, PRIMARY KEY(month,market));
        CREATE TABLE IF NOT EXISTS staff_session (
            digest TEXT PRIMARY KEY, staff_id TEXT NOT NULL REFERENCES staff_identity(id), expires REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS staff_pin_failures (
            scope TEXT NOT NULL, occurred REAL NOT NULL);
        CREATE TABLE IF NOT EXISTS staff_identity_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT, staff_id TEXT NOT NULL, actor TEXT NOT NULL,
            occurred REAL NOT NULL, detail TEXT NOT NULL);
    ''')
    columns={column['name'] for column in db.execute('PRAGMA table_info(staff_identity)')}
    if 'manual_rank' not in columns:db.execute('ALTER TABLE staff_identity ADD COLUMN manual_rank INTEGER')
    if 'deleted' not in columns:db.execute('ALTER TABLE staff_identity ADD COLUMN deleted INTEGER NOT NULL DEFAULT 0')
    db.execute("UPDATE staff_identity SET role='Sales' WHERE role='Management'")
    db.execute('INSERT OR IGNORE INTO staff_auth_config VALUES(1,?)',(secrets.token_hex(32),))


def public(row):
    if not row:return None
    return {'id':row['id'],'email':row['email'],'firstName':row['first_name'],'lastName':row['last_name'],
            'name':f"{row['first_name']} {row['last_name']}",'phone':row['phone'],'market':row['market'],
            'showroom':row['market'].lower(),'role':row['role'],'admin':bool(row['admin']),
            'disabled':bool(row['disabled']),'deleted':bool(row['deleted']),'eligibility':json.loads(row['eligibility']),
            'priority':row['priority'],'manualRank':row['manual_rank'],'hasPin':bool(row['pin_key']),'microsoftLinked':bool(row['microsoft_subject'])}


def principal(profile):
    if not profile:return None
    return {key:profile[key] for key in ('id','email','firstName','lastName','name','market','showroom','role','admin')}


def profiles(db, include_inactive=False):
    query='SELECT * FROM staff_identity'+('' if include_inactive else ' WHERE disabled=0')+' ORDER BY market,priority,last_name,first_name,email'
    return [public(row) for row in db.execute(query)]


def lookup(db,email):
    return public(db.execute('SELECT * FROM staff_identity WHERE email=?',(str(email).casefold(),)).fetchone())


def microsoft_admin(db,actor):
    if not actor.get('microsoftVerified'):return False
    email=str(actor.get('email','')).casefold()
    row=lookup(db,email)
    return email in recovery_admins() or bool(row and row['admin'] and not row['disabled'])


def text(data,key,limit=120):
    raw=data.get(key,'')
    if not isinstance(raw,str) or len(raw)>limit:raise ValueError('Enter a valid '+key+'.')
    return raw.strip()


def pin_key(db,pin):
    secret=db.execute('SELECT secret FROM staff_auth_config WHERE id=1').fetchone()['secret']
    return hmac.new(secret.encode(),('staff-pin:'+pin).encode(),hashlib.sha256).hexdigest()


def save_profile(db,data,actor):
    if not microsoft_admin(db,actor):raise ValueError('Verified Microsoft administrator sign-in is required.')
    identity=text(data,'id',100);email=text(data,'email',254).casefold()
    first=text(data,'firstName',80);last=text(data,'lastName',80);phone=text(data,'phone',40)
    market=text(data,'market',20);role=text(data,'role',30);eligibility=data.get('eligibility',[]);priority=data.get('priority',100)
    role='Sales' if role=='Management' else role
    manual=data.get('manualRank')
    if manual is not None and (type(manual) is not int or manual<1):raise ValueError('Enter a positive showroom rank.')
    if role!='Sales':manual=None
    pin=text(data,'pin',10);admin=data.get('admin') is True;disabled=data.get('disabled') is True
    if not first or not last or not re.fullmatch(r'[^\s@]+@[^\s@]+\.[^\s@]+',email) or market not in MARKETS or role not in ROLES:
        raise ValueError('Enter first and last name, company email, showroom and staff role.')
    if not isinstance(eligibility,list) or not all(isinstance(value,str) and value in ELIGIBILITY for value in eligibility) or type(priority) is not int or not 0<=priority<=10000:
        raise ValueError('Choose valid consultation eligibility and rotation priority.')
    existing=db.execute('SELECT * FROM staff_identity WHERE id=?',(identity,)).fetchone() if identity else None
    if existing and 'manualRank' not in data:manual=existing['manual_rank'] if role=='Sales' else None
    if identity and (not existing or existing['deleted']):raise ValueError('Staff record not found.')
    if existing and existing['email']!=email:raise ValueError('The company email identifies historical Sales ID records. Contact administration to migrate an email change.')
    if (not existing or pin) and not re.fullmatch(r'\d{4}',pin):raise ValueError('Enter a unique four-digit PIN.')
    if email in recovery_admins() and (disabled or not admin):raise ValueError('A configured recovery administrator cannot be disabled or demoted here.')
    key=pin_key(db,pin) if pin else existing['pin_key']
    conflict=db.execute('SELECT id FROM staff_identity WHERE (email=? OR pin_key=?) AND id<>?',(email,key,identity)).fetchone()
    if conflict:raise ValueError('That email or PIN is already assigned.')
    identity=identity or str(uuid4())
    values=(first,last,phone,market,role,int(admin),int(disabled),json.dumps(sorted(set(eligibility))),priority,key)
    if existing:
        db.execute('''UPDATE staff_identity SET first_name=?,last_name=?,phone=?,market=?,role=?,admin=?,disabled=?,eligibility=?,priority=?,pin_key=? WHERE id=?''',(*values,identity))
        if pin or disabled or existing['admin']!=int(admin):db.execute('DELETE FROM staff_session WHERE staff_id=?',(identity,))
    else:
        db.execute('''INSERT INTO staff_identity(id,email,first_name,last_name,phone,market,role,admin,disabled,eligibility,priority,pin_key)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',(identity,email,*values))
    if manual is not None:
        count=db.execute("SELECT COUNT(*) AS n FROM staff_identity WHERE role='Sales' AND market=? AND disabled=0",(market,)).fetchone()['n']
        if manual>max(count,1):raise ValueError('Manual rank cannot exceed the number of active showroom sales associates.')
        if not disabled and db.execute("SELECT id FROM staff_identity WHERE market=? AND role='Sales' AND disabled=0 AND manual_rank=? AND id<>?",(market,manual,identity)).fetchone():raise ValueError('That manual showroom position is already assigned.')
    db.execute('UPDATE staff_identity SET manual_rank=? WHERE id=?',(manual,identity))
    updated=lookup(db,email)
    db.execute('INSERT INTO staff_identity_history(staff_id,actor,occurred,detail) VALUES(?,?,?,?)',
               (identity,actor['email'].casefold(),time.time(),json.dumps({'before':public(existing),'after':updated,'pinReset':bool(pin)})))
    return updated


def delete_profile(db, identity, actor):
    """Remove active credentials and roster entry while keeping the historical identity."""
    if not microsoft_admin(db,actor):raise ValueError('Verified Microsoft administrator sign-in is required.')
    row= db.execute('SELECT * FROM staff_identity WHERE id=? AND deleted=0',(identity,)).fetchone()
    if not row:raise ValueError('Staff profile not found.')
    if row['email'] in recovery_admins() or row['email']==actor['email'].casefold():
        raise ValueError('The current or recovery administrator cannot be deleted.')
    pending=db.execute("""SELECT 1 FROM drafting_owner d JOIN sales_customer s ON s.opportunity=d.opportunity
        LEFT JOIN sales_archive a ON a.opportunity=d.opportunity
        WHERE d.email=? AND a.opportunity IS NULL AND s.stage<>'Closed' LIMIT 1""",(row['email'],)).fetchone()
    if pending:raise ValueError('This associate owns an active Sales ID. Reassign or close those records before deleting the profile.')
    db.execute("UPDATE staff_identity SET deleted=1,disabled=1,admin=0,pin_key=NULL,microsoft_subject='',phone='',eligibility='[]',manual_rank=NULL WHERE id=?",(identity,))
    db.execute('DELETE FROM staff_session WHERE staff_id=?',(identity,))
    db.execute('INSERT INTO staff_identity_history(staff_id,actor,occurred,detail) VALUES(?,?,?,?)',
               (identity,actor['email'].casefold(),time.time(),json.dumps({'action':'Deleted','email':row['email'],'name':public(row)['name']})))


def session(db, token):
    if not isinstance(token,str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}',token):return None
    digest=hashlib.sha256(token.encode()).hexdigest()
    row=db.execute('''SELECT s.* FROM staff_session x JOIN staff_identity s ON s.id=x.staff_id
        WHERE x.digest=? AND x.expires>? AND s.disabled=0''',(digest,time.time())).fetchone()
    return principal(public(row))


def sign_in(db,pin,source):
    """Return an error rather than raise so failed attempts commit in the enclosing transaction."""
    now=time.time()
    db.execute('DELETE FROM staff_pin_failures WHERE occurred<?',(now-60,))
    count=db.execute('SELECT COUNT(*) AS n FROM staff_pin_failures WHERE scope=?',(source,)).fetchone()['n']
    total=db.execute('SELECT COUNT(*) AS n FROM staff_pin_failures').fetchone()['n']
    if count>=5 or total>=20:return {'error':'Too many attempts. Try again in one minute.'}
    row=db.execute('SELECT * FROM staff_identity WHERE pin_key=? AND disabled=0',(pin_key(db,pin),)).fetchone() if isinstance(pin,str) and re.fullmatch(r'\d{4}',pin) else None
    if not row:
        db.execute('INSERT INTO staff_pin_failures VALUES(?,?)',(source,now))
        return {'error':'PIN was not accepted.'}
    db.execute('DELETE FROM staff_pin_failures WHERE scope=?',(source,))
    db.execute('DELETE FROM staff_session WHERE expires<=?',(now,))
    token=secrets.token_urlsafe(32)
    db.execute('INSERT INTO staff_session VALUES(?,?,?)',(hashlib.sha256(token.encode()).hexdigest(),row['id'],now+8*3600))
    return {'staff':principal(public(row)),'session':token,'managed':True}


def sign_out(db,token):
    if isinstance(token,str):db.execute('DELETE FROM staff_session WHERE digest=?',(hashlib.sha256(token.encode()).hexdigest(),))


def bind_microsoft(db,email,subject):
    """The caller gets account identity from a verified Microsoft Graph session."""
    identity=lookup(db,email)
    if not identity or identity['disabled']:return None
    row=db.execute('SELECT microsoft_subject FROM staff_identity WHERE id=?',(identity['id'],)).fetchone()
    if not subject or (row['microsoft_subject'] and row['microsoft_subject']!=subject):
        raise ValueError('Microsoft account does not match this staff identity.')
    db.execute('UPDATE staff_identity SET microsoft_subject=? WHERE id=?',(subject,identity['id']))
    return lookup(db,email)


def migrate_legacy(db, legacy, market_overrides=None):
    """Import without exposing PINs; retain original user IDs and keyed PIN digests."""
    if db.execute('SELECT 1 FROM staff_identity LIMIT 1').fetchone():raise ValueError('Migrate only into an empty central roster.')
    key=legacy.get('key')
    if not isinstance(key,str) or not re.fullmatch(r'[a-f0-9]{64}',key):raise ValueError('Invalid legacy registry key.')
    db.execute('UPDATE staff_auth_config SET secret=? WHERE id=1',(key,))
    overrides=market_overrides or {}
    for person in legacy.get('users',[]):
        email=str(person.get('email','')).strip().casefold()
        profile=db.execute('SELECT * FROM lead_staff WHERE email=?',(email,)).fetchone()
        market=overrides.get(email) or (profile['market'] if profile else str(person.get('showroom','')).title())
        if market not in MARKETS or not email or not person.get('firstName') or not person.get('lastName') or not person.get('id'):
            raise ValueError('Resolve each existing staff record’s identity and primary showroom before importing.')
        role=profile['role'] if profile and profile['role']!='Management' else 'Sales'
        eligibility=profile['eligibility'] if profile else '[]'
        priority=profile['priority'] if profile else 100
        pin=person.get('pinKey')
        if pin is not None and not re.fullmatch(r'[a-f0-9]{64}',pin):raise ValueError('Invalid legacy PIN digest.')
        db.execute('''INSERT INTO staff_identity(id,email,first_name,last_name,phone,market,role,admin,disabled,eligibility,priority,pin_key)
                    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)''',(person['id'],email,person['firstName'],person['lastName'],'',market,role,int(email in recovery_admins()),int(bool(person.get('disabled'))),eligibility,priority,pin))
    return len(legacy.get('users',[]))
