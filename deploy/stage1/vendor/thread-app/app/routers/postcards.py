from __future__ import annotations

from collections import defaultdict
from datetime import timedelta
from secrets import compare_digest, token_hex

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse, Response
from itsdangerous import BadSignature, URLSafeTimedSerializer
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import require_role
from ..models import User, utcnow
from ..postcard_models import PostcardBatch, PostcardCard, PostcardEvent, PostcardResponse, PostcardSale
from ..services import postcards
from ..templating import templates


def preview_enabled():
    if not settings.postcards_preview_enabled:
        raise HTTPException(404)


router = APIRouter(dependencies=[Depends(preview_enabled)])
public = APIRouter(dependencies=[Depends(preview_enabled)])
admin = APIRouter(prefix="/admin/campaigns", dependencies=[Depends(require_role("admin"))])
visit_signature = URLSafeTimedSerializer(settings.secret_key, salt="postcard-preview-visit")
private_headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow"}
postal_events = {"movement": "Simulated postal movement", "returned": "Simulated return"}


def verify_admin_form(request: Request, csrf: str):
    expected = request.session.get("postcard_csrf")
    if not expected or not compare_digest(expected, csrf):
        raise HTTPException(403)


def locked_batch(db: Session, batch_id: int) -> PostcardBatch:
    batch = db.scalar(select(PostcardBatch).where(PostcardBatch.id == batch_id,
                       PostcardBatch.source_snapshot == postcards.PREVIEW_SOURCE).with_for_update())
    if not batch:
        raise HTTPException(404)
    return batch


@admin.get("", name="postcard_campaigns")
def campaigns(request: Request, user: User = Depends(require_role("admin")), db: Session = Depends(get_db)):
    csrf = request.session.setdefault("postcard_csrf", token_hex(32))
    batches = db.scalars(select(PostcardBatch).where(PostcardBatch.source_snapshot == postcards.PREVIEW_SOURCE)
                        .order_by(PostcardBatch.closing_month.desc(), PostcardBatch.market)).all()
    sales, events, responses = defaultdict(list), defaultdict(list), defaultdict(list)
    cards = {}
    for sale, card in db.execute(select(PostcardSale, PostcardCard).outerjoin(PostcardCard)
                                 .where(PostcardSale.batch_id.in_([batch.id for batch in batches]))
                                 .order_by(PostcardSale.id)):
        sales[sale.batch_id].append(sale)
        if card:
            cards[sale.id] = card
    card_ids = [card.id for card in cards.values()]
    for event in db.scalars(select(PostcardEvent).where(PostcardEvent.card_id.in_(card_ids))
                            .order_by(PostcardEvent.occurred_at, PostcardEvent.id)):
        events[event.card_id].append(event)
    for response in db.scalars(select(PostcardResponse).where(PostcardResponse.card_id.in_(card_ids))
                               .order_by(PostcardResponse.created_at)):
        responses[response.card_id].append(response)
    links = {card.id: settings.base_url.rstrip("/") + "/w/" + postcards.token_for(card.id)
             for card in cards.values() if card.provider_ref}
    return templates.TemplateResponse(request, "postcard_campaigns.html", {
        "user": user, "csrf": csrf, "batches": batches, "sales": sales, "cards": cards,
        "events": events, "responses": responses, "links": links, "postal_events": postal_events,
    }, headers=private_headers)


@admin.post("/seed", name="postcard_preview_seed")
def seed(request: Request, csrf: str = Form(...), db: Session = Depends(get_db)):
    verify_admin_form(request, csrf)
    try:
        postcards.seed_preview(db)
        db.commit()
    except IntegrityError:
        db.rollback()
        if not db.scalar(select(PostcardBatch.id).where(PostcardBatch.source_snapshot == postcards.PREVIEW_SOURCE)):
            raise
    return RedirectResponse(request.url_for("postcard_campaigns"), status_code=303)


@admin.post("/{batch_id}/advance", name="postcard_batch_advance")
def advance(request: Request, batch_id: int, action: str = Form(...), csrf: str = Form(...),
            user: User = Depends(require_role("admin")), db: Session = Depends(get_db)):
    verify_admin_form(request, csrf)
    batch = locked_batch(db, batch_id)
    try:
        if action == "approve":
            postcards.approve_batch(db, batch, user.id)
        elif action == "release":
            postcards.simulate_release(db, batch)
        else:
            raise HTTPException(400, "Unknown preview action.")
        db.commit()
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc
    return RedirectResponse(request.url_for("postcard_campaigns"), status_code=303)


