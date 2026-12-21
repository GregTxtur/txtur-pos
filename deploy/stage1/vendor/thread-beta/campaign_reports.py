"""Read formatted test reports from a connected TXTUR Outlook mailbox."""
import base64
import binascii
import json
from pathlib import Path
import re
from urllib.parse import quote

CONFIG = Path(__file__).resolve().parent / ".sales-bridge" / "campaign-reports.json"
SUBJECT = re.compile(r"\[THREAD TEST\] Homeowner report \| [0-9]{4}-(?:0[1-9]|1[0-2])\Z")
MAX_BYTES = 250_000


def configuration():
    return json.loads(CONFIG.read_text(encoding="utf-8"))


def verified_sender(message, allowed):
    def address(key):
        return ((message.get(key) or {}).get("emailAddress") or {}).get("address", "").strip().casefold()

    sender = address("sender")
    auth_headers = [header.get("value", "").strip().casefold()
                    for header in message.get("internetMessageHeaders", [])
                    if header.get("name", "").casefold() == "x-ms-exchange-organization-authas"]
    if sender and sender == address("from") and (sender in allowed or sender.endswith("@txtur.com")) and auth_headers == ["internal"]:
        return sender
    return ""


def read_reports(entry, graph, collection, seen=()):
    try:
        config = configuration()
    except (OSError, ValueError) as error:
        raise ValueError("The Campaign Reports mailbox is not configured.") from error
    mailbox = entry["address"].casefold()
    if not mailbox.endswith("@txtur.com"):
        raise ValueError("Connect a TXTUR Outlook mailbox first.")
    allowed = {address.casefold() for address in config.get("approved_senders", [])}
    folders = collection(entry, "/me/mailFolders/inbox/childFolders", **{
        "$select":"id,displayName", "$top":100,
    })
    paths = ["/me/mailFolders/inbox/messages"]
    paths.extend("/me/mailFolders/" + quote(folder["id"], safe="") + "/messages"
                 for folder in folders if folder.get("displayName") == config["folder"])
    messages = {}
    for path in paths:
        for item in collection(entry, path, **{
            "$select":"id,subject", "$filter":"startswith(subject,'[THREAD TEST] Homeowner report | ')", "$top":50,
        }):
            messages[item["id"]] = item
    reports = []
    pending = [item for item in messages.values() if SUBJECT.fullmatch(item.get("subject", ""))
               and item["id"] not in seen and mailbox + ":" + item["id"] not in seen]
    for item in pending[:5]:
        path = "/me/messages/" + quote(item["id"], safe="")
        message = graph(entry["token"], path + "?$select=from,sender,internetMessageHeaders,parentFolderId")
        sender = verified_sender(message, allowed)
        report = {"id": mailbox + ":" + item["id"], "subject": item["subject"], "sender": sender}
        if not sender:
            report["reason"] = "Sender is not an approved, internally authenticated Outlook sender."
        else:
            files = collection(entry, path + "/attachments", **{"$select":"id,name,size,isInline", "$top":30})
            files = [attachment for attachment in files if not attachment.get("isInline")]
            if (len(files) != 1 or not files[0].get("name", "").lower().endswith(".csv") or
                    not 0 < files[0].get("size", 0) <= MAX_BYTES):
                report["reason"] = "Attach one CSV file under 250 KB."
            else:
                attachment = graph(entry["token"], path + "/attachments/" + quote(files[0]["id"], safe=""))
                encoded = attachment.get("contentBytes") or ""
                try:
                    valid = (attachment.get("@odata.type") == "#microsoft.graph.fileAttachment"
                             and len(encoded) <= 4*((MAX_BYTES+2)//3)
                             and 0 < len(base64.b64decode(encoded, validate=True)) <= MAX_BYTES)
                except (ValueError, binascii.Error):
                    valid = False
                if not valid:
                    report["reason"] = "The message did not contain a readable CSV file attachment."
                else:
                    report.update(filename=files[0]["name"], content=encoded)
        reports.append(report)
    return {"reports": reports, "remaining": max(0,len(pending)-5)}
