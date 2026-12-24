"""Private pilot transfer and replay of the existing website inquiry records."""
from datetime import date, datetime
from pathlib import Path
import json
import re
from urllib.parse import parse_qs, urlsplit

from sqlalchemy import select

from ..models import Touchpoint
from ..postcard_models import PostcardBatch, PostcardCard, PostcardEvent, PostcardSale
from . import homeowners, postcard_pilot, postcards


def export_registry(db, pilot, path):
    records = db.execute(select(PostcardBatch,PostcardSale,PostcardCard)
                         .join(PostcardSale,PostcardSale.batch_id == PostcardBatch.id)
                         .join(PostcardCard,PostcardCard.sale_id == PostcardSale.id)
                         .where(PostcardBatch.source_snapshot == postcards.PILOT_SOURCE,
                                PostcardBatch.campaign_key == pilot)).all()
    if not 1 <= len(records) <= 3:
        raise ValueError("Select a registered internal pilot.")
    rows = []
    for batch,sale,card in records:
        events = db.scalars(select(PostcardEvent).where(PostcardEvent.card_id == card.id)).all()
        rows.append({
            "market":batch.market,"month":batch.closing_month.isoformat(),"template":batch.template_version,
            "state":batch.state,"approved_at":batch.approved_at.isoformat() if batch.approved_at else None,
            "released_at":batch.released_at.isoformat() if batch.released_at else None,
            "sale":{"deed_ref":sale.deed_ref,"address_key":sale.address_key,"address":sale.address,
                    "city":sale.city,"region":sale.region,"postal_code":sale.postal_code,
                    "sold_on":sale.sold_on.isoformat(),"source_url":sale.source_url},
            "card":{"id":card.id,"token_hash":card.token_hash,"provider_ref":card.provider_ref},
            "events":[{"kind":e.kind,"reference":e.reference,"occurred_at":e.occurred_at.isoformat()} for e in events],
        })
    Path(path).write_text(json.dumps({"pilot":pilot,"rows":rows},indent=2))
    Path(path).chmod(0o600)
    return len(rows)


def import_registry(db, path):
    payload = json.loads(Path(path).read_text())
    pilot, rows = payload["pilot"],payload["rows"]
    if not re.fullmatch(r"[a-z0-9-]{1,32}",pilot) or not 1 <= len(rows) <= 3:
        raise ValueError("Only an internal pilot can be imported.")
    postcard_pilot.lock(db)
    for row in rows:
        market = row["market"]
        card_fields = row["card"]
        sale_fields = row["sale"]
        tokens = parse_qs(urlsplit(sale_fields["source_url"] or "").query).get("card",[])
        if (market not in postcards.MARKETS or row["state"] not in ("approved","released")
            or not re.fullmatch(r"[a-f0-9]{32}",card_fields["id"]) or len(tokens)!=1
            or postcards.token_hash(tokens[0])!=card_fields["token_hash"]):
            raise ValueError("Invalid pilot registration or QR attribution.")
        batch=db.scalar(select(PostcardBatch).where(PostcardBatch.source_snapshot==postcards.PILOT_SOURCE,
                        PostcardBatch.campaign_key==pilot,PostcardBatch.market==market))
        if not batch:
            batch=PostcardBatch(market=market,closing_month=date.fromisoformat(row["month"]),source_snapshot=postcards.PILOT_SOURCE,
                template_version=row["template"],campaign_key=pilot,state=row["state"],
                approved_at=datetime.fromisoformat(row["approved_at"]) if row["approved_at"] else None,
                released_at=datetime.fromisoformat(row["released_at"]) if row["released_at"] else None)
            db.add(batch);db.flush()
        elif batch.template_version!=row["template"]:
            raise ValueError("Pilot artwork conflicts with the existing registry.")
        sale=db.scalar(select(PostcardSale).where(PostcardSale.deed_ref==sale_fields["deed_ref"]))
        if not sale:
            sale=PostcardSale(batch_id=batch.id,price=0,**{**sale_fields,"sold_on":date.fromisoformat(sale_fields["sold_on"])})
            db.add(sale);db.flush()
        elif sale.batch_id!=batch.id or sale.source_url!=sale_fields["source_url"]:
            raise ValueError("Pilot address conflicts with the existing registry.")
        card=db.get(PostcardCard,card_fields["id"])
        if not card:
            card=PostcardCard(sale_id=sale.id,**card_fields)
            db.add(card);db.flush()
        elif card.sale_id!=sale.id or card.token_hash!=card_fields["token_hash"]:
            raise ValueError("Pilot card conflicts with the existing registry.")
        elif card_fields["provider_ref"]:
            if card.provider_ref not in (None,card_fields["provider_ref"]):
                raise ValueError("Lob records conflict.")
            card.provider_ref=card_fields["provider_ref"]
        if row["state"]=="released":
            batch.state="released";batch.released_at=batch.released_at or datetime.fromisoformat(row["released_at"])
        for event in row["events"]:
            postcards.record_event(db,card,event["kind"],event["reference"],occurred_at=datetime.fromisoformat(event["occurred_at"]))
    db.commit()
    return len(rows)


def replay_website_responses(db):
    """Replay attributed legacy CRM form records into the shared Sales ID flow."""
    if not homeowners.routing_enabled() or not postcards.settings.postcard_live_pilot_enabled:
        raise ValueError("Enable the shared consultation and internal pilot services first.")
    touches=db.scalars(select(Touchpoint).where(Touchpoint.system=="website",Touchpoint.location=="homeowner")
                       .order_by(Touchpoint.occurred_at,Touchpoint.id)).all()
    replayed=0
    for touch in touches:
        data=touch.raw or {}
        token=data.get("postcard_reference","")
        card=postcards.find_released_card(db,token)
        if not card or db.get(PostcardBatch,card.sale.batch_id).source_snapshot!=postcards.PILOT_SOURCE:
            continue
        name,email,zipcode=data.get("name","").strip(),data.get("email","").strip().lower(),data.get("zip","")
        preference=data.get("preference","")
        if not name or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+",email) or not re.fullmatch(r"\d{5}",zipcode) or preference not in homeowners.PREFERENCES:
            continue
        intake={key:data.get(key,"") for key in ("scope","address","city","state","preferredDate","preferredWindow","timing")}
        row=homeowners.submit(db,card=card,visit="legacy-form-"+str(touch.id),name=name,email=email,
                             zip_code=zipcode,shopping=(data.get("shopping","")+data.get("shopping_tail",""))[:1000],
                             preference=preference,intake=intake)
        db.commit()
        if not (row.appointment or {}).get("sharedIntake"):
            homeowners.sync_shared_intake(db,row)
            db.commit()
        replayed+=1
    return replayed
