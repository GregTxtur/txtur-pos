"""Local postcard data service used by the current Thread workspace."""
import asyncio
from contextlib import asynccontextmanager
import logging
from collections import defaultdict
from datetime import date
from pathlib import Path
from secrets import compare_digest
from typing import Literal
from uuid import UUID

import httpx
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, StrictInt
from sqlalchemy import select, text
from sqlalchemy.exc import IntegrityError

from .config import settings
from . import delivery_sandbox
from .db import SessionLocal
from .models import Deal, User, utcnow
from .postcard_models import HomeownerRequest, PostcardBatch, PostcardCard, PostcardEvent, PostcardIntake, PostcardResponse, PostcardSale
from .routers.postcards import locked_batch, postal_events, preview_enabled, public
from .routers import homeowners as homeowner_routes
from .services import homeowners, postcard_dry_run, postcard_lob_test, postcard_controls, postcard_pilot, postcards

async def _delivery_catchup_loop():
    while True:
        await asyncio.sleep(60)
        try:
            await asyncio.to_thread(delivery_sandbox.catch_up_if_ready)
        except Exception:
            logging.getLogger(__name__).warning('Delivery sandbox catch-up could not start.')


tracking_status = {"lastChecked": None, "error": False}
tracking_lock = asyncio.Lock()


def _refresh_tracking():
    if not settings.postcard_lob_live_key_file:
        return
    try:
        with SessionLocal() as db:
            postcard_pilot.refresh_tracking(db)
        tracking_status.update(lastChecked=utcnow().isoformat(), error=False)
    except Exception:
        tracking_status["error"] = True
        logging.getLogger(__name__).warning("Lob tracking refresh failed; saved events retained.")


async def _postcard_tracking_loop():
    while True:
        async with tracking_lock:
            await asyncio.to_thread(_refresh_tracking)
        await asyncio.sleep(900)


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(_delivery_catchup_loop())
    tracking_task = asyncio.create_task(_postcard_tracking_loop())
    try:
        yield
    finally:
        for running in (task, tracking_task):
            running.cancel()
        await asyncio.gather(task, tracking_task, return_exceptions=True)


app = FastAPI(title="Thread postcard preview", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=["null", "http://127.0.0.1:60445", "http://127.0.0.1:60447",
                   "http://localhost:60445", "http://localhost:60447"], allow_methods=["GET", "POST"],
                   allow_headers=["Content-Type", "X-TXTUR-Sales"])
app.mount("/static", StaticFiles(directory=Path(__file__).parent / "static"), name="static")
app.include_router(public)
app.include_router(homeowner_routes.router)
OUTLOOK_PORTS = {60465, 60473, 60474, 60475, 60476, 60477}


class CampaignRequest(BaseModel):
    browser: UUID
    outlookPort: int
    action: Literal["status", "list", "seed", "approve", "release", "postal", "scheduleBatch",
                    "checkReports", "checkOwnReports", "approveDryRun", "approveProof", "downloadDryRun", "archiveTest", "restoreTest",
                    "prepareLobTest", "submitLobTest", "downloadLobTest", "homeownerList", "homeownerReview",
                    "homeownerAppointment", "saveCampaignControl", "downloadCampaignArt", "downloadCampaignPreview", "submitCampaignProof", "deliverySandbox", "reconnectSettings", "saveReconnectSettings"]
    batch: int | None = None
    card: str | None = None
    event: Literal["movement", "returned"] | None = None
    month: date | None = None
    scheduledOn: date | None = None
    requestId: str | None = None
    showroom: str | None = None
    appointment: dict | None = None
    control: dict | None = None
    delivery_action: str | None = None
    delivery_scenario: str | None = None
    reconnect_months: StrictInt | None = None
    account: str | None = None  # set by hosted Thread from the visitor's Microsoft sign-in


@app.post('/airtable-delivery-sandbox/webhook', status_code=204)
async def airtable_delivery_notification(request: Request, background: BackgroundTasks):
    # This endpoint exists only on the local preview service; an HTTPS sandbox
    # receiver must be provisioned explicitly before registering a real webhook.
    body = await request.body()
    if len(body) > 8192 or not delivery_sandbox.authenticate_webhook(body, request.headers.get('X-Airtable-Content-MAC', '')):
        raise HTTPException(403, 'Invalid sandbox webhook notification.')
    background.add_task(delivery_sandbox.catch_up_if_ready, 'Airtable webhook')
    return Response(status_code=204)



