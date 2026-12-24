import csv
from io import StringIO

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse, Response
from sqlalchemy import func, or_
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import require_role
from ..models import Contact, LOB, Touchpoint, User
from ..templating import local, templates
from ..services.contacts import fmt_phone

router = APIRouter(prefix="/bistro")
bistro_user = require_role("bistro_richmond")
TABS = {
    "overview": "Overview",
    "events": "Event inquiries",
    "reservations": "Reservations",
    "sales": "Toast activity",
    "guests": "Guests",
}
STATUSES = {"new": "New", "in_progress": "In progress", "booked": "Booked", "closed": "Closed"}
LOCATIONS = {
    "richmond": ("richmond", "stock richmond", "stock rva", "rva"),
    "roanoke": ("roanoke", "stock roanoke", "roa"),
}
EVENT_LOCATION = func.lower(func.trim(Touchpoint.raw["location"].as_string()))


def scoped_events(db: Session, location: str):
    query = db.query(Touchpoint).filter(Touchpoint.system == "website", Touchpoint.kind == "form",
                                        Touchpoint.location == "events")
    if location:
        query = query.filter(EVENT_LOCATION.in_(LOCATIONS[location]))
    return query


def allowed_location(user: User, location: str) -> str:
    if not user.has_role("admin"):
        if location and location != "richmond":
            raise HTTPException(403, "This account is limited to Richmond Bistro.")
        return "richmond"
    if location and location not in LOCATIONS:
        raise HTTPException(404, "Bistro location not found")
    return location


def scoped_guests(db: Session, location: str):
    imported_name = Touchpoint.raw["guest_name"].as_string()
    activity = db.query(Touchpoint).filter(
        Touchpoint.lob == LOB.hosp_restaurant,
        Touchpoint.system.in_(("opentable", "toast")),
        or_(imported_name.is_(None), imported_name != ""),
    )
    if location:
        activity = activity.filter(func.lower(func.trim(Touchpoint.location)).in_(LOCATIONS[location]))
    return activity, db.query(Contact).filter(Contact.id.in_(activity.with_entities(Touchpoint.contact_id)))


def guest_directory(activity, guests):
    details = {}
    for contact_id, raw in (activity.with_entities(Touchpoint.contact_id, Touchpoint.raw)
                            .order_by(Touchpoint.occurred_at.desc(), Touchpoint.id.desc())):
        profile = details.setdefault(contact_id, {})
        for field in ("guest_name", "guest_phone"):
            value = (raw or {}).get(field)
            if value:
                profile.setdefault(field, value)

    rows = guests.all()
    for guest in rows:
        profile = details[guest.id]
        profile["name"] = profile.get("guest_name") or guest.full_name
        profile["email"] = guest.email or guest.email_alt or ""
        profile["phone"] = profile.get("guest_phone") or guest.phone or guest.phone_alt or ""
        profile["display_phone"] = fmt_phone(profile["phone"])
    rows.sort(key=lambda guest: (details[guest.id]["name"].casefold(), guest.id))
    return rows, details


@router.get("/guests.csv", name="bistro_guest_export")
def export_guests(location: str = "", user: User = Depends(bistro_user), db: Session = Depends(get_db)):
    location = allowed_location(user, location)
    rows, details = guest_directory(*scoped_guests(db, location))
    output = StringIO()
    writer = csv.writer(output)
    writer.writerow(("Guest", "Email", "Phone"))
    for guest in rows:
        values = (details[guest.id][field] for field in ("name", "email", "phone"))
        writer.writerow("'" + value if value.lstrip().startswith(("=", "+", "-", "@")) or
                        value.startswith(("\t", "\r", "\n")) else value for value in values)
    return Response(output.getvalue(), media_type="text/csv", headers={
        "Content-Disposition": f'attachment; filename="bistro-guests-{location or "all"}.csv"',
        "Cache-Control": "no-store",
    })


@router.get("", name="bistro")
def bistro(request: Request, tab: str = "overview", location: str = "", status: str = "",
           user: User = Depends(bistro_user), db: Session = Depends(get_db)):
    if tab not in TABS or (status and status not in STATUSES):
        raise HTTPException(404, "Bistro page not found")
    location = allowed_location(user, location)

    activity = db.query(Touchpoint).filter(Touchpoint.lob == LOB.hosp_restaurant)
    if location:
        activity = activity.filter(func.lower(func.trim(Touchpoint.location)).in_(LOCATIONS[location]))
    events = scoped_events(db, location)
    sources = {
        "events": events,
        "reservations": activity.filter(Touchpoint.system == "opentable", Touchpoint.kind == "reservation"),
        "sales": activity.filter(Touchpoint.system == "toast"),
    }
    guest_activity, guests = scoped_guests(db, location)
    guest_details = {}
    event_status = func.coalesce(Touchpoint.status, "new")

    rows = []
    reservation_days = {}
    counts = {}
    status_counts = {}
    if tab == "overview":
        counts = {key: query.count() for key, query in sources.items()}
        counts["guests"] = guests.count()
        status_counts = dict(events.with_entities(event_status, func.count()).group_by(event_status).all())
    elif tab == "reservations":
        reservations = (sources[tab].options(joinedload(Touchpoint.contact))
                        .order_by(Touchpoint.occurred_at, Touchpoint.id))
        for reservation in reservations:
            day = local(reservation.occurred_at).date()
            reservation_days.setdefault(day, []).append(reservation)
    elif tab == "guests":
        rows, guest_details = guest_directory(guest_activity, guests)
    else:
        query = sources[tab]
        if tab == "events" and status:
            query = query.filter(event_status == status)
        rows = (query.options(joinedload(Touchpoint.contact))
                .order_by(Touchpoint.occurred_at.desc(), Touchpoint.id.desc()).limit(50).all())

    return templates.TemplateResponse(request, "bistro.html", {
        "user": user, "tab": tab, "tabs": TABS, "rows": rows, "counts": counts, "guest_details": guest_details,
        "reservation_days": reservation_days, "location": location, "status": status, "statuses": STATUSES, "status_counts": status_counts,
    })


@router.post("/events/{event_id}/status", name="bistro_event_status")
def update_event_status(request: Request, event_id: int, status: str = Form(...), location: str = Form(""),
                        filter_status: str = Form(""), user: User = Depends(bistro_user),
                        db: Session = Depends(get_db)):
    if status not in STATUSES or (filter_status and filter_status not in STATUSES):
        raise HTTPException(422, "Invalid inquiry status")
    location = allowed_location(user, location)
    inquiry = scoped_events(db, location).filter(Touchpoint.id == event_id).one_or_none()
    if inquiry is None:
        raise HTTPException(404, "Event inquiry not found")
    inquiry.status = status
    db.commit()
    target = request.url_for("bistro").include_query_params(tab="events", location=location, status=filter_status)
    return RedirectResponse(target, status_code=303)
