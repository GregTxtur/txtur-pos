"""Delegated Outlook access for the local Thread beta."""
import calendar_workspace
import project_registry
import staff_registry
import drafting_work
import lead_work
import os
import base64
import binascii
from contextlib import suppress
from html import escape
import hashlib
import hmac
import json
import re
import secrets
import sys
import time
from campaign_reports import read_reports
from homeowner_calendar import can_calendar, calendar_action
from datetime import datetime, timedelta, timezone
from html.parser import HTMLParser
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, quote, urlencode, urlsplit
from urllib.request import Request, urlopen

from sales_bridge import Handler, ID, TOKEN, ThreadingHTTPServer, connect, text

CLIENT = "85f4140f-7dbf-4121-8a05-9298128d0b81"
AUTHORITY = "https://login.microsoftonline.com/3116ed93-5e34-4ae0-8423-677a2ddd8442/oauth2/v2.0"
PORT = int(os.environ.get("TXTUR_OUTLOOK_PORT", next((port for flag, port in (
    ("--customer-growth", 60477), ("--reply-files", 60476), ("--outreach-edit", 60475), ("--outreach-drafts", 60474), ("--recipient-replies", 60473)
) if flag in sys.argv[1:]), 60465)))
REDIRECT = os.environ.get("TXTUR_MICROSOFT_REDIRECT_URI", f"http://localhost:{PORT}")
redirect_parts=urlsplit(REDIRECT)
if (redirect_parts.scheme!="https" and REDIRECT!=f"http://localhost:{PORT}") or redirect_parts.query or redirect_parts.fragment or not redirect_parts.hostname:
    raise ValueError("Configure the registered Microsoft HTTPS callback URI.")
GRAPH = "https://graph.microsoft.com/v1.0"
SCOPES = " ".join("https://graph.microsoft.com/" + scope for scope in (
    "User.Read", "Mail.ReadWrite", "Mail.Send", "Chat.Read", "ChatMessage.Send",
    "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All", "ChannelMessage.Send"
)) + " offline_access"
pending = {}
sessions = {}
drafting_checks = {}
auth_lock = Lock()
send_lock = Lock()
MAX_FILE_BYTES = 2 * 1024 * 1024
MAX_REPLY_BYTES = 9 * 1024 * 1024
TEAMS_FILE_SCOPES = SCOPES + " https://graph.microsoft.com/Files.ReadWrite.All"


def request(url, *, body=None, headers=None, method=None):
    with urlopen(Request(url, data=body, headers=headers or {}, method=method), timeout=12) as response:
        result = response.read()
        return json.loads(result) if result else {}


def exchange(*, scopes=SCOPES, **fields):
    payload = urlencode(dict(client_id=CLIENT, scope=scopes, **fields)).encode()
    token = request(AUTHORITY + "/token", body=payload,
                    headers={"Content-Type": "application/x-www-form-urlencoded"})
    token["expires"] = time.monotonic() + int(token["expires_in"])
    return token


def graph(token, path, data=None, *, method=None):
    headers = {"Authorization": "Bearer " + token["access_token"],
               "Prefer": 'IdType="ImmutableId", outlook.body-content-type="text"'}
    if isinstance(data, dict):
        headers["Content-Type"] = "application/json"
        data = json.dumps(data).encode()
    elif isinstance(data, bytes):
        headers["Content-Type"] = "application/octet-stream"
    return request(GRAPH + path, body=data, headers=headers, method=method)


class MessageText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts = []

    def handle_data(self, data):
        self.parts.append(data)

    def handle_starttag(self, tag, attrs):
        if tag in {"p", "br", "div", "li"}:
            self.parts.append("\n")


def content(body):
    body = body or {}
    value = body.get("content", "")
    if body.get("contentType", "").lower() == "html":
        parser = MessageText()
        parser.feed(value)
        value = "".join(parser.parts)
    return value.strip()[:12000]


def collection(entry, path, **params):
    url = path + ("?" + urlencode(params) if params else "")
    return graph(entry["token"], url).get("value", [])


def identifier(data, key):
    value = text(data, key, 500)
    if not value:
        raise ValueError("Choose a conversation.")
    return quote(value, safe="")


def teams_message(message, entry):
    user = ((message.get("from") or {}).get("user") or {})
    body = content(message.get("body"))
    mentioned = any(
        ((mention.get("mentioned") or {}).get("user") or {}).get("id") == entry["account"]
        for mention in message.get("mentions") or []
    )
    return {"id": message.get("id"), "at": message.get("createdDateTime"),
            "sender": user.get("displayName") or "Teams", "sent": user.get("id") == entry["account"],
            "mentioned": mentioned, "body": body or "Open Teams for this message's attachment or card."}