def outlook_request(data, action, *, timeout=5, **fields):
    url = f"http://127.0.0.1:{data.outlookPort}/mail"
    headers = {"Origin": "null", "X-TXTUR-Sales": settings.postcard_thread_token}
    if settings.postcard_thread_url:
        if not data.account:
            raise HTTPException(403, "Open Campaigns from Thread.")
        url = settings.postcard_thread_url.rstrip("/") + "/mail"
        headers = {"Origin": settings.postcard_thread_origin, "X-Auth-Request-Email": data.account}
    try:
        response = httpx.post(url,
                              headers=headers,
                              json={"action": action, "browser": str(data.browser), **fields},
                              timeout=timeout, trust_env=False)
        body = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Reconnect Microsoft in Thread to open Campaigns.") from exc
    if not response.is_success:
        raise HTTPException(409, body.get("error") or "Outlook could not read the reports folder.")
    return body


def postcard_identity(request: Request, data: CampaignRequest, include_account=False):
    if (request.headers.get("Origin") != "null" or not settings.postcard_thread_token or
            not compare_digest(request.headers.get("X-TXTUR-Sales", ""), settings.postcard_thread_token) or
            data.outlookPort not in OUTLOOK_PORTS):
        raise HTTPException(403, "Open Campaigns from the local Thread workspace.")
    account = outlook_request(data, "status")
    address = str(account.get("address") or data.account or "").strip().casefold()
    admins = {email.strip().casefold() for email in settings.postcard_thread_admins.split(",") if email.strip()}
    if not address:
        raise HTTPException(403, "Reconnect Microsoft to continue.")
    identity=(address, bool(account.get('centralAdmin')) if account.get('managed') else address in admins, bool(account.get("campaignReports")))
    return (*identity, account) if include_account else identity


def postcard_admin(request: Request, data: CampaignRequest) -> str:
    address, is_admin, ready = postcard_identity(request, data)
    if not is_admin:
        raise HTTPException(403, "This Microsoft account does not have Campaigns access.")
    return address, ready


def lock_campaign_writes(db):
    if db.get_bind().dialect.name == "sqlite":
        db.execute(text("BEGIN IMMEDIATE"))
    elif db.get_bind().dialect.name == "postgresql":
        db.execute(text("SELECT pg_advisory_xact_lock(607411083)"))


TEST_SOURCES = (postcards.PREVIEW_SOURCE, postcards.DRY_RUN_SOURCE)
MAILED = "Mailed confirmed"
ACCEPTED = "Accepted by Lob"


