"""Presentation data for the contact's business timeline."""
from __future__ import annotations

from .contacts import norm_email


def is_mail_record(activity):
    return activity.kind == "email" and bool(activity.external_ref or activity.direction or activity.attachments)


def email_event(activity, contact):
    """Use reviewed facts and attachment metadata. Keep mailbox text private."""
    meta = activity.meta or {}
    summary = meta.get("ledger_summary")
    files = activity.attachments
    if not summary and not files:
        return None

    addresses = {norm_email(x) for x in (contact.email, contact.email_alt) if x}
    counterpart = {norm_email(x) for x in (meta.get("with") or "").split(",") if x.strip()}
    direction = meta.get("ledger_direction")
    if direction not in ("inbound", "outbound"):
        direction = activity.direction if addresses & counterpart else None

    if not summary:
        filename = files[0].get("name") or "an attachment"
        item = filename if len(files) == 1 else f"{len(files)} attachments"
        if direction == "inbound":
            summary = f"{contact.full_name} sent {item}."
        elif direction == "outbound" and activity.user:
            summary = f"{activity.user.display_name} sent {contact.full_name} {item}."
        else:
            summary = f"Attachment exchange · {item}"

    return {"summary": summary, "direction": direction}
