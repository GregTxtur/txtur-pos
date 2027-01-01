"""Conservative invoice ingestion for the isolated purchasing rehearsal."""
from base64 import b64encode
from contextlib import closing
from hashlib import sha256
from html import escape
from pathlib import Path
import json
import re
import sqlite3


from itsdangerous import BadSignature
from .actionable_purchase import decode_request, test_material_records
from .purchase_review import purchase_subjects
from .vendor_requests import pickup_request

MAX_PDF = 2_000_000


def inspect_invoice(data, request, receiving_address):
    """Only explicit invoices with matching TU and material details are auto-filed."""
    if not data.startswith(b'%PDF-') or len(data)>MAX_PDF:
        return [], 'Unsupported document; review manually.'
    import pymupdf
    try:
        with pymupdf.open(stream=data, filetype='pdf') as document:
            text='\n'.join(page.get_text() for page in document)
    except (ValueError, RuntimeError):
        return [], 'PDF could not be read.'
    normalized=' '.join(text.casefold().split())
    if not normalized or not re.search(r'(?im)^\s*(?:test only\s*[—-]\s*)?(?:tax\s+)?invoice(?:\s*(?:#|no\.?|number|:|$))', text):
        return [], 'Document is not a readable invoice; check whether it is an acknowledgment or receipt.'
    if re.search(r'\b(pro[ -]?forma invoice|credit memo|credit note|packing slip|order acknowledgment)\b', normalized):
        return [], 'Document type requires manual review.'
    matched=[]
    for item in request['items']:
        tu=item['tu'].casefold()
        if not re.search(r'(?<![\w-])'+re.escape(tu)+r'(?![\w-])',normalized):
            continue
        # Require the requested material and quantity on the same printed line or
        # adjacent lines in the TU-specific block. No inference across unrelated TUs.
        block=re.split(r'(?<![\w-])'+re.escape(tu)+r'(?![\w-])',normalized,maxsplit=1)[1]
        for other in request['items']:
            if other['tu']!=item['tu']:
                block=re.split(r'(?<![\w-])'+re.escape(other['tu'].casefold())+r'(?![\w-])',block,maxsplit=1)[0]
        amount=re.escape(str(item['quantity']).rstrip('0').rstrip('.') if '.' in str(item['quantity']) else str(item['quantity']))
        unit=r'(?:yds?\.?|yards?)' if item['unit']=='Yds Fabric' else r'(?:sq\.?\s*ft\.?|square feet|sqft)'
        if not all(' '.join(item[key].casefold().split()) in block for key in ('pattern','color')) or not re.search(r'(?<![\d.])'+amount+r'(?:\.0+)?\s*'+unit+r'\b',block):
            return [], 'Invoice material or quantity needs review for '+item['tu']+'.'
        matched.append(item['tu'])
    if not matched:
        return [], 'No explicit matching TU on the invoice.'
    mentioned=set(re.findall(r'\btu[- ]?\d+\b',normalized))
    if mentioned - {item['tu'].casefold() for item in request['items']}:
        return [], 'Invoice includes a TU outside this request; review all allocations.'
    if not pickup_request(request):
        # Require the configured street and ZIP to be visible. Address variants
        # and missing shipping addresses are left to Paola.
        lines=[line.strip().casefold() for line in receiving_address.splitlines() if line.strip()]
        street=next((line for line in lines if re.match(r'\d+\s+',line)), '')
        zip_code=next(iter(re.findall(r'\b\d{5}\b',receiving_address)), '')
        if not street or not zip_code or ' '.join(street.split()) not in normalized or zip_code not in normalized:
            return [], 'Shipping address needs review.'
    return matched, ''


def initialize(db):
    db.execute('''CREATE TABLE IF NOT EXISTS purchase_documents (
        id TEXT PRIMARY KEY, request_id TEXT NOT NULL, filename TEXT NOT NULL,
        tus TEXT NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL)''')