def list_campaigns(db, address="", mail_ready=False):
    query = select(PostcardBatch).order_by(PostcardBatch.closing_month.desc(), PostcardBatch.market)
    if not settings.postcard_dry_run_enabled:
        query = query.where(PostcardBatch.source_snapshot != postcards.DRY_RUN_SOURCE)
    batches = db.scalars(query).all()
    rows = defaultdict(list)
    sales_cards = db.execute(select(PostcardSale, PostcardCard).outerjoin(PostcardCard)
                             .where(PostcardSale.batch_id.in_([batch.id for batch in batches]))
                             .order_by(PostcardSale.id)).all()
    card_ids = [card.id for _, card in sales_cards if card]
    events, responses = defaultdict(list), defaultdict(list)
    for event in db.scalars(select(PostcardEvent).where(PostcardEvent.card_id.in_(card_ids))
                            .order_by(PostcardEvent.occurred_at, PostcardEvent.id)):
        events[event.card_id].append({"kind": event.kind, "at": event.occurred_at.isoformat()})
    for response, outcome in db.execute(select(PostcardResponse, Deal.outcome).outerjoin(Deal, Deal.id == PostcardResponse.deal_id)
                               .where(PostcardResponse.card_id.in_(card_ids)).order_by(PostcardResponse.created_at, PostcardResponse.id)):
        responses[response.card_id].append({"state": response.state, "market": response.market,
                                           "at": response.created_at.isoformat(), "contactId": response.contact_id,
                                           "wantsHelp": response.wants_help, "dealId": response.deal_id, "won": outcome == "won"})
    batches_by_id = {batch.id: batch for batch in batches}
    for sale, card in sales_cards:
        batch = batches_by_id[sale.batch_id]
        test = batch.source_snapshot in TEST_SOURCES
        card_events = events[card.id] if card else []
        mailed = next((event["at"] for event in card_events if event["kind"] == MAILED), None)
        accepted = next((event["at"] for event in card_events if event["kind"] == ACCEPTED), None)
        postal_scan = next((event["at"] for event in card_events if event["kind"] in {"In Transit", "In Local Area", "Processed for Delivery", "Delivered", "Returned"}), None)
        can_proof = card and (test or batch.source_snapshot == postcards.PILOT_SOURCE) and batch.state in {"approved", "released"}
        rows[sale.batch_id].append({
            "address": ", ".join(part for part in (sale.address, sale.unit, sale.city) if part),
            "saleDate": sale.sold_on.isoformat(), "saleReference": sale.deed_ref,
            "hold": sale.hold_reason, "approved": bool(card), "sentAt": None if test else mailed or postal_scan,
            "sentEvidence": None if test else "Mailed confirmed" if mailed else "USPS scan confirmed" if postal_scan else None,
            "acceptedAt": None if test else accepted,
            "id": card.id if card else None, "events": card_events,
            "lobTest": postcard_lob_test.status_for(card.id) if card and batch.source_snapshot == postcards.PREVIEW_SOURCE else {},
            "responses": responses[card.id] if card else [],
            "url": (sale.source_url if batch.source_snapshot == postcards.PILOT_SOURCE and sale.source_url else settings.base_url.rstrip("/") + "/w/" + postcards.token_for(card.id)) if can_proof else "",
        })
    data = {"batches": [{"id": batch.id, "market": batch.market, "month": batch.closing_month.isoformat(),
                         "dryRun": batch.source_snapshot == postcards.DRY_RUN_SOURCE,
                         "pilot": batch.source_snapshot == postcards.PILOT_SOURCE,
                         "test": batch.source_snapshot in TEST_SOURCES,
                         "archived": batch.archived_at is not None,
                         "state": batch.state, "scheduledOn": batch.scheduled_on.isoformat() if batch.scheduled_on else None, "template": batch.template_version, "campaignKey": batch.campaign_key, "cards": rows[batch.id]}
                        for batch in batches]}
    data["controls"] = postcard_controls.listing()
    data["tracking"] = dict(tracking_status) if settings.postcard_lob_live_key_file else None
    if settings.postcard_dry_run_enabled:
        entries = db.scalars(select(PostcardIntake).order_by(PostcardIntake.id.desc()).limit(50)).all()
        data["intake"] = {
            "mailbox": settings.postcard_intake_mailbox, "folder": settings.postcard_intake_folder,
            "approvedSenders": settings.postcard_intake_senders.split(",") if settings.postcard_intake_senders else [],
            "canCheck": address.endswith("@txtur.com") and mail_ready,
            "headers": ",".join(postcard_dry_run.HEADERS),
            "entries": [{"filename": e.filename, "outcome": e.outcome, "accepted": e.accepted, "held": e.held,
                         "rejected": e.rejected, "issues": e.issues, "copies": len(e.messages),
                         "received": e.received_at.isoformat()} for e in entries],
        }
    return data


