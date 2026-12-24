"""File store: S3 (Lightsail bucket) in production, a local directory when S3_BUCKET is unset (dev).

Keys look like  crm/accounts/412/deals/1877/2026-09-14_FloorPlan_v3.pdf . Downloads are presigned URLs
(5 minutes) so bytes stream from S3, never through the app. Nothing in the bucket is public.
"""
from __future__ import annotations

import logging
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path

from sqlalchemy.orm import Session

from ..config import settings
from ..models import Activity, File, User, utcnow

log = logging.getLogger(__name__)
_s3 = None


def configured() -> bool:
    return bool(settings.s3_bucket)


def _client():
    global _s3
    if _s3 is None:
        import boto3
        from botocore.config import Config
        kw = {"region_name": settings.s3_region, "config": Config(signature_version="s3v4", retries={"max_attempts": 3})}
        if settings.s3_endpoint:
            kw["endpoint_url"] = settings.s3_endpoint
        if settings.aws_access_key_id:
            kw["aws_access_key_id"] = settings.aws_access_key_id
            kw["aws_secret_access_key"] = settings.aws_secret_access_key
        _s3 = boto3.client("s3", **kw)
    return _s3


def safe_name(name: str) -> str:
    name = (name or "file").strip().replace("\\", "/").split("/")[-1]
    name = re.sub(r"[^\w.\- ()]+", "_", name)
    return name[:120] or "file"


def build_key(*, name: str, account_id: int | None = None, deal_id: int | None = None,
              contact_id: int | None = None) -> str:
    parts = [settings.s3_prefix.strip("/")]
    if account_id:
        parts.append(f"accounts/{account_id}")
    elif contact_id:
        parts.append(f"contacts/{contact_id}")
    else:
        parts.append("misc")
    if deal_id:
        parts.append(f"deals/{deal_id}")
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    parts.append(f"{stamp}_{uuid.uuid4().hex[:6]}_{safe_name(name)}")
    return "/".join(p for p in parts if p)


def put_bytes(key: str, data: bytes, content_type: str | None) -> None:
    if configured():
        _client().put_object(Bucket=settings.s3_bucket, Key=key, Body=data,
                             ContentType=content_type or "application/octet-stream")
    else:
        p = Path(settings.files_local_dir) / key
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)


def delete_key(key: str) -> None:
    try:
        if configured():
            _client().delete_object(Bucket=settings.s3_bucket, Key=key)
        else:
            p = Path(settings.files_local_dir) / key
            if p.exists():
                p.unlink()
    except Exception as e:  # noqa: BLE001
        log.warning("delete %s: %s", key, e)


def download_url(f: File, *, expires: int = 300) -> str | None:
    """Presigned S3 URL, or None in local mode (router streams the file itself)."""
    if not configured():
        return None
    disp = f'attachment; filename="{safe_name(f.name)}"'
    if (f.content_type or "").startswith(("image/", "application/pdf")):
        disp = f'inline; filename="{safe_name(f.name)}"'
    return _client().generate_presigned_url(
        "get_object",
        Params={"Bucket": settings.s3_bucket, "Key": f.storage_key,
                "ResponseContentDisposition": disp,
                "ResponseContentType": f.content_type or "application/octet-stream"},
        ExpiresIn=expires)


def local_path(f: File) -> Path:
    return Path(settings.files_local_dir) / f.storage_key


def store_file(db: Session, *, data: bytes, name: str, content_type: str | None, user: User | None,
               contact_id: int | None = None, deal_id: int | None = None, account_id: int | None = None,
               activity_id: int | None = None, source: str = "upload", source_ref: str | None = None,
               note: str | None = None) -> File:
    key = build_key(name=name, account_id=account_id, deal_id=deal_id, contact_id=contact_id)
    put_bytes(key, data, content_type)
    f = File(contact_id=contact_id, deal_id=deal_id, account_id=account_id, activity_id=activity_id,
             uploaded_by_id=user.id if user else None, name=safe_name(name), content_type=content_type,
             size=len(data), storage_key=key, source=source, source_ref=source_ref, note=note)
    db.add(f)
    db.flush()
    return f


def save_email_attachment(db: Session, activity: Activity, attachment_id: str, user: User) -> File:
    """Pull one attachment out of the mailbox that auto-logged the email and keep it. Any CRM user can
    trigger this; the bytes are read with the mailbox owner's delegated token."""
    from . import graph
    meta = activity.meta or {}
    owner = db.get(User, meta.get("mailbox_user_id")) if meta.get("mailbox_user_id") else activity.user
    if not owner:
        raise graph.GraphUnavailable("Don't know whose mailbox this email is in.")
    if not owner.graph_refresh_token:
        # fall back to the requesting user; works if they were on the email too
        owner = user
    existing = db.query(File).filter(File.activity_id == activity.id, File.source_ref == attachment_id).first()
    if existing:
        return existing
    name, ctype, data = graph.fetch_attachment(db, owner, meta.get("message_id") or activity.external_ref, attachment_id)
    contact = activity.contact
    deal = activity.deal
    account_id = (deal.account_id if deal and deal.account_id else None) or (contact.account_id if contact else None)
    f = store_file(db, data=data, name=name, content_type=ctype, user=user,
                   contact_id=activity.contact_id, deal_id=activity.deal_id, account_id=account_id,
                   activity_id=activity.id, source="email", source_ref=attachment_id,
                   note=f"From email: {activity.subject or ''}"[:255])
    return f


def files_for_contact(contact) -> list[File]:
    """Files on the contact, their deals, and their household/firm — newest first, de-duplicated."""
    seen, out = set(), []
    pools = [contact.files] + [d.files for d in contact.deals]
    if contact.account:
        pools.append([f for f in _account_files(contact.account)])
    for pool in pools:
        for f in pool:
            if f.id not in seen:
                seen.add(f.id)
                out.append(f)
    out.sort(key=lambda f: f.created_at or utcnow(), reverse=True)
    return out


def _account_files(account) -> list[File]:
    from sqlalchemy.orm import object_session
    db = object_session(account)
    if db is None:
        return []
    return db.query(File).filter(File.account_id == account.id).all()
