"""Prepare, preflight and submit a deliberately small internal postal pilot.

Addresses and artwork proofs belong in a private directory; no live key is
stored in a manifest. The same hosted database must serve the printed QR URLs.
"""
from datetime import date, datetime, timedelta, timezone
from hashlib import sha256
from pathlib import Path
import json
import re
from urllib.parse import urlencode, urlsplit

import httpx
from sqlalchemy import select, text

from ..config import settings
from ..postcard_models import PostcardBatch, PostcardCard, PostcardEvent, PostcardSale
from ..models import utcnow
from . import postcard_controls, postcard_lob_test, postcards

SOURCE = postcards.PILOT_SOURCE


def digest(value):
    return sha256(value).hexdigest()


def read_manifest(path):
    raw = json.loads(Path(path).read_text())
    pilot = raw.get("pilot", "")
    recipients = raw.get("recipients", [])
    if not re.fullmatch(r"[a-z0-9-]{1,32}", pilot) or not 1 <= len(recipients) <= 3:
        raise ValueError("An internal pilot must contain one to three named recipients.")
    seen = set()
    for row in recipients:
        for key in ("name", "street", "city", "state", "zip", "market"):
            if not isinstance(row.get(key), str) or not row[key].strip() or len(row[key]) > 255:
                raise ValueError("Complete each recipient's mailing details.")
        if not re.fullmatch(r"[0-9]{5}", row["zip"]) or not re.fullmatch(r"[A-Z]{2}", row["state"]):
            raise ValueError("Enter a complete US mailing address.")
        if row["market"] not in postcards.MARKETS:
            raise ValueError("Choose the recipient's showroom.")
        address = tuple(row[key].strip().casefold() for key in ("street", "city", "state", "zip"))
        if address in seen:
            raise ValueError("Remove the duplicate mailing address.")
        seen.add(address)
    return pilot, recipients


def lock(db):
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    else:
        db.execute(text("SELECT pg_advisory_xact_lock(79115801)"))


def reference(pilot, row):
    identity = json.dumps(row, sort_keys=True).encode()
    return pilot + "-" + digest(identity)[:24]


def selected_version(market):
    campaign = postcard_controls.selected_for(market)
    if not campaign:
        raise ValueError("The showroom's approved artwork is unavailable.")
    # The approved v5 revision is pinned for this first postal pilot.
    revision = next((v for v in campaign["versions"] if v["id"] == market.lower() + "-v5"), None)
    if not revision:
        raise ValueError("The approved v5 artwork is unavailable.")
    return revision["id"]


def landing_base():
    return settings.postcard_pilot_public_landing.rstrip("/") + "/" if settings.postcard_pilot_public_landing else settings.base_url


def landing_url(card):
    if settings.postcard_pilot_public_landing:
        return landing_base() + "?" + urlencode({"card":postcards.token_for(card.id)})
    return settings.base_url.rstrip("/") + "/w/" + postcards.token_for(card.id)