@app.post("/thread-campaigns")
def thread_campaigns(request: Request, data: CampaignRequest):
    preview_enabled()
    if data.action in {"homeownerList", "homeownerReview", "homeownerAppointment"}:
        return homeowner_staff_action(request, data)
    if data.action == "checkOwnReports":
        address, _, mail_ready = postcard_identity(request, data)
        if not settings.postcard_dry_run_enabled or not address.endswith("@txtur.com") or not mail_ready:
            raise HTTPException(403, "Connect a TXTUR Outlook account to check its reports.")
        with SessionLocal() as db:
            try:
                import_mail_reports(db, data)
                db.commit()
            except (ValueError, IntegrityError) as exc:
                db.rollback()
                raise HTTPException(409, "Campaign Reports could not be checked. Try again later.") from exc
        return {"checked": True}
    if data.action == "reconnectSettings":
        address, is_admin, _ = postcard_identity(request, data)
        if not address.endswith('@txtur.com'):
            raise HTTPException(403, 'Connect a TXTUR work account.')
        return {**delivery_sandbox.reconnect_settings(), 'canEdit': is_admin}
    if data.action == "saveReconnectSettings":
        address, _ = postcard_admin(request, data)
        try:
            if data.reconnect_months is None:
                raise ValueError('Choose a Reconnect interval.')
            return {**delivery_sandbox.reconnect_settings(data.reconnect_months, address), 'canEdit': True}
        except ValueError as exc:
            raise HTTPException(422, str(exc)) from exc
    address, mail_ready = postcard_admin(request, data)
    if data.action == "deliverySandbox":
        try:
            return delivery_sandbox.action(data.delivery_action, data.delivery_scenario)
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        except Exception as exc:
            raise HTTPException(503, "Delivery sandbox could not complete this request. Check sync status.") from exc
    if data.action == "status":
        return {"allowed": True}
    with SessionLocal() as db:
        try:
            if data.action in {"checkReports", "approveDryRun", "downloadDryRun"} and not settings.postcard_dry_run_enabled:
                raise HTTPException(404)
            if data.action == "downloadCampaignPreview":
                fields = data.control or {}
                return Response(postcard_controls.render_revision(fields.get("version"), "https://example.invalid/thread-postcard-proof"), media_type="image/png", headers={"Cache-Control": "no-store"})
            if data.action == "downloadCampaignArt":
                fields = data.control or {}
                return Response(postcard_controls.art_for(fields.get("version"), fields.get("side")), media_type="image/png", headers={"Cache-Control": "no-store"})
            if data.action == "submitCampaignProof":
                lock_campaign_writes(db)
                fields = data.control or {}
                postcard_controls.submit_test_revision(db, fields.get("id"), fields.get("version"))
                db.commit()
                return list_campaigns(db, address, mail_ready)
            if data.action == "saveCampaignControl":
                lock_campaign_writes(db)
                postcard_controls.save(data.control or {})
                db.commit()
                return list_campaigns(db, address, mail_ready)
            if data.action == "downloadLobTest":
                return Response(postcard_lob_test.proof_zip(db), media_type="application/zip", headers={
                    "Cache-Control": "no-store",
                    "Content-Disposition": 'attachment; filename="Thread_Lob_TEST_Artwork.zip"',
                })
            if data.action == "downloadDryRun":
                if not data.month or data.month.day != 1:
                    raise HTTPException(400, "Choose a closing month.")
                bundle = postcard_dry_run.printer_zip(db, data.month)
                return Response(bundle, media_type="application/zip", headers={
                    "Cache-Control": "no-store",
                    "Content-Disposition": f'attachment; filename="Thread_Postcards_{data.month:%Y-%m}_TEST_ONLY.zip"',
                })
            if data.action == "checkReports":
                if not address.endswith("@txtur.com") or not mail_ready:
                    raise HTTPException(409, "Connect a TXTUR mailbox to the updated Outlook service.")
                import_mail_reports(db, data)
            elif data.action != "list":
                lock_campaign_writes(db)
            if data.action == "prepareLobTest":
                for batch, _, _ in postcard_lob_test.fixtures(db):
                    postcards.approve_batch(db, batch, campaign_user(db, address).id)
                db.flush()
                postcard_lob_test.prepare(db)
            elif data.action == "submitLobTest":
                postcard_lob_test.submit(db)
            if data.action in {"approveDryRun", "approveProof"}:
                if not data.month or data.month.day != 1:
                    raise HTTPException(400, "Choose a closing month.")
                batches = db.scalars(select(PostcardBatch).where(
                    PostcardBatch.closing_month == data.month,
                    PostcardBatch.source_snapshot == (
                        postcards.DRY_RUN_SOURCE if data.action == "approveDryRun" else postcards.PREVIEW_SOURCE
                    ),
                ).order_by(PostcardBatch.id).with_for_update()).all()
                if not batches:
                    raise HTTPException(404, "No test batch exists for that month.")
                for batch in batches:
                    postcards.approve_batch(db, batch, campaign_user(db, address).id)
            if data.action in {"archiveTest", "restoreTest"}:
                if not data.month or data.month.day != 1:
                    raise HTTPException(400, "Choose a closing month.")
                archive = data.action == "archiveTest"
                batches = db.scalars(select(PostcardBatch).where(
                    PostcardBatch.closing_month == data.month,
                    PostcardBatch.source_snapshot.in_(TEST_SOURCES),
                ).order_by(PostcardBatch.id).with_for_update()).all()
                if not batches:
                    raise HTTPException(404, "No test batch exists for that month.")
                for batch in batches:
                    if archive and not batch.archived_at:
                        batch.archived_at = utcnow()
                    elif not archive:
                        batch.archived_at = None
            if data.action == "seed":
                postcards.seed_preview(db)
            elif data.action in {"approve", "release"}:
                batch = locked_batch(db, data.batch)
                if data.action == "approve":
                    postcards.approve_batch(db, batch, campaign_user(db, address).id)
                else:
                    postcards.simulate_release(db, batch)
            elif data.action == "scheduleBatch":
                batch = db.get(PostcardBatch, data.batch)
                if not batch or batch.archived_at or batch.state not in {"approved", "draft"} or batch.source_snapshot in TEST_SOURCES:
                    raise ValueError("Choose an upcoming live batch.")
                batch.scheduled_on = data.scheduledOn
            elif data.action == "postal":
                card = db.scalar(select(PostcardCard).where(PostcardCard.id == data.card).with_for_update())
                if not card or not (card.provider_ref or "").startswith("sim-") or not data.event:
                    raise HTTPException(404, "Choose a released test postcard.")
                postcards.record_event(db, card, postal_events[data.event], data.event)
            db.commit()
        except ValueError as exc:
            raise HTTPException(409, str(exc)) from exc
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "The campaign was updated. Reload it before retrying.") from exc
        return list_campaigns(db, address, mail_ready)


