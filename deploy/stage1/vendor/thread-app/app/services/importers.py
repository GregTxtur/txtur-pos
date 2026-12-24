"""CSV importers for OpenTable and Toast exports.

Exports vary by account and plan, so we auto-detect columns by header aliases and let the
user confirm the mapping on a preview screen before rows are committed.
"""
from __future__ import annotations

import csv
import hashlib
import io
import re
from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from ..config import settings
from ..models import LOB, ImportRun, Touchpoint, User, utcnow
from .contacts import find_or_create_contact, norm_email, norm_phone

# target field -> header aliases (lowercase, punctuation stripped)
FIELDS: dict[str, dict] = {
    "first_name": {"label": "First name", "aliases": ["first name", "firstname", "first", "guest first name"]},
    "last_name": {"label": "Last name", "aliases": ["last name", "lastname", "last", "guest last name", "surname"]},
    "full_name": {"label": "Full name", "aliases": ["name", "guest name", "guest", "customer name", "customer", "diner name"]},
    "email": {"label": "Email", "aliases": ["email", "email address", "e mail", "guest email"]},
    "phone": {"label": "Phone", "aliases": ["phone", "phone number", "mobile", "cell", "guest phone", "telephone"]},
    "date": {"label": "Reservation / visit date", "aliases": ["date", "reservation date", "visit date", "last visit", "last visit date", "order date", "date time", "datetime", "reservation time", "check date", "opened"]},
    "time": {"label": "Time", "aliases": ["time", "reservation time", "seating time"]},
    "party_size": {"label": "Party size", "aliases": ["party size", "party", "covers", "guests", "size", "number of guests", "pax"]},
    "amount": {"label": "Amount / spend", "aliases": ["amount", "total", "check total", "spend", "total spend", "lifetime spend", "net sales", "revenue"]},
    "status": {"label": "Status", "aliases": ["status", "reservation status", "state"]},
    "external_id": {"label": "Reference / confirmation #", "aliases": ["confirmation number", "confirmation", "reservation id", "id", "guest id", "check number", "check id", "order id", "order number"]},
    "email_consent": {"label": "Email opt-in", "aliases": ["email opt in", "opt in", "marketing opt in", "email marketing", "subscribed", "email consent", "marketing"]},
    "visits": {"label": "Visit count", "aliases": ["visits", "reservations", "total visits", "number of visits", "visit count"]},
    "notes": {"label": "Notes", "aliases": ["notes", "guest notes", "special requests", "tags"]},
    "location": {"label": "Location / restaurant", "aliases": ["restaurant", "location", "restaurant name", "venue"]},
}

SYSTEMS = {
    "opentable": {"label": "OpenTable", "lob": LOB.hosp_restaurant, "kind": "reservation"},
    "toast": {"label": "Toast", "lob": LOB.hosp_restaurant, "kind": "visit"},
    "cloudbeds": {"label": "Cloudbeds", "lob": LOB.hosp_hotel, "kind": "stay"},
}


def _norm_header(h: str) -> str:
    return re.sub(r"[^a-z0-9 ]+", " ", (h or "").lower()).strip()


def read_csv(content: bytes) -> tuple[list[str], list[dict]]:
    text = content.decode("utf-8-sig", errors="replace")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text), dialect=dialect)
    headers = reader.fieldnames or []
    rows = [dict(r) for r in reader]
    return headers, rows


def auto_map(headers: list[str]) -> dict[str, str]:
    """target field -> source header, best guess."""
    mapping: dict[str, str] = {}
    normed = {h: _norm_header(h) for h in headers}
    for field, spec in FIELDS.items():
        for alias in spec["aliases"]:
            for h, nh in normed.items():
                if nh == alias and h not in mapping.values():
                    mapping[field] = h
                    break
            if field in mapping:
                break
    return mapping


_DATE_FORMATS = ["%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y-%m-%dT%H:%M:%S", "%Y-%m-%d", "%m/%d/%Y %I:%M %p",
                 "%m/%d/%Y %H:%M", "%m/%d/%Y", "%m/%d/%y %I:%M %p", "%m/%d/%y", "%d-%b-%Y", "%b %d, %Y %I:%M %p",
                 "%b %d, %Y", "%B %d, %Y", "%a, %b %d, %Y", "%m-%d-%Y", "%Y/%m/%d"]
_TIME_FORMATS = ["%I:%M %p", "%H:%M", "%I:%M%p", "%I %p", "%H:%M:%S"]