def prepare(db, manifest, folder):
    pilot, recipients = read_manifest(manifest)
    folder = Path(folder)
    folder.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock(db)
    existing_batches = db.scalars(select(PostcardBatch).where(PostcardBatch.source_snapshot == SOURCE,
                                         PostcardBatch.campaign_key == pilot)).all()
    if existing_batches:
        existing_refs = set(db.scalars(select(PostcardSale.deed_ref).where(
            PostcardSale.batch_id.in_([batch.id for batch in existing_batches]))).all())
        if existing_refs != {reference(pilot,row) for row in recipients}:
            raise ValueError("The registered pilot has a different recipient list. Use a new pilot ID.")
    records = []
    for index, row in enumerate(recipients, 1):
        ref = reference(pilot, row)
        batch = db.scalar(select(PostcardBatch).where(PostcardBatch.source_snapshot == SOURCE,
                    PostcardBatch.campaign_key == pilot, PostcardBatch.market == row["market"]))
        if not batch:
            batch = PostcardBatch(source_snapshot=SOURCE, campaign_key=pilot, market=row["market"],
                                  closing_month=date.today().replace(day=1),
                                  template_version=selected_version(row["market"]), state="draft")
            db.add(batch)
            db.flush()
        sale = db.scalar(select(PostcardSale).where(PostcardSale.deed_ref == ref))
        if not sale:
            if batch.state != "draft":
                raise ValueError("This pilot already has an approved recipient list. Use a new pilot ID for changes.")
            sale = PostcardSale(batch_id=batch.id, deed_ref=ref, address_key=digest(ref.encode()),
                address=row["street"], city=row["city"], region=row["state"], postal_code=row["zip"],
                sold_on=date.today(), price=0)
            db.add(sale)
            db.flush()
        if sale.batch_id != batch.id:
            raise ValueError("The private manifest does not match the registered pilot.")
        records.append((index,row,batch,sale))
    batches = {batch.id: batch for _,_,batch,_ in records}
    registered = db.scalars(select(PostcardSale).where(PostcardSale.batch_id.in_(batches))).all()
    if len(registered) != len(records):
        raise ValueError("The recipient count differs from the registered pilot.")
    for batch in batches.values():
        postcards.approve_batch(db, batch, None)
    db.flush()
    proof = []
    for index,row,batch,sale in records:
        card = db.scalar(select(PostcardCard).where(PostcardCard.sale_id == sale.id))
        token = postcards.token_for(card.id)
        if postcards.token_hash(token) != card.token_hash:
            raise ValueError("The pilot's QR signing secret has changed.")
        url = landing_url(card)
        if card.provider_ref and sale.source_url and sale.source_url != url:
            raise ValueError("A released postcard cannot change its printed QR destination.")
        sale.source_url = url
        front = postcard_controls.art_for(batch.template_version,"front")
        back = postcard_controls.render_revision(batch.template_version,url)
        (folder / f"card-{index}-front.png").write_bytes(front)
        (folder / f"card-{index}-back.png").write_bytes(back)
        proof.append({"number":index,"reference":sale.deed_ref,"card":card.id,"url":url,
                      "template":batch.template_version,"front":digest(front),"back":digest(back)})
    plan = {"pilot":pilot,"manifest":digest(Path(manifest).read_bytes()),"base":landing_base(),"cards":proof}
    canonical = json.dumps(plan,sort_keys=True).encode()
    (folder / "review.json").write_bytes(canonical)
    db.commit()
    return digest(canonical), len(proof)


def live_key():
    if not settings.postcard_lob_live_key_file:
        raise ValueError("Configure the Lob Live secret in a private file on the mailing server.")
    path = Path(settings.postcard_lob_live_key_file)
    if not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError("The Lob Live key file must be private.")
    key = path.read_text().strip()
    if not re.fullmatch(r"live_[A-Za-z0-9_-]{8,256}", key) or key.startswith("live_pub"):
        raise ValueError("A Lob Live secret key is required.")
    return key


def public_preflight(client, plan):
    base = urlsplit(landing_base())
    if (not settings.postcard_live_pilot_enabled or base.scheme != "https"
            or not base.hostname or base.hostname in ("localhost","127.0.0.1")
            or base.username or base.password):
        raise ValueError("Enable the pilot on the public HTTPS landing service before mailing.")
    if plan["base"] != landing_base():
        raise ValueError("Reprepare the proofs using the deployed public QR address.")
    for card in plan["cards"]:
        if settings.postcard_pilot_public_landing:
            response = client.get(card["url"],headers={"Purpose":"prefetch"},follow_redirects=False)
            if response.status_code != 200 or "homeowner-context" not in response.text or "TXTUR_HOMEOWNER_FALLBACK" not in response.text:
                raise ValueError("The permanent public landing page is not ready.")
            continue
        try:
            response = client.head(card["url"],follow_redirects=False)
        except httpx.RequestError:
            raise ValueError("The public QR destination is unreachable.") from None
        if response.status_code != 204 or response.headers.get("X-TXTUR-Postcard") != "pilot-ready":
            raise ValueError("The public QR destination has not verified its matching pilot record.")
        response = client.get(card["url"],headers={"Purpose":"prefetch"},follow_redirects=False)
        if response.status_code != 200 or 'homeowner-context' not in response.text or '"test": false' not in response.text:
            raise ValueError("The public consultation page is not ready for the pilot.")