def outlook_message(message, entry):
    sender = (message.get("from") or {}).get("emailAddress") or {}
    address = (sender.get("address") or "").casefold()
    def contacts(field):
        return [{"name": row.get("name") or row["address"], "address": row["address"]}
                for recipient in message.get(field, [])
                if (row := recipient.get("emailAddress", {})).get("address")]
    reply=next((h.get('value') for h in message.get('internetMessageHeaders',[]) if h.get('name','').casefold()=='in-reply-to'),None)
    return {"id": message["id"], "conversation": message.get("conversationId"),
            "internetMessageId":message.get('internetMessageId'),"inReplyTo":reply,"isDraft":message.get('isDraft',False),
            "title": message.get("subject") or "Untitled email", "sender": sender.get("name") or address,
            "senderAddress": address, "operationalAlert": operational_alert(message),
            "to": contacts("toRecipients"), "cc": contacts("ccRecipients"), "replyTo": contacts("replyTo"),
            "editableReplyRecipients": True,
            "sent": address in entry["addresses"], "at": (message.get("sentDateTime") if address in entry["addresses"] else message.get("receivedDateTime")) or message.get("receivedDateTime"),
            "body": content(message.get("body")) or message.get("bodyPreview", ""),
            "preview": message.get("bodyPreview", ""), "read": message.get("isRead", False),
            "direct": any(row.get("emailAddress", {}).get("address", "").casefold() in entry["addresses"]
                          for row in message.get("toRecipients", [])), "url": message.get("webLink")}


def operational_alert(message):
    sender = (message.get("from") or {}).get("emailAddress") or {}
    address = (sender.get("address") or "").strip().casefold()
    subject = message.get("subject") or ""
    if address == "no-reply@zoom.us" and re.search(r"\bvoice[ -]?mail\b", subject, re.I):
        return "voicemail"
    if address == "noreply@airtable.com":
        return "airtable"
    return ""


def focused_inbox(messages):
    focused_count = 0
    visible = []
    for message in messages:
        if operational_alert(message):
            visible.append(message)
        elif message.get("inferenceClassification") != "other" and focused_count < 75:
            visible.append(message)
            focused_count += 1
    return visible


def outreach_folder(entry):
    folders = collection(entry, "/me/mailFolders/drafts/childFolders", **{
        "$filter": "displayName eq 'Agent Outreach'", "$select": "id,displayName"
    })
    return folders[0]["id"] if folders else None


def outreach_draft(entry, message):
    raw = (message.get("body") or {}).get("content", "")
    return dict(outlook_message(message, entry), modified=message.get("lastModifiedDateTime"),
                revision=message.get("changeKey"), bodyEditable=isinstance(raw, str) and len(raw) <= 12000,
                bcc=[row["emailAddress"]["address"] for row in message.get("bccRecipients", [])
                     if row.get("emailAddress", {}).get("address")])


