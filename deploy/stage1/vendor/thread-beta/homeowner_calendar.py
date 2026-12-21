"""Outlook-only booking checks for fictional homeowner beta appointments."""
from datetime import datetime, timedelta, timezone
import re
from urllib.parse import quote, urlencode
from urllib.error import HTTPError


def can_calendar(entry):
    return any(scope.rsplit("/", 1)[-1].casefold() == "calendars.readwrite"
               for scope in entry.get("token", {}).get("scope", "").split())


def time_range(data):
    try:
        start = datetime.fromisoformat(data["start"])
        end = datetime.fromisoformat(data["end"])
        if start.tzinfo is None or end.tzinfo is None or not timedelta(minutes=30) <= end-start <= timedelta(hours=2):
            raise ValueError
        if start <= datetime.now(timezone.utc):
            raise ValueError
    except (KeyError, ValueError, TypeError):
        raise ValueError("Check the future consultation date and time.") from None
    return start.astimezone(timezone.utc).isoformat(), end.astimezone(timezone.utc).isoformat()


def event_time(value):
    return {"dateTime": datetime.fromisoformat(value).replace(tzinfo=None).isoformat(), "timeZone": "UTC"}


def availability(entry, graph, designer, start, end, exclude=""):
    if exclude and designer.casefold() in entry["addresses"]:
        query = urlencode({"startDateTime": start, "endDateTime": end,
                           "$select": "id,showAs,isCancelled", "$top": 100})
        result = graph(entry["token"], "/me/calendarView?" + query)
        if result.get("@odata.nextLink"):
            return False
        return all(event.get("id") == exclude or event.get("isCancelled") or event.get("showAs") == "free"
                   for event in result.get("value", []))
    result = graph(entry["token"], "/me/calendar/getSchedule", {
        "schedules": [designer], "startTime": event_time(start), "endTime": event_time(end),
        "availabilityViewInterval": 15,
    })
    records = result.get("value", [])
    if len(records) != 1 or records[0].get("error"):
        raise ValueError("Outlook could not determine the designer's availability.")
    view = records[0].get("availabilityView")
    return bool(view) and set(view) == {"0"}


def calendar_action(entry, data, graph, connect):
    if not can_calendar(entry):
        raise ValueError("Connect Microsoft Calendar access before checking or booking.")
    command = data.get("operation")
    request_id = data.get("requestId", "")
    if not isinstance(request_id, str) or not re.fullmatch(r"[a-f0-9]{32}", request_id):
        raise ValueError("Choose a valid homeowner test request.")
    designer = data.get("designer", "")
    if command != "cancel":
        if not isinstance(designer, str) or not re.fullmatch(r"[^\s@]+@txtur\.com", designer, re.I):
            raise ValueError("Choose a TXTUR staff calendar.")
        start, end = time_range(data)
    with connect() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS homeowner_calendar (
            request_id TEXT PRIMARY KEY, account TEXT NOT NULL, event_id TEXT,
            generation INTEGER NOT NULL, state TEXT NOT NULL, start TEXT, end TEXT
        )""")
        db.execute("BEGIN IMMEDIATE")
        existing = db.execute("SELECT * FROM homeowner_calendar WHERE request_id=?", (request_id,)).fetchone()
        same_account = existing and existing["account"] == entry["account"]
        event_id = existing["event_id"] if same_account else None
        if command == "availability":
            exclude = event_id if data.get("eventId") == event_id else ""
            return {"available": availability(entry, graph, designer, start, end, exclude)}
        if existing and not same_account:
            raise ValueError("The original calendar owner must manage this test appointment.")
        if command == "cancel":
            if not existing:
                raise ValueError("No Outlook test appointment is registered.")
            if existing["state"] == "cancelled":
                return {"cancelled": True}
            if not event_id or data.get("eventId") != event_id:
                raise ValueError("The Outlook event does not match this request.")
            try:
                graph(entry["token"], "/me/events/" + quote(event_id, safe=""), method="DELETE")
            except HTTPError as exc:
                if exc.code != 404:
                    raise
            db.execute("UPDATE homeowner_calendar SET state='cancelled',event_id=NULL WHERE request_id=?", (request_id,))
            return {"cancelled": True}
        if designer.casefold() not in entry["addresses"]:
            raise ValueError("Sign in as the selected designer to write their own test calendar.")
        if data.get("preference") not in ("Showroom", "Remote", "In-home") or data.get("showroom") not in ("Richmond", "Roanoke"):
            raise ValueError("Choose the consultation type and showroom.")
        if command == "confirm" and existing and existing["state"] == "confirmed":
            return {"eventId": event_id}
        if command == "reschedule" and (not event_id or data.get("eventId") != event_id):
            raise ValueError("The Outlook event does not match this request.")
        if command not in ("confirm", "reschedule"):
            raise ValueError("Unknown calendar action.")
        pending = existing and existing["state"] == "pending"
        if pending and (existing["start"], existing["end"]) != (start, end):
            raise ValueError("Finish the original test booking before changing its time.")
        if not pending and not availability(entry, graph, designer, start, end, event_id or ""):
            raise ValueError("The designer's calendar is busy at that time.")
        body = {
            "subject": "TXTUR BETA TEST — " + data["preference"] + " consultation",
            "start": event_time(start), "end": event_time(end), "showAs": "busy",
            "location": {"displayName": "TXTUR " + data["showroom"]},
            "body": {"contentType": "text", "content": "Fictional internal test hold. No customer invitation. "
                     + ("Coordinate Stock timing if eligible. " if data.get("stock") else "")
                     + (str(data.get("remoteLink") or "")[:1000] if data["preference"] == "Remote" else "")},
            "attendees": [],
        }
        if command == "reschedule":
            graph(entry["token"], "/me/events/" + quote(event_id, safe=""), body, method="PATCH")
            db.execute("UPDATE homeowner_calendar SET start=?,end=? WHERE request_id=?", (start, end, request_id))
            return {"eventId": event_id}
        generation = existing["generation"] + (existing["state"] == "cancelled") if existing else 1
        if not pending:
            db.execute("""INSERT INTO homeowner_calendar VALUES (?,?,NULL,?,'pending',?,?)
                        ON CONFLICT(request_id) DO UPDATE SET generation=excluded.generation,
                        state='pending',start=excluded.start,end=excluded.end""",
                       (request_id, entry["account"], generation, start, end))
            db.commit()
        body["transactionId"] = f"txtur-homeowner-beta-{request_id}-{generation}"
        event = graph(entry["token"], "/me/calendar/events", body)
        event_id = event["id"]
        db.execute("""UPDATE homeowner_calendar SET event_id=?,state='confirmed'
                      WHERE request_id=?""", (event_id, request_id))
        return {"eventId": event_id}