def submit(db, manifest, folder, approved_digest, client=None):
    """Submit the reviewed manifest once; an unconfirmed attempt requires reconciliation."""
    pilot, recipients = read_manifest(manifest)
    folder = Path(folder)
    raw = (folder / "review.json").read_bytes()
    if digest(raw) != approved_digest:
        raise ValueError("The artwork approval does not match this proof.")
    plan = json.loads(raw)
    if plan["pilot"] != pilot or plan["manifest"] != digest(Path(manifest).read_bytes()) or len(plan["cards"]) != len(recipients):
        raise ValueError("The mailing manifest changed after proof approval.")
    for record,row in zip(plan["cards"],recipients):
        if record["reference"] != reference(pilot,row):
            raise ValueError("The recipient does not match the reviewed proof.")
        for side in ("front","back"):
            if digest((folder / f"card-{record['number']}-{side}.png").read_bytes()) != record[side]:
                raise ValueError("The reviewed artwork changed.")
    db.rollback()
    client = client or httpx.Client(timeout=60)
    public_preflight(client,plan)
    key = live_key()
    # Verify every registered card before submitting any one of them.
    for record in plan["cards"]:
        card = db.get(PostcardCard,record["card"])
        if not card or card.sale.deed_ref != record["reference"]:
            raise ValueError("The mailing record is not registered on this server.")
        batch = db.get(PostcardBatch,card.sale.batch_id)
        if batch.source_snapshot != SOURCE or batch.campaign_key != pilot or batch.template_version != record["template"]:
            raise ValueError("The mailing record is outside the approved pilot.")
        if record["url"] != landing_url(card):
            raise ValueError("The reviewed QR URL does not match this registered card.")
    db.rollback()
    accepted = 0
    for record,row in zip(plan["cards"],recipients):
        lock(db)
        card = db.get(PostcardCard,record["card"])
        if not card or card.sale.deed_ref != record["reference"] or postcards.token_hash(postcards.token_for(card.id)) != card.token_hash:
            raise ValueError("The mailing record is not registered on this server.")
        batch = db.get(PostcardBatch,card.sale.batch_id)
        if batch.source_snapshot != SOURCE or batch.template_version != record["template"] or batch.campaign_key != pilot:
            raise ValueError("The mailing record is outside the approved pilot.")
        if card.provider_ref:
            accepted += 1
            db.commit()
            continue
        attempt = db.scalar(select(PostcardEvent).where(PostcardEvent.card_id == card.id,
                                                       PostcardEvent.kind == "Lob submission started"))
        if attempt:
            # A prior network failure may already have created the postcard.
            # Query its unique metadata first; Lob retains idempotency keys for 24 hours.
            result = client.get(postcard_lob_test.API,auth=(key,""),
                params={"metadata[txtur_card]":card.id,"limit":2})
            if not result.is_success:
                raise ValueError("Lob could not reconcile the previous pilot request.")
            matches = [item for item in result.json().get("data",[])
                       if item.get("metadata",{}).get("txtur_card") == card.id]
            if len(matches) == 1 and re.fullmatch(r"psc_[A-Za-z0-9_-]+",matches[0].get("id","")):
                card.provider_ref = matches[0]["id"]
                postcards.record_event(db,card,"Accepted by Lob",card.provider_ref)
                db.commit()
                accepted += 1
                continue
            started = attempt.occurred_at
            age = datetime.now(timezone.utc) - (started if started.tzinfo else started.replace(tzinfo=timezone.utc))
            if matches or age < timedelta(minutes=2) or age >= timedelta(hours=23):
                raise ValueError("A previous Lob request needs reconciliation before another submission.")
        else:
            postcards.record_event(db,card,"Lob submission started","pilot-release")
        db.commit()
        data = {"description":f"TXTUR internal postcard pilot {pilot} · {record['number']}",
                "size":"4x6","use_type":"marketing","mail_type":"usps_first_class",
                "metadata[txtur_card]":card.id,"metadata[txtur_pilot]":pilot,
                "to[name]":row["name"],"to[address_line1]":row["street"],"to[address_city]":row["city"],
                "to[address_state]":row["state"],"to[address_zip]":row["zip"],
                "from[name]":"TXTUR","from[address_line1]":postcard_lob_test.SHOWROOMS["Roanoke"][0],
                "from[address_city]":"Roanoke","from[address_state]":"VA",
                "from[address_zip]":postcard_lob_test.SHOWROOMS["Roanoke"][1]}
        with (folder / f"card-{record['number']}-front.png").open("rb") as front, (folder / f"card-{record['number']}-back.png").open("rb") as back:
            try:
                response = client.post(postcard_lob_test.API,auth=(key,""),data=data,files={
                    "front":("front.png",front,"image/png"),"back":("back.png",back,"image/png")},
                    headers={"Idempotency-Key":"txtur-pilot-"+card.id})
            except httpx.RequestError:
                raise ValueError("Lob did not confirm the request. Reconcile the pilot before retrying.") from None
        if not response.is_success:
            raise ValueError(f"Lob did not confirm acceptance (HTTP {response.status_code}). Reconcile the pilot before retrying.")
        result = response.json()
        provider = result.get("id","")
        if not re.fullmatch(r"psc_[A-Za-z0-9_-]+",provider):
            raise ValueError("Lob returned an uncertain response. Reconcile the pilot before retrying.")
        lock(db)
        card.provider_ref = provider
        postcards.record_event(db,card,"Accepted by Lob",provider)
        db.commit()
        accepted += 1
    lock(db)
    batches = db.scalars(select(PostcardBatch).where(PostcardBatch.source_snapshot == SOURCE,
                                                    PostcardBatch.campaign_key == pilot)).all()
    for batch in batches:
        batch.state = "released"
        batch.released_at = batch.released_at or utcnow()
    db.commit()
    return accepted


