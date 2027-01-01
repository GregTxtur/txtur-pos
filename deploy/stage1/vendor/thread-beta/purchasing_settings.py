"""Admin-managed material-purchasing settings; no mail or vendor side effects."""
import json
import os
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

VENDORS = ('Crypton', 'Burch', 'Carroll Leather', 'Moore & Giles')
ACTIONS = {'purchasingSettings', 'purchasingSettingsSave', 'purchasingMailCheck', 'purchasingMailTest'}
EMAIL = re.compile(r'^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$')


def defaults():
    return {'deliveryDays':21, 'subjectTag':'[TXTUR PO]', 'folder':'Material Purchasing',
            'sender':'', 'reviewRecipient':'paola@txtur.com', 'billingRecipient':'ap@txtur.com', 'receivingAddress':'',
            'pickupRecipient':'chris@txtur.com', 'purchaseCc':['nick@txtur.com','ap@txtur.com','paola@txtur.com'],
            'paymentRecipients':['adam@txtur.com','ap@txtur.com'], 'paymentCc':['nick@txtur.com'], 'reviewCc':[],
            'vendors':{name:{'primary':'','alternates':[]} for name in VENDORS}}


def initialize(db):
    db.execute('CREATE TABLE IF NOT EXISTS purchasing_policy (id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS purchasing_policy_history (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, at TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL)')


def validate(settings):
    if not isinstance(settings,dict) or not set(settings)<=set(defaults()):
        raise ValueError('Enter all purchasing settings.')
    settings={**defaults(),**settings}
    days=settings['deliveryDays']
    if type(days) is not int or not 1<=days<=90:
        raise ValueError('Delivery deadline must be a whole number from 1 to 90 days.')
    for field,limit in [('subjectTag',70),('folder',120),('receivingAddress',500)]:
        value=settings[field]
        if not isinstance(value,str) or len(value)>limit or (field!='receivingAddress' and not value.strip()):
            raise ValueError('Enter valid purchasing routing and receiving details.')
    def address(value, optional=False):
        if not isinstance(value,str) or len(value)>254 or (value or not optional) and not EMAIL.fullmatch(value):
            raise ValueError('Enter a valid email address.')
    for field in ('sender','reviewRecipient','billingRecipient','pickupRecipient'):
        address(settings[field],optional=True)
    for key in ('purchaseCc','paymentRecipients','paymentCc','reviewCc'):
        entries=settings[key]
        if not isinstance(entries,list) or len(entries)>12 or len({str(x).casefold() for x in entries})!=len(entries):
            raise ValueError('Enter up to 12 unique routing addresses.')
        for entry in entries:address(entry)
    if not isinstance(settings['vendors'],dict) or set(settings['vendors'])!=set(VENDORS):
        raise ValueError('Configure the four supported material vendors.')
    for entry in settings['vendors'].values():
        if not isinstance(entry,dict) or set(entry)!= {'primary','alternates'}:
            raise ValueError('Invalid vendor recipients.')
        address(entry['primary'],optional=True)
        if not isinstance(entry['alternates'],list) or len(entry['alternates'])>12:
            raise ValueError('Enter no more than 12 alternate recipients per vendor.')
        for alternate in entry['alternates']:address(alternate)
        addresses=[entry['primary'],*entry['alternates']]
        if len({a.casefold() for a in addresses})!=len(addresses):
            raise ValueError('Vendor recipient entries must be unique.')
    return settings


def get(db):
    row=db.execute('SELECT settings FROM purchasing_policy WHERE id=1').fetchone()
    if row:
        policy=validate(json.loads(row['settings']))
        return {**policy,'reviewRecipient':policy['reviewRecipient'] or defaults()['reviewRecipient']}
    seed=os.environ.get('TXTUR_PURCHASING_CONFIG_FILE')
    if seed:
        policy=validate(json.loads(Path(seed).read_text()))
        return {**policy,'reviewRecipient':policy['reviewRecipient'] or defaults()['reviewRecipient']}
    return defaults()


def save(db, settings, actor):
    settings=validate(settings)
    settings={**settings,'reviewRecipient':settings['reviewRecipient'] or defaults()['reviewRecipient']}
    before=get(db)
    db.execute('INSERT INTO purchasing_policy VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings',(json.dumps(settings),))
    db.execute('INSERT INTO purchasing_policy_history(actor,at,before,after) VALUES(?,?,?,?)',
               (actor['email'],datetime.now(timezone.utc).isoformat(),json.dumps(before),json.dumps(settings)))
    return settings