@admin.post("/cards/{card_id}/postal", name="postcard_preview_postal")
def simulate_postal(request: Request, card_id: str, status: str = Form(...), csrf: str = Form(...),
                    db: Session = Depends(get_db)):
    verify_admin_form(request, csrf)
    card = db.scalar(select(PostcardCard).where(PostcardCard.id == card_id).with_for_update())
    if not card or not (card.provider_ref or "").startswith("sim-"):
        raise HTTPException(404)
    if status not in postal_events:
        raise HTTPException(400)
    postcards.record_event(db, card, postal_events[status], status)
    db.commit()
    return RedirectResponse(request.url_for("postcard_campaigns"), status_code=303)


def welcome_page(request: Request, *, card=None, ticket="", market="", submitted=False, error="", status_code=200):
    return templates.TemplateResponse(request, "postcard_welcome.html", {
        "token": request.path_params["token"] if card else "", "market": market,
        "markets": postcards.MARKETS, "ticket": ticket, "submitted": submitted, "error": error,
    }, headers=private_headers, status_code=status_code)


@public.head("/w/{token}", include_in_schema=False)
def pilot_check(token: str, db: Session = Depends(get_db)):
    from ..services import homeowners
    if not (settings.postcard_live_pilot_enabled and settings.homeowner_beta_enabled
            and settings.homeowner_live_intake_enabled and homeowners.routing_enabled()):
        raise HTTPException(404)
    card = postcards.find_released_card(db, token)
    if not card or db.get(PostcardBatch, card.sale.batch_id).source_snapshot != postcards.PILOT_SOURCE:
        raise HTTPException(404)
    try:
        homeowners.shared_request({"action": "consultationStatus", "ids": []})
    except ValueError:
        raise HTTPException(503, "Consultation routing is unavailable.") from None
    return Response(status_code=204, headers={**private_headers, "X-TXTUR-Postcard": "pilot-ready"})


@public.get("/w/{token}", name="postcard_welcome")
def welcome(request: Request, token: str, db: Session = Depends(get_db)):
    if settings.homeowner_beta_enabled:
        from .homeowners import page
        return page(request, db, token)
    card = postcards.find_released_card(db, token)
    purpose = (request.headers.get("Sec-Purpose", "") + " " + request.headers.get("Purpose", "")).lower()
    if not card or "prefetch" in purpose or "prerender" in purpose:
        return welcome_page(request)
    visit = token_hex(16)
    postcards.record_event(db, card, "QR visited", visit)
    market = db.get(PostcardBatch, card.sale.batch_id).market
    db.commit()
    return welcome_page(request, card=card, market=market, ticket=visit_signature.dumps([card.id, visit]))


@public.post("/w/{token}", name="postcard_respond")
def respond(request: Request, token: str, ticket: str = Form(max_length=300),
            email: str = Form(max_length=255), name: str = Form(default="", max_length=100),
            market: str = Form(default="", max_length=20), wants_help: bool = Form(False),
            db: Session = Depends(get_db)):
    card = postcards.find_released_card(db, token, lock=True)
    try:
        card_id, visit = visit_signature.loads(ticket, max_age=3600)
    except BadSignature:
        return welcome_page(request, error="Open the postcard link again to continue.", status_code=400)
    if not card or card_id != card.id or not db.scalar(select(PostcardEvent.id).where(
        PostcardEvent.card_id == card.id, PostcardEvent.kind == "QR visited", PostcardEvent.reference == visit,
    )):
        return welcome_page(request, error="Open the postcard link again to continue.", status_code=400)
    showroom = market or db.get(PostcardBatch, card.sale.batch_id).market
    email = email.strip().lower()
    if showroom not in postcards.MARKETS or not postcards.PREVIEW_EMAIL.fullmatch(email):
        return welcome_page(request, card=card, ticket=ticket, market=showroom, status_code=400,
                            error="Use a fictional address such as guest@example.invalid and select a showroom.")
    count = db.scalar(select(func.count(PostcardResponse.id)).where(
        PostcardResponse.card_id == card.id, PostcardResponse.created_at >= utcnow() - timedelta(hours=1)))
    if count >= 30:
        return welcome_page(request, error="This test card has reached its submission limit. Try again later.", status_code=429)
    postcards.route_response(db, card, visit=visit, email=email, name=name.strip(),
                             market=showroom, wants_help=wants_help)
    db.commit()
    return welcome_page(request, submitted=True)


router.include_router(admin)
router.include_router(public)