def reply_files(data):
    items = data.get("files", [])
    if not isinstance(items, list) or len(items) > 3:
        raise ValueError("Attach up to three files.")
    files = []
    for item in items:
        if not isinstance(item, dict):
            raise ValueError("Invalid attachment.")
        name = text(item, "name", 180)
        encoded = item.get("content")
        if (not name or name in {".", ".."} or re.search(r"[/\\\x00-\x1f]", name)
                or not isinstance(encoded, str) or len(encoded) > 4 * ((MAX_FILE_BYTES + 2) // 3)):
            raise ValueError("Each attachment must have a valid filename and be 2 MB or smaller.")
        try:
            raw = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise ValueError("Could not read the attachment.")
        if len(raw) > MAX_FILE_BYTES:
            raise ValueError("Each attachment must be 2 MB or smaller.")
        files.append((name, encoded, raw))
    return files


def send_outlook_reply(entry, path, body, recipients, files):
    token = entry["token"]
    if not files:
        payload = {"comment": body}
        if recipients:
            payload["message"] = recipients
        graph(token, path + "/reply", payload)
        return
    draft = graph(token, path + "/createReply", {"comment": body or " "})
    draft_path = "/me/messages/" + quote(draft["id"], safe="")
    try:
        if recipients:
            graph(token, draft_path, recipients, method="PATCH")
        for name, encoded, _ in files:
            graph(token, draft_path + "/attachments", {
                "@odata.type": "#microsoft.graph.fileAttachment", "name": name,
                "contentBytes": encoded, "isInline": False,
            })
    except (OSError, ValueError, KeyError):
        with suppress(OSError, ValueError):
            graph(token, draft_path, method="DELETE")
        raise
    graph(token, draft_path + "/send", method="POST")


def can_send_teams_files(entry):
    return any(scope.rsplit("/", 1)[-1] == "Files.ReadWrite.All"
               for scope in entry["token"].get("scope", "").split())


def teams_file_payload(entry, data, body, files):
    token = entry["token"]
    if not can_send_teams_files(entry):
        raise ValueError("Enable Teams file access before sending an attachment.")
    guests = []
    if data.get("channel"):
        path = "/teams/" + identifier(data, "team") + "/channels/" + identifier(data, "channel")
        folder = graph(token, path + "/filesFolder")
        drive = quote(folder["parentReference"]["driveId"], safe="")
        parent = quote(folder["id"], safe="")
        drive_path, directory = f"/drives/{drive}", f"/items/{parent}"
    else:
        drive_path, directory = "/me/drive", "/root"
        members_page = graph(token, "/chats/" + identifier(data, "chat") + "/members")
        if members_page.get("@odata.nextLink"):
            raise ValueError("Open Teams to share files in this chat with a larger member list.")
        members = members_page.get("value", [])
        others = [member for member in members if member.get("userId") != entry["account"]]
        if not others or any(not member.get("email") for member in others):
            raise ValueError("Thread could not verify every chat recipient for file sharing.")
        guests = [{"email": member["email"]} for member in others]
    attachments, uploaded = [], []
    markup = escape(body).replace("\n", "<br>")
    try:
        for name, _, raw in files:
            safe_name = re.sub(r'["*:<>?\\|/#%]', "_", name).strip(" .") or "Attachment"
            unique = quote(secrets.token_hex(6) + "-" + safe_name, safe="")
            item = graph(token, f"{drive_path}{directory}:/{unique}:/content", raw, method="PUT")
            item_path = drive_path + "/items/" + quote(item["id"], safe="")
            uploaded.append(item_path)
            if guests:
                grants = graph(token, item_path + "/invite", {
                    "recipients": guests, "roles": ["read"], "requireSignIn": True, "sendInvitation": False,
                }).get("value", [])
                if len(grants) < len(guests) or any(grant.get("error") for grant in grants):
                    raise ValueError("Microsoft could not give every chat recipient access to the file.")
            attachment_id = secrets.token_hex(16)
            attachments.append({"id": attachment_id, "contentType": "reference",
                                "contentUrl": item["webUrl"], "name": name})
            markup += f'<attachment id="{attachment_id}"></attachment>'
    except (OSError, KeyError, ValueError):
        for item_path in uploaded:
            with suppress(OSError, ValueError):
                graph(token, item_path, method="DELETE")
        raise
    return {"body": {"contentType": "html", "content": markup}, "attachments": attachments}


GROWTH_DRAFT_PROPERTY = "String {7d2f7f44-b79a-4f71-9226-34aa2c0fc9cc} Name TxturReconnectDraft"


def growth_mail(entry, action, data):
    operation = text(data, "operation")
    recipient = text(data, "recipient").casefold()
    if not re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}", operation):
        raise ValueError("Open the saved reconnect draft first.")
    if not re.fullmatch(r"[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+", recipient):
        raise ValueError("Choose a valid Outlook recipient.")
    columns = "id,webLink,isDraft,sentDateTime,toRecipients"
    with send_lock:
        matches = collection(entry, "/me/messages", **{
            "$filter": ("singleValueExtendedProperties/any(p:p/id eq '" + GROWTH_DRAFT_PROPERTY +
                        "' and p/value eq '" + operation + "')"),
            "$select": columns, "$top": 2,
        })
        if len(matches) > 1:
            raise ValueError("Multiple Outlook messages share this draft reference. Review them in Outlook.")
        if not matches:
            if action == "growthCheckSent":
                return {"sent": False}
            subject, body = text(data, "subject", 200), text(data, "body", 4000)
            if not subject or not body:
                raise ValueError("Enter a subject and message.")
            message = graph(entry["token"], "/me/messages", {
                "subject": subject, "body": {"contentType": "Text", "content": body},
                "toRecipients": [{"emailAddress": {"address": recipient}}],
                "singleValueExtendedProperties": [{"id": GROWTH_DRAFT_PROPERTY, "value": operation}],
            })
        else:
            message = matches[0]
        addresses = [(row.get("emailAddress") or {}).get("address", "").casefold()
                     for row in message.get("toRecipients") or []]
        if recipient not in addresses:
            raise ValueError("The Outlook message no longer has this customer as a recipient.")
        sent = message.get("sentDateTime") if message.get("isDraft") is False else None
        return {"sent": bool(sent), "sentAt": sent, "url": message.get("webLink")}


def sync_drafting_mail(entry,result,include_sent=True):
    incoming=result.get('items',result.get('messages',[]));messages=list(incoming)
    if include_sent:
        cutoff=(datetime.now(timezone.utc)-timedelta(days=7)).isoformat(timespec='seconds').replace('+00:00','Z')
        sent=collection(entry,'/me/mailFolders/sentitems/messages',**{'$top':150,'$filter':'sentDateTime ge '+cutoff,
            '$orderby':'sentDateTime desc','$select':'id,conversationId,internetMessageId,internetMessageHeaders,isDraft,sentDateTime,subject,from,receivedDateTime,toRecipients,ccRecipients,bodyPreview'})
        messages.extend(outlook_message(item,entry) for item in sent)
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        actor={'email':entry['address'],'name':entry.get('name') or entry['address']}
        markers=drafting_work.observe_mail(db,messages,actor,project_registry.project_row)
        lead_work.observe_outbound(db,messages,actor)
    for message in incoming:
        if message['id'] in markers:message['drafting']=markers[message['id']]


def live_mail(entry, action, data):
    if action == "outreachDrafts":
        folder_id = outreach_folder(entry)
        if not folder_id:
            return {"folderFound": False, "items": []}
        folder = quote(folder_id, safe="")
        messages = collection(entry, f"/me/mailFolders/{folder}/messages", **{
            "$top": 100, "$orderby": "lastModifiedDateTime desc",
            "$select": "id,subject,body,bodyPreview,isDraft,toRecipients,ccRecipients,bccRecipients,webLink,lastModifiedDateTime,changeKey"
        })
        items = [outreach_draft(entry, message) for message in messages if message.get("isDraft") is True]
        return {"folderFound": True, "items": items, "limitReached": len(messages) == 100}
    if action in {"outreachSave", "outreachSend"}:
        folder_id = outreach_folder(entry)
        path = "/me/messages/" + identifier(data, "id")
        with send_lock:
            message = graph(entry["token"], path)
            if not folder_id or message.get("parentFolderId") != folder_id or message.get("isDraft") is not True:
                raise ValueError("This message is no longer an unsent Agent Outreach draft. Refresh drafts.")
            if not message.get("changeKey") or text(data, "revision", 500) != message["changeKey"]:
                raise ValueError("This draft changed in Outlook. Refresh drafts before trying again.")
            if action == "outreachSend":
                if not message.get("toRecipients"):
                    raise ValueError("Add a recipient in Outlook before sending.")
                graph(entry["token"], path + "/send", b"")
                return {"accepted": True}
            changes = {}
            if "subject" in data:
                changes["subject"] = text(data, "subject", 255)
            if "body" in data:
                if not isinstance(data["body"], str) or len(data["body"]) > 12000:
                    raise ValueError("The message is too large to edit in Thread.")
                if not outreach_draft(entry, message)["bodyEditable"]:
                    raise ValueError("Open this longer message in Outlook to edit it.")
                changes["body"] = {"contentType": "Text", "content": data["body"]}
            if changes:
                graph(entry["token"], path, changes, method="PATCH")
            return {"saved": True}
    if action == "outlookInbox":
        cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat(timespec="seconds").replace("+00:00", "Z")
        messages = collection(entry, "/me/mailFolders/inbox/messages", **{
            "$top": 150, "$orderby": "receivedDateTime desc", "$filter": "receivedDateTime ge " + cutoff,
            "$select": "id,conversationId,subject,from,receivedDateTime,bodyPreview,isRead,toRecipients,ccRecipients,replyTo,webLink,inferenceClassification" + (",internetMessageId,internetMessageHeaders,isDraft,sentDateTime" if os.environ.get("TXTUR_DRAFTING_MAIL_SYNC")=="1" else "")
        })
        return {"items": [outlook_message(message, entry) for message in focused_inbox(messages)]}
    if action == "outlookConversation":
        message = graph(entry["token"], "/me/messages/" + identifier(data, "id"))
        conversation = message.get("conversationId")
        if not conversation:
            return {"messages": [outlook_message(message, entry)]}
        matching = collection(entry, "/me/messages", **{
            "$filter": "conversationId eq '" + conversation.replace("'", "''") + "'", "$top": 40,
            "$select": "id,conversationId,subject,from,receivedDateTime,body,bodyPreview,isRead,toRecipients,ccRecipients,replyTo,webLink" + (",internetMessageId,internetMessageHeaders,isDraft,sentDateTime" if os.environ.get("TXTUR_DRAFTING_MAIL_SYNC")=="1" else "")
        })
        return {"messages": sorted((outlook_message(item, entry) for item in matching), key=lambda item: item["at"] or "")}
    if action == "teamsChats":
        chats = collection(entry, "/me/chats", **{
            "$expand": "lastMessagePreview", "$orderby": "lastMessagePreview/createdDateTime desc", "$top": 40
        })
        items = []
        for chat in chats:
            preview = chat.get("lastMessagePreview") or {}
            if not preview.get("createdDateTime") or preview.get("isDeleted"):
                continue
            message = teams_message(preview, entry)
            last_read = (chat.get("viewpoint") or {}).get("lastMessageReadDateTime") or ""
            items.append(dict(message, chat=chat["id"], title=chat.get("topic") or message["sender"],
                              read=message["sent"] or last_read >= message["at"], url=chat.get("webUrl"),
                              readAt=last_read, direct=chat.get("chatType") == "oneOnOne"))
        return {"items": items}
    if action == "teamsMessages":
        messages = collection(entry, "/chats/" + identifier(data, "chat") + "/messages", **{"$top": 25})
        return {"messages": [teams_message(item, entry) for item in reversed(messages)
                             if item.get("messageType") == "message" and not item.get("deletedDateTime")]}
    if action == "teamsList":
        teams = collection(entry, "/me/joinedTeams", **{"$select": "id,displayName"})
        return {"items": [{"id": team["id"], "title": team["displayName"]} for team in teams]}
    if action == "teamsChannels":
        channels = collection(entry, "/teams/" + identifier(data, "team") + "/channels")
        return {"items": [{"id": channel["id"], "title": channel["displayName"]} for channel in channels]}
    if action == "channelMessages":
        path = "/teams/" + identifier(data, "team") + "/channels/" + identifier(data, "channel")
        if data.get("message"):
            path += "/messages/" + identifier(data, "message") + "/replies"
        else:
            path += "/messages"
        messages = collection(entry, path, **{"$top": 20})
        return {"messages": [teams_message(item, entry) for item in reversed(messages)
                             if item.get("messageType") == "message" and not item.get("deletedDateTime")]}
    body = text(data, "body", 4000)
    files = reply_files(data)
    if not body and not files:
        raise ValueError("Write a reply or attach a file first.")
    if action == "outlookReply":
        send_outlook_reply(entry, "/me/messages/" + identifier(data, "id"), body, {}, files)
    elif action == "outlookReplyWithRecipients":
        recipients = {}
        seen = set()
        for field, graph_field in (("to", "toRecipients"), ("cc", "ccRecipients")):
            addresses = data.get(field)
            if not isinstance(addresses, list) or len(addresses) > 50 or (field == "to" and not addresses):
                raise ValueError("Enter at least one To address and at most 50 addresses per field.")
            recipients[graph_field] = []
            for address in addresses:
                if not isinstance(address, str) or len(address) > 254 or not re.fullmatch(r"[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+", address):
                    raise ValueError("Choose valid email addresses for To and CC.")
                if address.casefold() not in seen:
                    seen.add(address.casefold())
                    recipients[graph_field].append({"emailAddress": {"address": address}})
        send_outlook_reply(entry, "/me/messages/" + identifier(data, "id"), body, recipients, files)
    elif action == "teamsReply":
        payload = teams_file_payload(entry, data, body, files) if files else {"body": {"contentType": "text", "content": body}}
        result = graph(entry["token"], "/chats/" + identifier(data, "chat") + "/messages", payload)
        return {"message": teams_message(result, entry)}
    elif action == "channelReply":
        path = "/teams/" + identifier(data, "team") + "/channels/" + identifier(data, "channel")
        reply_path = path + "/messages/" + identifier(data, "message") + "/replies"
        payload = teams_file_payload(entry, data, body, files) if files else {"body": {"contentType": "text", "content": body}}
        graph(entry["token"], reply_path, payload)
    else:
        raise ValueError("Unknown Microsoft action.")
    return {"accepted": True}


def connected(browser):
    with auth_lock:
        entry = sessions.get(browser)
        if not entry or entry.get("error"):
            return entry
        token = entry["token"]
        if token["expires"] < time.monotonic() + 60:
            try:
                entry["token"] = exchange(grant_type="refresh_token", scopes=entry["scopes"], refresh_token=token["refresh_token"])
            except (OSError, KeyError):
                sessions.pop(browser, None)
                return None
        return entry


def project_mail(entry, projects):
    if not projects:
        return []
    placeholders = ",".join("?" for _ in projects)
    with connect() as db:
        rows = db.execute(f"""
            SELECT DISTINCT m.* FROM outlook_message m
            JOIN outlook_project p ON m.operation=p.operation
            WHERE m.account=? AND m.status='accepted' AND p.project IN ({placeholders})
            ORDER BY m.sent_at DESC LIMIT 30
        """, (entry["account"], *projects)).fetchall()
    return [{key: row[key] for key in ("conversation", "subject", "body", "recipient", "sent_at")} for row in rows]


def send(entry, data, projects):
    operation = text(data, "operation")
    recipient = text(data, "recipient")
    subject = text(data, "subject", 200)
    body = text(data, "body", 4000)
    if not re.fullmatch(r"[0-9a-f-]{36}", operation) or not re.fullmatch(r"[^\s@]+@[^\s@]+\.[^\s@]+", recipient):
        raise ValueError("Check the recipient and try again.")
    if not subject or not body or not projects:
        raise ValueError("A subject, message, and project are required.")
    with send_lock, connect() as db:
        previous = db.execute("SELECT account,status FROM outlook_message WHERE operation=?", (operation,)).fetchone()
        if previous:
            if previous["account"] == entry["account"] and previous["status"] == "accepted":
                return {"accepted": True}
            raise ValueError("A send is already recorded for this attempt. Check Outlook before trying again.")
        draft = graph(entry["token"], "/me/messages", {
            "subject": subject, "body": {"contentType": "Text", "content": body},
            "toRecipients": [{"emailAddress": {"address": recipient}}],
        })
        db.execute("INSERT INTO outlook_message VALUES (?,?,?,?,?,?,?,?)",
                   (operation, entry["account"], draft["conversationId"], subject, body,
                    recipient, datetime.now(timezone.utc).isoformat(), "pending"))
        db.executemany("INSERT INTO outlook_project VALUES (?,?)", ((operation, project) for project in projects))
        db.commit()
        try:
            graph(entry["token"], "/me/messages/" + quote(draft["id"], safe="") + "/send", b"")
        except (HTTPError, URLError, TimeoutError):
            raise ValueError("Microsoft did not confirm the send. Check Outlook Sent Items or Drafts before retrying.")
        db.execute("UPDATE outlook_message SET status='accepted' WHERE operation=?", (operation,))
        for opportunity in projects:
            if db.execute("SELECT 1 FROM sales_customer WHERE opportunity=?", (opportunity,)).fetchone():
                project_registry.event(db,opportunity,
                    {"email":entry["address"],"name":entry.get("name") or entry["address"]},
                    "Thread","Email sent",record=operation,key="outlook:"+operation)

    return {"accepted": True}


class MailHandler(Handler):
    def log_request(self, *args):
        pass

    # The hosted server overrides these to use the visitor's Microsoft sign-in in place of the staff PIN.
    pin_sign_in = True

    def mail_allowed(self):
        return (self.headers.get("Origin") == "null" and
                hmac.compare_digest(self.headers.get("X-TXTUR-Sales", ""), TOKEN))

    def owner(self):
        return ""

    def browser_key(self, browser):
        return browser

    def station_staff(self, db, data):
        return staff_registry.session(db, data.get("staffSession"))

    def verified_address(self, entry):
        """The company address that Microsoft has confirmed for this visitor."""
        return entry["address"].casefold() if entry and entry.get("address") and not entry.get("error") else ""

    def project_actor(self, entry, address, station):
        if not station and (not address or not staff_registry.enabled() and not address.endswith("@txtur.com")):
            raise ValueError("Sign in with your staff PIN or Microsoft account.")
        actor = dict(station) if station else {"email": address, "name": entry.get("name") or address}
        if address and address == actor["email"]:
            actor["microsoftVerified"] = True
        return actor

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path != (redirect_parts.path or "/") or self.headers.get("Host") != redirect_parts.netloc:
            self.send_error(404)
            return
        self.finish_sign_in(url)

    def finish_sign_in(self, url):
        query = parse_qs(url.query)
        state = query.get("state", [""])[0]
        with auth_lock:
            attempt = pending.pop(state, None)
        ok = False
        if attempt and attempt["expires"] > time.monotonic() and attempt["owner"] == self.owner():
            browser = attempt["browser"]
            try:
                token = exchange(grant_type="authorization_code", code=query["code"][0],
                                 redirect_uri=REDIRECT, code_verifier=attempt["verifier"], scopes=attempt["scopes"])
                account = graph(token, "/me?$select=id,displayName,mail,userPrincipalName")
                address = account.get("mail") or account["userPrincipalName"]
                if self.owner() and self.owner() not in {address.casefold(), account["userPrincipalName"].casefold()}:
                    raise ValueError("Different account")
                with auth_lock:
                    sessions[browser] = {"token": token, "scopes": attempt["scopes"], "address": address, "account": account["id"], "name": account.get("displayName") or address,
                                         "addresses": {address.casefold(), account["userPrincipalName"].casefold()}}
                ok = True
            except (OSError, ValueError, KeyError):
                with auth_lock:
                    sessions[browser] = {"error": "Microsoft sign-in did not complete. Try Connect Outlook again."}
        body = ("Outlook is connected. Return to Thread." if ok else
                "Outlook could not connect. Return to Thread and try again.").encode()
        self.send_response(200 if ok else 400)
        self.send_header("Content-Type", "text/plain; charset=utf-8")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != "/mail" or not self.mail_allowed():
            self.send_json(403, {"error": "Open Thread again."})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= MAX_REPLY_BYTES or self.headers.get_content_type() != "application/json":
                raise ValueError("Invalid request.")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise ValueError("Invalid request.")
            browser, action = text(data, "browser"), data.get("action")
            if not re.fullmatch(r"[0-9a-f-]{36}", browser):
                raise ValueError("Open Thread again to connect Outlook.")
            browser = self.browser_key(browser)
            if action in {"connect","connectIdentity"}:
                scopes = "https://graph.microsoft.com/User.Read offline_access" if action=="connectIdentity" else TEAMS_FILE_SCOPES if data.get("teamsFiles") is True else SCOPES
                if data.get("calendar") is True:
                    scopes += " https://graph.microsoft.com/Calendars.ReadWrite"
                verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(32)
                challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip("=")
                with auth_lock:
                    now = time.monotonic()
                    for key in list(pending):
                        if pending[key]["expires"] <= now or pending[key]["browser"] == browser:
                            pending.pop(key)
                    pending[state] = {"browser": browser, "owner": self.owner(), "verifier": verifier, "expires": now + 600, "scopes": scopes}
                    sessions.pop(browser, None)
                self.send_json(200, {"url": AUTHORITY + "/authorize?" + urlencode({
                    "client_id": CLIENT, "response_type": "code", "redirect_uri": REDIRECT,
                    "scope": scopes, "state": state, "code_challenge": challenge,
                    "code_challenge_method": "S256", "prompt": "select_account",
                })})
                return
            if staff_registry.enabled() and self.pin_sign_in and action in {"staffPinSignIn","staffPinStatus","staffPinSignOut"}:
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    if action=="staffPinSignIn":
                        staff_registry.sign_out(db,data.get("staffSession"))
                        result=staff_registry.sign_in(db,data.get("pin"),"Thread")
                    elif action=="staffPinSignOut":
                        staff_registry.sign_out(db,data.get("staffSession"));result={"signedOut":True}
                    else:
                        staff=staff_registry.session(db,data.get("staffSession"))
                        result={"managed":True,"staff":staff}
                self.send_json(401 if result.get("error") else 200,result)
                return
            entry = connected(browser)
            pin_staff=None
            if staff_registry.enabled():
                with connect() as db:
                    pin_staff=self.station_staff(db,data)
                    if entry and entry.get("address") and not entry.get("error"):
                        ms_address=entry["address"].casefold()
                        if pin_staff and ms_address!=pin_staff["email"]:
                            entry=None
                        else:
                            member=staff_registry.bind_microsoft(db,ms_address,entry["account"])
                            # Hosted Thread also serves TXTUR people who are not on the sales staff list.
                            unlisted=not self.pin_sign_in and not staff_registry.lookup(db,ms_address)
                            if not member and not unlisted and ms_address not in staff_registry.recovery_admins():
                                entry=None
            if action == "status":
                status = {key: entry[key] for key in ("address", "error") if key in entry} if entry else {}
                if status.get("address"):
                    status["replyFiles"] = True
                    status["growthDrafts"] = True
                    status["teamsFiles"] = can_send_teams_files(entry)
                    status["campaignReports"] = True
                    status["calendar"] = can_calendar(entry)
                if staff_registry.enabled():
                    verified=self.verified_address(entry)
                    with connect() as db:
                        member=staff_registry.lookup(db,verified) if verified else None
                        status["staff"]=pin_staff or (staff_registry.principal(member) if member and not member["disabled"] else None)
                        status["managed"]=True
                        status["recoveryAdmin"]=verified in staff_registry.recovery_admins()
                        status["centralAdmin"]=bool(verified and staff_registry.microsoft_admin(db,{"email":verified,"microsoftVerified":True}))
                        if status["staff"] or status["centralAdmin"]:
                            status["staffDirectory"]=[staff_registry.principal(person) for person in staff_registry.profiles(db)]
                self.send_json(200, status)
                return
            if action == "projectBridge":
                address = self.verified_address(entry)
                actor = self.project_actor(entry, address, pin_staff)
                fields = data.get("request")
                if not isinstance(fields, dict) or fields.get("action") not in project_registry.PROJECT_ACTIONS:
                    raise ValueError("Invalid project request.")
                if fields.get("action") in {"link","attachOrder"}:
                    raise ValueError("Save the record in its original application.")
                if fields.get('action')=='directory' and entry and not entry.get("error") and os.environ.get('TXTUR_DRAFTING_MAIL_SYNC')=='1' and time.monotonic()-drafting_checks.get(address,0)>60:
                    drafting_checks[address]=time.monotonic()
                    try:sync_drafting_mail(entry,live_mail(entry,'outlookInbox',{}))
                    except (HTTPError,URLError,ValueError,KeyError):pass
                # Airtable is read before the shared registry is locked, so a slow reply cannot hold up the other apps.
                deliveries=None
                if fields.get('action')=='calendarRead' and fields.get('deliveries') is True:
                    deliveries=calendar_workspace.read_deliveries(*calendar_workspace.days_in_range(fields['start'],fields['end']))
                    fields={**fields,'deliveries':False}
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    result=project_registry.dispatch(db,fields,actor,"Thread")
                if deliveries:
                    result['events']+=deliveries[0];result['deliveryError']=deliveries[1]
                self.send_json(200,result)
                return
            if not entry or entry.get("error"):
                raise ValueError("Connect your own Outlook account first.")
            if action == "consultationCalendar":
                self.send_json(200, calendar_action(entry, data, graph, connect))
                return
            if action == "campaignReports":
                seen = data.get("seen", [])
                if not isinstance(seen, list) or len(seen)>100 or any(
                    not isinstance(ref, str) or len(ref)>512 for ref in seen
                ):
                    raise ValueError("Invalid Campaign Reports cursor.")
                self.send_json(200, read_reports(entry, graph, collection, set(seen)))
                return
            if action in {"growthDraft", "growthCheckSent"}:
                self.send_json(200, growth_mail(entry, action, data))
                return
            if action in {"outlookInbox", "outlookConversation", "outreachDrafts", "outreachSave", "outreachSend", "outlookReply", "outlookReplyWithRecipients", "teamsChats",
                          "teamsMessages", "teamsReply", "teamsList", "teamsChannels", "channelMessages", "channelReply"}:
                result = live_mail(entry, action, data)
                if os.environ.get('TXTUR_DRAFTING_MAIL_SYNC')=='1' and action in {'outlookInbox','outlookConversation'}:
                    try:sync_drafting_mail(entry,result,include_sent=action=='outlookInbox')
                    except (HTTPError,URLError,ValueError,KeyError):result['draftingSyncWarning']='Sales email markers could not be refreshed.'
                self.send_json(200, result)
                return
            projects = data.get("projects")
            if not isinstance(projects, list) or not 1 <= len(projects) <= 50 or not all(
                    isinstance(project, str) and ID.fullmatch(project) for project in projects):
                raise ValueError("Choose at least one valid project.")
            projects = list(dict.fromkeys(projects))
            if action == "send":
                result = send(entry, data, projects)
            elif action == "history":
                result = {"messages": project_mail(entry, projects)}
            else:
                raise ValueError("Unknown Outlook action.")
            self.send_json(200, result)
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except HTTPError as error:
            self.send_json(502, {"error": f"Microsoft rejected the request ({error.code}). Reconnect Microsoft if access changed."})
        except (OSError, KeyError):
            self.send_json(502, {"error": "Thread could not complete the Microsoft request."})


def prepare_mail_tables():
    with connect() as db:
        db.executescript("""
            CREATE TABLE IF NOT EXISTS outlook_message (
                operation TEXT PRIMARY KEY, account TEXT NOT NULL, conversation TEXT NOT NULL,
                subject TEXT NOT NULL, body TEXT NOT NULL, recipient TEXT NOT NULL,
                sent_at TEXT NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS outlook_project (
                operation TEXT NOT NULL, project TEXT NOT NULL, PRIMARY KEY (operation, project)
            );
        """)


if __name__ == "__main__":
    prepare_mail_tables()
    ThreadingHTTPServer(("127.0.0.1", PORT), MailHandler).serve_forever()
