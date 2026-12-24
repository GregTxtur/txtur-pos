"""Homeowner beta intake, using the existing Retail Sale and contact records."""
import hashlib
import json
import os
from pathlib import Path
import httpx
from secrets import token_hex

from sqlalchemy import func, or_, select, text

from ..config import settings
from ..models import Contact, Deal, LOB, Pipeline, Stage
from ..postcard_models import HomeownerRequest, PostcardBatch, PostcardResponse
from ..seed import PIPELINES
from . import postcards
from .deals import create_deal, log_activity


PREFERENCES = ("Showroom", "Remote", "In-home")
MARKETS = {"Richmond", "Roanoke"}
SOURCE = "Homeowner Postcard"
REP_MARKETS = {
    "Nick": "Roanoke", "Paola": "Roanoke", "Jordyn": "Roanoke",
    "Cameron": "Richmond", "Amanda Angela": "Richmond", "Suliyat": "Richmond",
}


def market_for_zip(zip_code):
    try:
        market = json.loads(settings.homeowner_zip_map).get(zip_code)
    except (ValueError, AttributeError):
        return None
    return market if market in MARKETS else None


def staff_roster():
    try:
        return {email.casefold(): name for email, name in json.loads(settings.homeowner_staff).items()
                if name in REP_MARKETS}
    except (ValueError, AttributeError):
        return {}


def ensure_retail_pipeline(db):
    """Seed only the existing Retail Sale definition in a fresh local preview."""
    pipeline = db.scalar(select(Pipeline).where(Pipeline.key == "retail_sale"))
    if pipeline:
        return pipeline
    definition = next(item for item in PIPELINES if item["key"] == "retail_sale")
    pipeline = Pipeline(key=definition["key"], name=definition["name"], lob=LOB.b2c,
                        kind=definition["kind"], sort_order=definition["sort_order"])
    db.add(pipeline)
    for index, stage in enumerate(definition["stages"]):
        pipeline.stages.append(Stage(key=stage["key"], name=stage["name"], sort_order=index * 10,
                                     color=stage.get("color"), entry_tasks=stage.get("entry_tasks", []),
                                     cadence=stage.get("cadence", []), is_won=stage.get("is_won", False),
                                     is_lost=stage.get("is_lost", False), is_parked=stage.get("is_parked", False)))
    db.flush()
    return pipeline


def lock_intake(db, email):
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    elif db.get_bind().dialect.name == "postgresql":
        lock = int.from_bytes(hashlib.sha256(email.encode()).digest()[:8], "big", signed=True)
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": lock})


def route_request(db, row):
    matches = db.scalars(select(Contact).where(or_(func.lower(Contact.email) == row.email,
                                                   func.lower(Contact.email_alt) == row.email)).limit(2)).all()
    if len(matches) > 1:
        row.state = "Review contact match"
        return
    contact = matches[0] if matches else Contact(first_name=row.name, email=row.email, source=SOURCE)
    if not matches:
        db.add(contact)
        db.flush()
    row.contact_id = contact.id
    if not row.market:
        row.state = "Review ZIP routing"
        return
    if contact.email_consent is False:
        row.state = "Review contact permission"
        return
    if contact.owner_id or db.scalar(select(Deal.id).where(Deal.contact_id == contact.id,
                                                          Deal.closed_at.is_(None)).limit(1)):
        row.state = "Review existing ownership"
        return
    pipeline = ensure_retail_pipeline(db)
    stage = next((s for s in pipeline.stages if s.key == "intake"), None)
    if not pipeline.active or stage is None:
        row.state = "Review showroom routing"
        return
    deal = create_deal(db, title=f"{row.preference} consultation request",
                       pipeline=pipeline, stage=stage, contact_id=contact.id, owner=None,
                       origin_type="lead_source", origin_ref=SOURCE)
    row.deal_id = deal.id
    row.state = "Showroom lead"
    log_activity(db, kind="system", contact_id=contact.id, deal_id=deal.id,
                 subject=f"{SOURCE} · {row.market} · {row.preference}",
                 body="Consultation requested. Staff must confirm the next step.")


def sync_campaign_response(db, row):
    if not row.card_id:
        return
    existing = db.scalar(select(PostcardResponse).where(PostcardResponse.card_id == row.card_id,
                                                        PostcardResponse.email == row.email))
    if not existing:
        existing = PostcardResponse(card_id=row.card_id, visit_ref=row.visit_ref,
                                    name=row.name, email=row.email, wants_help=True,
                                    market=row.market, state=row.state)
        db.add(existing)
    existing.wants_help = True
    existing.market = row.market
    existing.state = row.state
    existing.contact_id = row.contact_id
    if row.deal_id:
        existing.deal_id = row.deal_id