def parse_datetime(date_s: str | None, time_s: str | None = None) -> datetime | None:
    date_s = (date_s or "").strip()
    time_s = (time_s or "").strip()
    if not date_s:
        return None
    dt = None
    for f in _DATE_FORMATS:
        try:
            dt = datetime.strptime(date_s, f)
            break
        except ValueError:
            continue
    if dt is None:
        return None
    if time_s and dt.hour == 0 and dt.minute == 0:
        for f in _TIME_FORMATS:
            try:
                t = datetime.strptime(time_s.upper(), f)
                dt = dt.replace(hour=t.hour, minute=t.minute)
                break
            except ValueError:
                continue
    from zoneinfo import ZoneInfo
    return dt.replace(tzinfo=ZoneInfo(settings.timezone))


def _truthy(s: str | None) -> bool | None:
    s = (s or "").strip().lower()
    if s in ("yes", "y", "true", "1", "opted in", "opt in", "subscribed"):
        return True
    if s in ("no", "n", "false", "0", "opted out", "opt out", "unsubscribed"):
        return False
    return None


def _split_name(full: str) -> tuple[str, str]:
    full = (full or "").strip()
    if "," in full:
        last, first = [p.strip() for p in full.split(",", 1)]
        return first, last
    parts = full.split()
    if len(parts) == 1:
        return parts[0], ""
    return " ".join(parts[:-1]), parts[-1]


def _amount(s: str | None) -> float | None:
    s = re.sub(r"[^0-9.\-]", "", s or "")
    try:
        return float(s) if s else None
    except ValueError:
        return None


def run_import(db: Session, *, system: str, headers: list[str], rows: list[dict], mapping: dict[str, str],
               filename: str | None, user: User | None, location: str | None = None) -> ImportRun:
    spec = SYSTEMS[system]
    run = ImportRun(system=system, filename=filename, run_by_id=user.id if user else None, rows_read=len(rows))
    db.add(run)
    errors: list[str] = []

    def g(row: dict, field: str) -> str | None:
        h = mapping.get(field)
        return row.get(h) if h else None

    for i, row in enumerate(rows, start=2):
        try:
            first, last = (g(row, "first_name") or "").strip(), (g(row, "last_name") or "").strip()
            if not (first or last) and g(row, "full_name"):
                first, last = _split_name(g(row, "full_name"))
            email, phone = norm_email(g(row, "email")), norm_phone(g(row, "phone"))
            if not (email or phone or (first and last)):
                run.skipped += 1
                continue
            consent = _truthy(g(row, "email_consent"))
            contact, created = find_or_create_contact(
                db, first_name=first, last_name=last, email=email, phone=phone,
                source=f"{spec['label']} import", notes=None)
            if consent is not None and contact.email_consent is None:
                contact.email_consent = consent
            if spec["lob"] == LOB.hosp_restaurant:
                contact.is_restaurant_guest = True
            elif spec["lob"] == LOB.hosp_hotel:
                contact.is_hotel_guest = True
            if created:
                run.contacts_created += 1
            else:
                run.contacts_matched += 1

            when = parse_datetime(g(row, "date"), g(row, "time"))
            if when is None:
                continue  # a guest list without dates still creates/updates contacts
            ext = (g(row, "external_id") or "").strip()
            if not ext:
                # stable synthetic id so re-importing the same file doesn't duplicate touchpoints
                key = f"{system}|{email or phone or (first + last)}|{when.isoformat()}"
                ext = hashlib.sha1(key.encode()).hexdigest()[:20]
            if db.query(Touchpoint.id).filter(Touchpoint.system == system, Touchpoint.external_id == ext).first():
                continue
            ps = re.sub(r"\D", "", g(row, "party_size") or "")
            tp = Touchpoint(contact_id=contact.id, lob=spec["lob"], system=system, kind=spec["kind"], occurred_at=when,
                            location=(g(row, "location") or location or None), party_size=int(ps) if ps else None,
                            amount=_amount(g(row, "amount")), status=(g(row, "status") or "").strip().lower() or None,
                            external_id=ext, raw={k: v for k, v in row.items() if k})
            db.add(tp)
            run.touchpoints_created += 1
            now = utcnow()
            touch = min(when, now)  # a future reservation is a booking, not a touch
            if contact.last_touch_at is None or touch > contact.last_touch_at:
                contact.last_touch_at = touch
        except Exception as e:  # noqa: BLE001
            errors.append(f"Row {i}: {e}")
            if len(errors) > 200:
                errors.append("… further errors suppressed")
                break
    run.errors = errors
    db.commit()
    return run


def upcoming_reservations(db: Session, days: int | None = None) -> list[Touchpoint]:
    days = days or settings.pitch_lookahead_days
    now = utcnow()
    return (db.query(Touchpoint)
            .filter(Touchpoint.kind == "reservation", Touchpoint.occurred_at >= now,
                    Touchpoint.occurred_at <= now + timedelta(days=days))
            .order_by(Touchpoint.occurred_at).all())