def import_mail_reports(db, data):
    recent = db.scalars(select(PostcardIntake).order_by(PostcardIntake.id.desc()).limit(50)).all()
    seen = [ref for entry in recent for ref in reversed(entry.messages)][:100]
    result = outlook_request(data, "campaignReports", timeout=65, seen=seen)
    db.rollback()
    lock_campaign_writes(db)
    for message in result["reports"]:
        postcard_dry_run.import_report(db, message)


def campaign_user(db, address):
    user = db.scalar(select(User).where(User.email == address))
    if not user:
        user = User(email=address, display_name="Thread Campaigns administrator")
        db.add(user)
        db.flush()
    return user


def homeowner_staff_action(request, data):
    homeowner_routes.enabled()
    address, admin, _, account = postcard_identity(request, data, include_account=True)
    central=account.get("managed") is True
    if central:
        members=account.get("staffDirectory",[])
        staff_member=next((member for member in members if member.get("email")==address),None)
        roster={member['email']:member['name'] for member in members if member.get('role') in {'Sales','Management'}}
        markets={member['name']:member['market'] for member in members if member.get('role') in {'Sales','Management'}}
        market=staff_member.get('market') if staff_member else None
    else:
        roster=homeowners.staff_roster();markets=homeowners.REP_MARKETS
        market=markets.get(roster.get(address))
    if not admin and not market:
        raise HTTPException(403, "This account has no assigned showroom.")
    with SessionLocal() as db:
        if data.action != "homeownerList":
            lock_campaign_writes(db)
            row = db.get(HomeownerRequest, data.requestId)
            if not row or (not admin and ((central and row.state != "Showroom lead") or (not central and row.market != market))):
                raise HTTPException(404, "Consultation request is unavailable.")
            try:
                if data.action == "homeownerReview":
                    if not admin or row.state != "Review ZIP routing" or data.showroom not in homeowners.MARKETS:
                        raise ValueError("Only a routing review can be assigned here.")
                    row.market = data.showroom
                    homeowners.route_request(db, row)
                    homeowners.sync_campaign_response(db, row)
                else:
                    from .services.homeowner_booking import appointment_action
                    result = appointment_action(row, data.appointment or {}, address, roster,
                                                lambda action, **fields: outlook_request(data, action, timeout=45, **fields),markets=markets)
                    if result is not None:
                        return result
                db.commit()
            except ValueError as exc:
                db.rollback()
                raise HTTPException(409, str(exc)) from exc
        query = select(HomeownerRequest).order_by(HomeownerRequest.created_at.desc())
        if not admin and not central:
            query = query.where(HomeownerRequest.market == market)
        rows=list(db.scalars(query))
        try:
            homeowners.refresh_shared_intakes(db,rows)
            db.commit()
        except ValueError:
            db.rollback()
        rows=[row for row in rows if row.state!='Review shared allocation' and (admin or not central or row.state=='Showroom lead') and (not (row.appointment or {}).get('sharedIntake') or admin or central or (row.appointment or {}).get('sharedAssignee')==address)]
        return {"requests": [homeowners.staff_record(db, row) for row in rows],
                "admin": admin, "market": market,
                "staff": [{"name": name, "market": markets[name]} for name in sorted(set(roster.values()))],
                "calendarTestEnabled": settings.homeowner_calendar_test_enabled}