def process_invoice(claims, document, *, ledger_path, sandbox, receiving_address, send, recipient, ap_recipient="ap@txtur.com"):
    """Attach a verified fictional invoice, then forward once to a test recipient."""
    request=claims['request']
    data=document['data']
    identity=sha256(json.dumps([request['sale_id'],sorted(claims['records'].items()),sha256(data).hexdigest()]).encode()).hexdigest()
    with closing(sqlite3.connect(ledger_path,timeout=30)) as db:
        initialize(db)
        db.execute('BEGIN IMMEDIATE')
        row=db.execute('SELECT status FROM purchase_documents WHERE id=?',(identity,)).fetchone()
        if row and row[0] != 'Pending':
            return row[0]
        tus, reason=inspect_invoice(data,request,receiving_address)
        filename='Invoice-'+identity[:20]+'.pdf'
        db.execute('INSERT OR IGNORE INTO purchase_documents VALUES(?,?,?,?,?,?)',
                   (identity,request['sale_id'],filename,json.dumps(tus),'Review' if reason else 'Pending',reason))
        if reason:
            db.commit();return 'Review'
        if recipient not in {'nick@txtur.com','greg@txtur.com'}:
            raise ValueError('Configure an authorized internal invoice rehearsal recipient.')
        test_material_records(claims,sandbox)
        for tu in tus:
            sandbox.attach_purchase_invoice(claims['records'][tu],filename,data)
        # Claim before sending. If the provider outcome is ambiguous, review it
        # rather than forwarding another invoice to accounting.
        db.execute("UPDATE purchase_documents SET status='Sending' WHERE id=?",(identity,))
        db.commit()
        message={'subject':'TEST ONLY — Invoice for AP review | '+', '.join(tus),
                 'body':{'contentType':'HTML','content':'<p>Accounting destination: '+escape(ap_recipient)+'</p><p>Matched invoice for '+escape(request['vendor'])+'. Attached to the fictional Airtable TU records. Price still requires human review.</p>'},
                 'toRecipients':[{'emailAddress':{'address':recipient}}],
                 'attachments':[{'@odata.type':'#microsoft.graph.fileAttachment','name':filename,'contentType':'application/pdf','contentBytes':b64encode(data).decode('ascii')}]}
        try:
            send(message)
        except Exception:
            db.execute("UPDATE purchase_documents SET status='Review',reason='AP delivery unverified; check Sent Items before retrying.' WHERE id=?",(identity,))
        else:
            db.execute("UPDATE purchase_documents SET status='Forwarded',reason='Price requires manual review.' WHERE id=?",(identity,))
        db.commit()
        return db.execute('SELECT status FROM purchase_documents WHERE id=?',(identity,)).fetchone()[0]


def document_status(path):
    if not path or not Path(path).is_file():
        return []
    with closing(sqlite3.connect(Path(path).resolve().as_uri()+'?mode=ro',uri=True)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='purchase_documents'").fetchone():
            return []
        return [{'filename':name,'tus':json.loads(tus),'status':status,'reason':reason} for name,tus,status,reason in db.execute('SELECT filename,tus,status,reason FROM purchase_documents ORDER BY rowid DESC LIMIT 100')]


def run_pending():
    """Use only the explicitly signed fictional requests and internal recipients."""
    from ..config import settings
    from .airtable_order_sandbox import OrderSandbox
    from .crm_mail import CrmMailClient
    if not (settings.purchase_document_rehearsal_enabled and settings.purchase_card_ledger and settings.purchase_card_secret and settings.airtable_delivery_sandbox_token and settings.paid_order_registry_path):
        return
    if not Path(settings.purchase_card_ledger).is_file():
        return
    with closing(sqlite3.connect(settings.purchase_card_ledger)) as db:
        if not db.execute("SELECT 1 FROM sqlite_master WHERE name='browser_confirmations'").fetchone():
            return
        tokens=[row[0] for row in db.execute('SELECT card_token FROM browser_confirmations')]
    with closing(sqlite3.connect(Path(settings.paid_order_registry_path).resolve().as_uri()+'?mode=ro',uri=True)) as db:
        row=db.execute('SELECT settings FROM purchasing_policy WHERE id=1').fetchone()
    policy=json.loads(row[0]) if row else {}
    client=CrmMailClient();sandbox=OrderSandbox(settings.airtable_delivery_sandbox_token);sandbox.schema()
    for token in set(tokens):
        try:
            claims=decode_request(token,settings.purchase_card_secret)
        except (ValueError, BadSignature):
            continue
        if claims['request'].get('live') is True:
            continue  # Filing invoices automatically is a rehearsal only.
        for document in client.purchase_invoice_documents(purchase_subjects(claims['request']),claims['recipient'],[item['tu'] for item in claims['request']['items']]):
            process_invoice(claims,document,ledger_path=settings.purchase_card_ledger,sandbox=sandbox,
                            receiving_address=policy.get('receivingAddress',''),send=client.send,
                            recipient=settings.purchase_document_test_recipient.strip().casefold(),ap_recipient=policy.get('billingRecipient') or 'ap@txtur.com')
