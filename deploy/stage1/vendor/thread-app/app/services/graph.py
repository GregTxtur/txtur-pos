"""Microsoft Graph: Outlook drafts, email lookup/logging, calendar events. All delegated (as the signed-in user)."""
from __future__ import annotations

import logging

import httpx
from sqlalchemy.orm import Session

from ..auth import GRAPH, graph_token_for
from ..models import User

log = logging.getLogger(__name__)


class GraphUnavailable(Exception):
    pass


def _client(db: Session, user: User) -> httpx.Client:
    token = graph_token_for(db, user)
    if not token:
        raise GraphUnavailable("Sign in again to connect Outlook.")
    return httpx.Client(base_url=GRAPH, headers={"Authorization": f"Bearer {token}"}, timeout=20)


def create_draft(db: Session, user: User, *, to: list[str], subject: str, body_text: str) -> dict:
    """Create a draft in the user's own mailbox. They review and send from Outlook."""
    html = "<div style='font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:14px;white-space:pre-wrap'>" \
           + body_text.replace("&", "&amp;").replace("<", "&lt;") + "</div>"
    payload = {
        "subject": subject,
        "body": {"contentType": "HTML", "content": html},
        "toRecipients": [{"emailAddress": {"address": a}} for a in to if a],
    }
    with _client(db, user) as c:
        r = c.post("/me/messages", json=payload)
        if r.status_code >= 300:
            log.error("draft failed: %s %s", r.status_code, r.text[:300])
            raise GraphUnavailable("Couldn't create the draft in Outlook.")
        return r.json()   # includes id and webLink


def recent_messages_with(db: Session, user: User, addresses: list[str], top: int = 25) -> list[dict]:
    """Recent messages in the user's mailbox to/from any of the given addresses."""
    addresses = [a for a in addresses if a]
    if not addresses:
        return []
    out: list[dict] = []
    with _client(db, user) as c:
        for a in addresses:
            # $search across from/to; Graph search is a KQL-style full-text query
            r = c.get("/me/messages", params={
                "$search": f'"participants:{a}"', "$top": top,
                "$select": "id,subject,from,toRecipients,receivedDateTime,sentDateTime,bodyPreview,webLink,isDraft",
            })
            if r.status_code == 200:
                for m in r.json().get("value", []):
                    if not m.get("isDraft"):
                        out.append(m)
    seen, uniq = set(), []
    for m in sorted(out, key=lambda m: m.get("receivedDateTime") or m.get("sentDateTime") or "", reverse=True):
        if m["id"] not in seen:
            seen.add(m["id"])
            uniq.append(m)
    return uniq[:top]


def get_message(db: Session, user: User, message_id: str) -> dict:
    with _client(db, user) as c:
        r = c.get(f"/me/messages/{message_id}", params={
            "$select": "id,subject,from,toRecipients,receivedDateTime,sentDateTime,bodyPreview,webLink,body"})
        r.raise_for_status()
        return r.json()


def create_event(db: Session, user: User, *, subject: str, start_iso: str, end_iso: str, tz: str,
                 body: str = "", attendees: list[str] | None = None, location: str = "") -> dict:
    payload = {
        "subject": subject,
        "body": {"contentType": "Text", "content": body},
        "start": {"dateTime": start_iso, "timeZone": tz},
        "end": {"dateTime": end_iso, "timeZone": tz},
        "location": {"displayName": location},
        "attendees": [{"emailAddress": {"address": a}, "type": "required"} for a in (attendees or []) if a],
    }
    with _client(db, user) as c:
        r = c.post("/me/events", json=payload)
        if r.status_code >= 300:
            log.error("event failed: %s %s", r.status_code, r.text[:300])
            raise GraphUnavailable("Couldn't create the calendar event.")
        return r.json()


# ---- auto-logging support -------------------------------------------------------------------------

MSG_FIELDS = ("id,internetMessageId,conversationId,subject,bodyPreview,from,sender,toRecipients,ccRecipients,"
              "receivedDateTime,sentDateTime,webLink,hasAttachments,isDraft,parentFolderId,"
              "internetMessageHeaders")


def messages_since(db: Session, user: User, folder: str, since_iso: str, *, page_size: int = 50,
                   max_pages: int = 20) -> list[dict]:
    """Messages in a well-known folder (inbox|sentitems) received/sent after `since_iso`, oldest first."""
    field = "sentDateTime" if folder == "sentitems" else "receivedDateTime"
    out: list[dict] = []
    with _client(db, user) as c:
        url = f"/me/mailFolders/{folder}/messages"
        params = {"$filter": f"{field} gt {since_iso}", "$orderby": f"{field} asc", "$top": page_size,
                  "$select": MSG_FIELDS.replace(",internetMessageHeaders", "")}
        for _ in range(max_pages):
            r = c.get(url, params=params)
            if r.status_code == 429:
                raise GraphUnavailable("Graph rate limit; will retry next run.")
            if r.status_code >= 300:
                log.warning("messages_since %s: %s %s", folder, r.status_code, r.text[:200])
                raise GraphUnavailable(f"Outlook returned {r.status_code}")
            j = r.json()
            out.extend(j.get("value", []))
            nxt = j.get("@odata.nextLink")
            if not nxt:
                break
            url, params = nxt, None
    return out


def list_attachments(db: Session, user: User, message_id: str) -> list[dict]:
    with _client(db, user) as c:
        r = c.get(f"/me/messages/{message_id}/attachments",
                  params={"$select": "id,name,size,contentType,isInline"})
        if r.status_code >= 300:
            return []
        return [{"id": a["id"], "name": a.get("name") or "attachment", "size": a.get("size") or 0,
                 "contentType": a.get("contentType") or "", "inline": bool(a.get("isInline"))}
                for a in r.json().get("value", []) if a.get("@odata.type", "").endswith("fileAttachment")]


def fetch_attachment(db: Session, user: User, message_id: str, attachment_id: str) -> tuple[str, str, bytes]:
    """(name, content_type, bytes) for one file attachment."""
    with _client(db, user) as c:
        r = c.get(f"/me/messages/{message_id}/attachments/{attachment_id}",
                  params={"$select": "id,name,size,contentType"})
        if r.status_code >= 300:
            raise GraphUnavailable("Couldn't read that attachment from Outlook.")
        meta = r.json()
        rb = c.get(f"/me/messages/{message_id}/attachments/{attachment_id}/$value", timeout=60)
        if rb.status_code >= 300:
            raise GraphUnavailable("Couldn't download that attachment from Outlook.")
        return meta.get("name") or "attachment", meta.get("contentType") or "application/octet-stream", rb.content


def folder_ids_by_name(db: Session, user: User, names: list[str]) -> set[str]:
    """Ids of top-level mail folders whose display name matches any of `names` (case-insensitive)."""
    want = {n.strip().lower() for n in names if n.strip()}
    if not want:
        return set()
    with _client(db, user) as c:
        r = c.get("/me/mailFolders", params={"$top": 100, "$select": "id,displayName"})
        if r.status_code >= 300:
            return set()
        return {f["id"] for f in r.json().get("value", []) if (f.get("displayName") or "").lower() in want}