def refresh_tracking(db, client=None, *, pilot=None):
    query = select(PostcardCard).join(PostcardSale).join(PostcardBatch).where(
        PostcardCard.provider_ref.startswith("psc_"),
        PostcardBatch.source_snapshot.notin_((postcards.PREVIEW_SOURCE, postcards.DRY_RUN_SOURCE)))
    if pilot is not None:
        query = query.where(PostcardBatch.source_snapshot == SOURCE, PostcardBatch.campaign_key == pilot)
    cards = db.scalars(query).all()
    if not cards:
        return 0
    key = live_key()
    states = {"Mailed": "Mailed confirmed", "In Transit": "In Transit", "In Local Area": "In Local Area",
              "Processed for Delivery": "Processed for Delivery", "Delivered": "Delivered", "Returned to Sender": "Returned",
              "Re-routed": "Lob tracking exception"}
    own_client = client is None
    client = client or httpx.Client(timeout=30)
    try:
        for card in cards:
            response = client.get(postcard_lob_test.API + "/" + card.provider_ref, auth=(key, ""))
            response.raise_for_status()
            result = response.json()
            lock(db)
            if result.get("failure_reason"):
                postcards.record_event(db, card, "Lob processing failed", card.provider_ref)
            for event in result.get("tracking_events", []):
                label = states.get(event.get("name"))
                if label:
                    stamp = event.get("time") or event.get("date_created")
                    try:
                        occurred = datetime.fromisoformat(stamp.replace("Z", "+00:00")) if stamp else None
                    except ValueError:
                        occurred = None
                    postcards.record_event(db, card, label, str(event.get("id") or digest(json.dumps(event, sort_keys=True).encode()))[:80], occurred_at=occurred)
            db.commit()
    finally:
        if own_client:
            client.close()
    return len(cards)


def refresh(db, manifest, client=None):
    pilot, _ = read_manifest(manifest)
    return refresh_tracking(db, client, pilot=pilot)