def submit(db, *, card, visit, name, email, zip_code, shopping, preference, intake=None):
    key = hashlib.sha256(f"{card.id if card else 'direct'}:{email}".encode()).hexdigest()
    existing = db.scalar(select(HomeownerRequest).where(HomeownerRequest.dedupe_key == key))
    if existing:
        return existing
    market = db.get(PostcardBatch, card.sale.batch_id).market if card else market_for_zip(zip_code)
    row = HomeownerRequest(id=token_hex(16), dedupe_key=key, card_id=card.id if card else None,
                           visit_ref=visit, name=name, email=email, zip_code=zip_code, shopping=shopping,
                           preference=preference, market=market, state="Received", appointment={"intake": intake or {}})
    db.add(row)
    if routing_enabled():
        row.state = "Review shared allocation"
    else:
        route_request(db, row)
    sync_campaign_response(db, row)
    db.flush()
    return row


def next_action(row):
    appointment = row.appointment or {}
    if row.state != "Showroom lead":
        return row.state
    if appointment.get("status") == "Confirmed":
        return "Prepare for confirmed consultation"
    if appointment.get("status") == "Proposed":
        return "Confirm proposed time with customer"
    if row.preference == "In-home":
        return "Review consultation scope and travel"
    return "Contact customer to arrange consultation"


def staff_record(db, row):
    batch = None
    if row.card_id:
        from ..postcard_models import PostcardCard
        card = db.get(PostcardCard, row.card_id)
        batch = db.get(PostcardBatch, card.sale.batch_id) if card else None
    return {
        "id": "SALE-HOME-" + row.id, "requestId": row.id,
        "title": row.preference + " consultation request", "customer": row.name, "email": row.email,
        "zip": row.zip_code, "shopping": row.shopping, "preference": row.preference,
        "store": row.market or "", "source": SOURCE, "owner": (row.appointment or {}).get("sharedOwner", ""),
        "state": row.state, "next": next_action(row), "created": row.created_at.date().isoformat(),
        "cardId": row.card_id, "batchId": batch.id if batch else None,
        "campaign": batch.closing_month.isoformat() if batch else None,
        "appointment": row.appointment or {}, "dealId": row.deal_id,
    }


def routing_enabled():
    return os.environ.get('TXTUR_HOMEOWNER_ROUTING_ENABLED') == '1'


def shared_request(fields):
    token_path = os.environ.get('TXTUR_PROJECT_SERVICE_TOKEN_FILE')
    if not token_path: raise ValueError('The Thread shared lead service is not configured.')
    try:
        token = Path(token_path).read_text().strip()
        host = os.environ.get('TXTUR_PROJECT_SERVICE_URL','http://127.0.0.1:60459')
        response = httpx.post(host.rstrip('/')+'/projects', headers={'X-TXTUR-Project-Service':token},
            json={'app':'Website','actor':{'email':'website@txtur.invalid','name':'Website consultation'},'request':fields},timeout=8)
        response.raise_for_status()
        return response.json()
    except (httpx.HTTPError,ValueError,OSError) as error: raise ValueError('The Thread shared lead service is unavailable.') from error


def sync_shared_intake(db, row):
    if not routing_enabled() or (row.state!='Review shared allocation' and not (row.appointment or {}).get('sharedIntake')): return
    intake = (row.appointment or {}).get('intake') or {}
    fields = {'action':'consultationSubmit','id':'SALE-HOME-'+row.id,'email':row.email,'name':row.name,'store':row.market or '',
              'preference':row.preference,'scope':intake.get('scope',''),'zip':row.zip_code,'note':row.shopping,
              'address':', '.join(str(intake.get(key,'')) for key in ('address','city','state') if intake.get(key)),
              'preferredDate':intake.get('preferredDate',''),'preferredWindow':intake.get('preferredWindow',''),
              'campaign':str(row.card_id or '')}
    result = shared_request(fields)['opportunity']
    apply_shared_status(db,row,result)


def apply_shared_status(db, row, result):
    lead=result.get('leadIntake') or {}; owner=result.get('primaryOwner') or {}
    row.appointment={**(row.appointment or {}),'sharedIntake':True,'sharedOwner':owner.get('name',''),'sharedAssignee':owner.get('email','')}
    if lead.get('state')=='Assigned':
        row.market=result.get('store') or row.market
        if not row.deal_id: route_request(db,row)
        # The shared registry owns assignment; CRM legacy contact reviews remain recorded.
        if row.deal_id: row.state='Showroom lead'
    else: row.state='Review shared allocation'
    sync_campaign_response(db,row)


def refresh_shared_intakes(db, rows):
    if not routing_enabled(): return
    pending=[row for row in rows if row.state=='Review shared allocation' or (row.appointment or {}).get('sharedIntake')]
    for offset in range(0,len(pending),100):
        chunk=pending[offset:offset+100]
        statuses=shared_request({'action':'consultationStatus','ids':['SALE-HOME-'+row.id for row in chunk]})['opportunities']
        indexed={item['id']:item for item in statuses}
        for row in chunk:
            result=indexed.get('SALE-HOME-'+row.id)
            if result: apply_shared_status(db,row,result)
            else: sync_shared_intake(db,row)
