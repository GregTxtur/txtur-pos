"""Staff-controlled beta appointment proposals and Outlook test holds."""
from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

from ..config import settings
from . import homeowners, postcards


def appointment_action(row, data, address, roster, outlook, *, markets=None):
    markets=markets if markets is not None else homeowners.REP_MARKETS
    if row.state != "Showroom lead" or not row.deal_id:
        raise ValueError("Resolve the lead review before scheduling.")
    command = data.get("command")
    if not isinstance(command, str):
        raise ValueError("Choose an appointment action.")
    previous = dict(row.appointment or {})
    if command == "cancel":
        if previous.get("eventId"):
            if not settings.homeowner_calendar_test_enabled or previous.get("calendarOwner") != address:
                raise ValueError("Sign in as the calendar owner to cancel this test appointment.")
            outlook("consultationCalendar", operation="cancel", requestId=row.id,
                    eventId=previous["eventId"])
        row.appointment = {**previous, "status": "Cancelled", "eventId": None}
        return
    showroom, designer = data.get("showroom"), data.get("designer")
    if (not isinstance(showroom, str) or not isinstance(designer, str) or
            showroom not in homeowners.MARKETS or markets.get(designer) != showroom):
        raise ValueError("Choose a designer in the selected showroom.")
    email = next((email for email, name in roster.items() if name == designer), None)
    if not email:
        raise ValueError("The designer's Outlook account is not configured.")
    try:
        local = datetime.fromisoformat(data.get("start", ""))
        duration = int(data.get("duration", 0))
        if local.tzinfo or duration not in (30, 45, 60, 90, 120):
            raise ValueError
        zone = ZoneInfo(settings.timezone)
        if local.replace(tzinfo=zone, fold=0).utcoffset() != local.replace(tzinfo=zone, fold=1).utcoffset():
            raise ValueError
        start = local.replace(tzinfo=zone).astimezone(timezone.utc)
        if start <= datetime.now(timezone.utc):
            raise ValueError
        end = start + timedelta(minutes=duration)
    except (TypeError, ValueError):
        raise ValueError("Choose a future, unambiguous Eastern time and duration.") from None
    payload = {"requestId": row.id, "designer": email,
               "start": start.isoformat(), "end": end.isoformat(),
               "eventId": previous.get("eventId") or ""}
    if command == "availability":
        return outlook("consultationCalendar", operation="availability", **payload)
    note = str(data.get("scopeNote") or "").strip()[:1000]
    link = str(data.get("remoteLink") or "").strip()[:1000]
    if link and (row.preference != "Remote" or urlsplit(link).scheme != "https" or not urlsplit(link).hostname):
        raise ValueError("Enter a valid HTTPS meeting link for a remote consultation.")
    proposed = {"status": "Proposed", "showroom": showroom, "designer": designer,
                "start": local.isoformat(timespec="minutes"), "duration": duration,
                "scopeApproved": data.get("scopeApproved") is True, "scopeNote": note,
                "remoteLink": link, "stock": data.get("stock") is True}
    if command == "propose":
        if previous.get("eventId"):
            raise ValueError("Use reschedule to change an already confirmed Outlook appointment.")
        row.appointment = {**previous, **proposed}
        return
    if command not in {"confirm", "reschedule"}:
        raise ValueError("Choose an appointment action.")
    if not settings.homeowner_calendar_test_enabled or not postcards.PREVIEW_EMAIL.fullmatch(row.email):
        raise ValueError("Calendar booking is disabled. Only fictional test holds are configurable.")
    if email != address:
        raise ValueError("The selected designer must sign in to confirm on their own test calendar.")
    if row.preference == "In-home" and (not proposed["scopeApproved"] or not note):
        raise ValueError("Document and approve the in-home scope and travel before confirming.")
    if previous.get("eventId") and previous.get("calendarOwner") != address:
        raise ValueError("The original calendar owner must reschedule or cancel.")
    if command == "confirm" and previous.get("eventId"):
        return
    if command == "reschedule" and not previous.get("eventId"):
        raise ValueError("Confirm an appointment before rescheduling.")
    result = outlook("consultationCalendar", operation=command, **payload,
                     preference=row.preference, showroom=showroom,
                     remoteLink=link, stock=proposed["stock"])
    if not result.get("eventId"):
        raise ValueError("Outlook did not confirm the test appointment.")
    row.appointment = {**previous, **proposed, "status": "Confirmed", "eventId": result["eventId"],
                       "calendarOwner": address, "testOnly": True}
