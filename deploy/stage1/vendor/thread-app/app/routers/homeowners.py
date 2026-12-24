"""Local-only homeowner landing and intake endpoints."""
import json
from pathlib import Path
import re
from secrets import token_hex

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, JSONResponse
from itsdangerous import BadSignature, URLSafeTimedSerializer
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..postcard_models import PostcardBatch, PostcardEvent
from ..services import homeowners, postcards

router = APIRouter()
landing = Path(__file__).resolve().parent.parent / "static/homeowner/index.html"
headers = {"Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow"}


def enabled():
    if not settings.homeowner_beta_enabled or not settings.postcards_preview_enabled:
        raise HTTPException(404)
    if settings.homeowner_live_intake_enabled and not homeowners.routing_enabled():
        raise HTTPException(503, "The shared consultation service is unavailable.")


def signer():
    return URLSafeTimedSerializer(settings.secret_key, salt="homeowner-beta")


def context(db, token=""):
    card = postcards.find_released_card(db, token) if token else None
    visit = token_hex(16)
    market = None
    if card:
        postcards.record_event(db, card, "QR visited", visit)
        market = db.get(PostcardBatch, card.sale.batch_id).market
        db.commit()
    ticket = signer().dumps({"card": token if card else "", "visit": visit})
    return {"ticket": ticket, "market": market, "test": not settings.homeowner_live_intake_enabled}


def page(request, db, token=""):
    enabled()
    purpose = (request.headers.get("Sec-Purpose", "") + request.headers.get("Purpose", "")).lower()
    data = context(db, "" if "prefetch" in purpose or "prerender" in purpose else token)
    prefix = request.scope.get('root_path', '').rstrip('/')
    html = landing.read_text().replace('src="/homeowner/', f'src="{prefix}/static/homeowner/').replace(
        'href="/homeowner/', f'href="{prefix}/static/homeowner/')
    html = html.replace('<head>', f'<head><meta name="txtur-api-root" content="{prefix}">', 1)
    html = html.replace('href="/" data-home', f'href="{settings.homeowner_site_url}" data-home')
    html = html.replace('<script type="application/json" id="homeowner-context"></script>',
                        '<script type="application/json" id="homeowner-context">' +
                        json.dumps(data).replace("<", "\\u003c") + '</script>')
    return HTMLResponse(html, headers=headers)


@router.get("/homeowner", include_in_schema=False)
def direct_page(request: Request, db: Session = Depends(get_db)):
    return page(request, db)


@router.get("/api/homeowner/context")
def get_context(card: str = "", db: Session = Depends(get_db)):
    enabled()
    return JSONResponse(context(db, card), headers=headers)


class Intake(BaseModel):
    ticket: str = Field(max_length=600)
    name: str = Field(max_length=100)
    email: str = Field(max_length=255)
    zip: str = Field(max_length=10)
    shopping: str = Field(default="",max_length=1000)
    scope: str = Field(default="",max_length=20)
    address: str = Field(default="",max_length=255)
    city: str = Field(default="",max_length=100)
    state: str = Field(default="",max_length=40)
    preferredDate: str = Field(default="",max_length=10)
    preferredWindow: str = Field(default="",max_length=20)
    timing: str = Field(default="",max_length=20)
    preference: str = Field(max_length=20)


@router.post("/api/homeowner/request")
def request_consultation(data: Intake, db: Session = Depends(get_db)):
    enabled()
    name, email, zip_code, shopping = (data.name.strip(), data.email.strip().lower(),
                                      data.zip.strip(), data.shopping.strip())
    if not name or not re.fullmatch(r"[0-9]{5}", zip_code) or data.preference not in homeowners.PREFERENCES:
        raise HTTPException(400, "Please enter your name, email, ZIP and consultation type.")
    if data.scope not in {"", "single_piece", "one_room", "several_rooms", "entire_home", "exploring"} or data.preferredWindow not in {"", "Morning", "Afternoon", "Evening", "Flexible"}:
        raise HTTPException(400,"Choose a valid project scope and preferred window.")
    if data.preference == "In-home" and not all((data.address.strip(), data.city.strip(), data.state.strip())):
        raise HTTPException(400,"Enter the address for your in-home consultation.")
    if data.preferredDate:
        from datetime import date
        try:
            if date.fromisoformat(data.preferredDate) < date.today(): raise ValueError
        except ValueError: raise HTTPException(400,"Choose a future preferred day.") from None
    if settings.homeowner_live_intake_enabled:
        if not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+",email):raise HTTPException(400,"Enter a valid email address.")
    elif not postcards.PREVIEW_EMAIL.fullmatch(email):
        raise HTTPException(400, "This is a beta test. Use a fictional email ending in .invalid.")
    try:
        info = signer().loads(data.ticket, max_age=7200)
    except BadSignature:
        raise HTTPException(400, "Refresh the page to continue your request.") from None
    try:
        homeowners.lock_intake(db, email)
        card = postcards.find_released_card(db, info["card"], lock=True) if info["card"] else None
        if info["card"] and (not card or not db.scalar(select(PostcardEvent.id).where(
                PostcardEvent.card_id == card.id, PostcardEvent.kind == "QR visited",
                PostcardEvent.reference == info["visit"]))):
            raise HTTPException(400, "Reopen the postcard link to continue.")
        row = homeowners.submit(db, card=card, visit=info["visit"] if card else None,
                                name=name, email=email, zip_code=zip_code, shopping=shopping,
                                preference=data.preference, intake={"scope":data.scope,"address":data.address,"city":data.city,"state":data.state,"preferredDate":data.preferredDate if data.timing=="preferred" else "","preferredWindow":data.preferredWindow if data.timing=="preferred" else ""})
        db.commit()
        try:
            homeowners.sync_shared_intake(db, row)
            db.commit()
        except (ValueError, OSError):
            db.rollback()
            raise HTTPException(503,"Your request is saved; routing is temporarily unavailable. Try again to finish.") from None
        return JSONResponse({"saved": True, "market": row.market, "preference": row.preference},
                            headers=headers)
    except (IntegrityError, SQLAlchemyError):
        db.rollback()
        raise HTTPException(503, "Your request could not be saved. Please try again.") from None