def purchase_followups():
    path=os.environ.get('PURCHASE_CARD_LEDGER')
    pickups,documents=[],[]
    if path and Path(path).is_file():
        with closing(sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro',uri=True)) as db:
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_pickups'").fetchone():
                pickups=[{'vendor':vendor,'tu':tu,'ready':ready} for vendor,tu,ready in db.execute('SELECT vendor,tu,ready FROM purchase_pickups ORDER BY ready')]
            if db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_documents'").fetchone():
                documents=[{'filename':name,'tus':json.loads(tus),'status':status,'reason':reason} for name,tus,status,reason in db.execute('SELECT filename,tus,status,reason FROM purchase_documents ORDER BY rowid DESC LIMIT 100')]
    return {'pickups':pickups,'documents':documents}


def review_notifications():
    import sys
    sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
    from app.services.purchase_review import notification_status
    return notification_status(os.environ.get('PURCHASE_CARD_LEDGER'))

def mailbox_test(settings, actor, *, send=False, client_factory=None, configured_mailbox=None):
    """Check the server's certificate-backed mailbox, optionally mail the admin.

    Only the configured service mailbox can be used, never an arbitrary
    mailbox from a UI input, and the test recipient is the authorized actor.
    """
    if client_factory is None:
        import sys
        sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
        try:
            from app.config import settings as app_settings
            from app.services.crm_mail import CrmMailClient
        except ImportError:
            return {'mailbox':'','read':'Unavailable','send':'Not tested','detail':'The purchasing mailbox is not connected to this server yet.'}
        configured_mailbox=app_settings.crm_mail_mailbox
        client_factory=CrmMailClient
    mailbox=(configured_mailbox or '').strip().casefold()
    selected=settings.get('sender','').strip().casefold()
    if not mailbox:
        return {'mailbox':'','read':'Unavailable','send':'Not tested','detail':'The server has no CRM service mailbox configured.'}
    if selected and selected!=mailbox:
        return {'mailbox':mailbox,'read':'Not tested','send':'Not tested','detail':'The selected sender differs from the configured service mailbox.'}
    target=str(actor.get('email') or '').strip().casefold()
    if send and (not EMAIL.fullmatch(target) or not target.endswith('@txtur.com')):
        raise ValueError('The test can only be sent to the signed-in TXTUR administrator.')
    result={'mailbox':mailbox,'read':'Not verified','send':'Not tested','detail':''}
    try:
        client=client_factory()
    except Exception:
        result['detail']='The configured server mailbox credentials could not be initialized.'
        return result
    try:
        client.check_read_access()
        result['read']='Verified'
    except Exception:
        result['detail']='Microsoft did not grant the service inbox read request.'
    if send:
        try:
            client.send({'subject':'TEST ONLY — TXTUR purchasing mailbox access',
                         'body':{'contentType':'HTML','content':'<p>Internal TXTUR purchasing mailbox test. No vendor was contacted and no purchase was made.</p>'},
                         'toRecipients':[{'emailAddress':{'address':target}}]})
            result['send']='Accepted by Microsoft'
        except Exception:
            result['send']='Unverified'
            result['detail']=(result['detail']+' Microsoft did not confirm the test send; check the mailbox before retrying.').strip()
    return result


def pending_requests():
    """Show persisted, fictional hosted orders in the admin purchasing queue."""
    path = os.environ.get('PAID_ORDER_INBOX_PATH')
    if not path or not Path(path).is_file():
        return []
    with closing(sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro', uri=True)) as db:
        rows = db.execute('SELECT result,error,order_id FROM paid_orders ORDER BY rowid DESC LIMIT 100').fetchall()
    requests = []
    for result, error, order_id in rows:
        if result:
            for group in json.loads(result).get('pending_vendor_requests', []):
                for item in group['items']:
                    requests.append({'vendor':group['vendor'],'tu':item['tu'],
                        'material':item['pattern']+' / '+item['color'], 'quantity':item['quantity']+' '+item['unit'],
                        'status':'Pending','due':None,'note':'Fictional purchase awaiting dispatch.'})
        elif error:
            requests.append({'vendor':'Shopify test order','tu':order_id,'material':'Payment entry needs review',
                             'quantity':'','status':'Review','due':None,'note':error})
    return requests
