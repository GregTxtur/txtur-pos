"""Test-only homeowner CSV intake and printer proofs."""
import base64
import csv
from datetime import date
import hashlib
import io
import json
import re
from urllib.parse import urlsplit
import zipfile

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..config import settings
from ..postcard_models import PostcardBatch, PostcardCard, PostcardIntake, PostcardSale
from .postcards import DRY_RUN_SOURCE, token_for
from . import postcard_controls
from .postcard_controls import selected_for

HEADERS = (
    "closing_month", "market", "sold_on", "sale_price", "street", "unit",
    "city", "state", "zip", "source_record_id", "source_url",
)
SUBJECT_PREFIX = "[THREAD TEST] Homeowner report | "
TEMPLATES = {"Richmond": "welcome-home-richmond-test-v1", "Roanoke": "welcome-home-roanoke-test-v1"}
MAX_BYTES = 250_000
MAX_ROWS = 500
MANIFEST = (
    "card_id", "source_record_id", "market", "street", "unit", "city", "state", "zip",
    "template_ref", "qr_url", "qr_filename",
)


def digest(value: bytes) -> str:
    return hashlib.sha256(value).hexdigest()


def read_rows(content: bytes, expected_month: str):
    if not content or len(content) > MAX_BYTES:
        raise ValueError("Attach a UTF-8 CSV under 250 KB.")
    try:
        reader = csv.reader(io.StringIO(content.decode("utf-8-sig"), newline=""), strict=True)
        if tuple(next(reader, [])) != HEADERS:
            raise ValueError("The CSV header does not match the Instructions tab.")
        records = []
        for line, values in enumerate(reader, start=2):
            if not values:
                continue
            if len(values) != len(HEADERS) or line > MAX_ROWS + 1:
                raise ValueError("Each row must have 11 columns, with at most 500 rows per report.")
            records.append(tuple(value.strip() for value in values))
    except (UnicodeDecodeError, csv.Error) as error:
        raise ValueError("The attachment is not a valid UTF-8 CSV.") from error
    if not records:
        raise ValueError("The CSV contains no addresses.")
    month = date.fromisoformat(expected_month + "-01")
    rows, errors, seen, addresses = [], [], set(), set()
    for row_number, values in enumerate(records, start=2):
        row = dict(zip(HEADERS, values, strict=True))
        try:
            sold = date.fromisoformat(row["sold_on"])
            if sold.isoformat() != row["sold_on"] or sold.replace(day=1) != month:
                raise ValueError
        except ValueError:
            errors.append(f"Row {row_number}: sale date must be in the subject month.")
            continue
        market, ref, url = (row[key] for key in ("market", "source_record_id", "source_url"))
        identity = normalized_address(row)
        campaign = selected_for(market)
        if (row["closing_month"] != expected_month or campaign is None or
                not re.fullmatch(r"TEST-[A-Za-z0-9-]{1,89}", ref) or
                not re.fullmatch(r"[0-9]{1,10}", row["sale_price"]) or int(row["sale_price"]) == 0 or
                not re.fullmatch(r"[A-Z]{2}", row["state"]) or not re.fullmatch(r"[0-9]{5}", row["zip"]) or
                not valid_address_fields(row) or not valid_source(url) or ref in seen or identity in addresses):
            errors.append(f"Row {row_number}: invalid or duplicate test identity, address, source, or sale value.")
            continue
        seen.add(ref)
        addresses.add(identity)
        row["campaign"] = campaign
        rows.append(row)
    fingerprint = digest(json.dumps([expected_month, sorted(records)], separators=(",", ":")).encode())
    return month, rows, errors, len(records), fingerprint


def normalized_address(row) -> str:
    return digest("|".join(" ".join(row[key].casefold().split())
                           for key in ("street", "unit", "city", "state", "zip")).encode())


def valid_address_fields(row) -> bool:
    sizes = {"street": 255, "unit": 30, "city": 80}
    return bool(row["street"] and row["city"] and all(
        len(row[key]) <= maximum and not row[key].startswith(("=", "+", "-", "@")) and
        all(character.isprintable() for character in row[key]) for key, maximum in sizes.items()))


def valid_source(value) -> bool:
    if not value:
        return True
    try:
        url = urlsplit(value)
        return (len(value) <= 500 and url.scheme == "https" and (url.hostname or "").endswith(".invalid")
                and not url.username and not url.password and all(c.isprintable() for c in value))
    except ValueError:
        return False


def import_report(db: Session, message: dict) -> PostcardIntake:
    reference = message["id"]
    filename, sender = message.get("filename", "")[:160], message.get("sender", "")[:255]
    issues = [message["reason"]] if message.get("reason") else []
    month, rows, row_count = None, [], 0
    fingerprint = digest(reference.encode())
    if not issues:
        try:
            if not filename.lower().endswith(".csv") or not message["subject"].startswith(SUBJECT_PREFIX):
                raise ValueError("Expected the test subject and one .csv file.")
            content = base64.b64decode(message["content"], validate=True)
            fingerprint = digest(content)
            month, rows, issues, row_count, fingerprint = read_rows(
                content, message["subject"].removeprefix(SUBJECT_PREFIX))
        except (ValueError, KeyError) as error:
            issues = [str(error)]
    imported = db.scalar(select(PostcardIntake).where(PostcardIntake.fingerprint == fingerprint))
    if imported:
        if reference not in imported.messages:
            imported.messages = [*imported.messages, reference]
        return imported
    campaign_keys = {row["campaign"]["id"] for row in rows}
    if not issues and db.scalar(select(PostcardBatch.id).where(
        PostcardBatch.closing_month == month, PostcardBatch.source_snapshot == DRY_RUN_SOURCE,
        PostcardBatch.campaign_key.in_(campaign_keys),
    ).limit(1)):
        issues = ["This test month already has a staged file. The original batch was preserved."]
    if not issues and db.scalar(select(PostcardSale.id).where(PostcardSale.deed_ref.in_(
        [row["source_record_id"] for row in rows]
    ))):
        issues = ["One or more source record IDs were already used. The original batch was preserved."]
    held = 0
    if not issues:
        for campaign_key in sorted(campaign_keys):
            campaign = next(row["campaign"] for row in rows if row["campaign"]["id"] == campaign_key)
            batch = PostcardBatch(market=campaign["showroom"], closing_month=month, source_snapshot=DRY_RUN_SOURCE,
                                  campaign_key=campaign_key, template_version=campaign["versions"][-1]["id"])
            db.add(batch)
            db.flush()
            for row in rows:
                if row["campaign"]["id"] != campaign_key:
                    continue
                reason = None if row["source_url"] else "Missing fictional source URL"
                held += bool(reason)
                db.add(PostcardSale(
                    batch_id=batch.id, deed_ref=row["source_record_id"], address_key=normalized_address(row),
                    address=row["street"], unit=row["unit"] or None, city=row["city"], region=row["state"],
                    postal_code=row["zip"], sold_on=date.fromisoformat(row["sold_on"]),
                    price=int(row["sale_price"]), hold_reason=reason, source_url=row["source_url"] or None,
                ))
    entry = PostcardIntake(fingerprint=fingerprint, filename=filename, sender=sender,
                           closing_month=month, outcome="Rejected" if issues else "Staged",
                           accepted=0 if issues else len(rows)-held, held=0 if issues else held,
                           rejected=max(row_count, 1) if issues else 0, issues=issues, messages=[reference])
    db.add(entry)
    db.flush()
    return entry


def printer_zip(db: Session, month: date) -> bytes:
    import segno

    batches = db.scalars(select(PostcardBatch).where(PostcardBatch.closing_month == month,
                         PostcardBatch.source_snapshot == DRY_RUN_SOURCE)).all()
    if not batches or any(batch.state != "approved" for batch in batches):
        raise ValueError("Approve the monthly dry run before downloading its printer proof.")
    rows = db.execute(select(PostcardCard, PostcardSale, PostcardBatch).join(
        PostcardSale, PostcardCard.sale_id == PostcardSale.id).join(
        PostcardBatch, PostcardSale.batch_id == PostcardBatch.id).where(
            PostcardBatch.id.in_([batch.id for batch in batches])).order_by(
                PostcardBatch.market, PostcardSale.deed_ref)).all()
    output, manifest = io.BytesIO(), io.StringIO(newline="")
    writer = csv.writer(manifest)
    writer.writerow(MANIFEST)
    with zipfile.ZipFile(output, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        rendered_templates = set()
        for card, sale, batch in rows:
            url = settings.base_url.rstrip("/") + "/w/" + token_for(card.id)
            image_name = f"qr/{card.id}.png"
            image = io.BytesIO()
            segno.make_qr(url, error="M").save(image, kind="png", scale=6, border=4)
            archive.writestr(image_name, image.getvalue())
            if batch.template_version not in TEMPLATES.values():
                if batch.template_version not in rendered_templates:
                    archive.writestr(f"artwork/{batch.template_version}-front.png", postcard_controls.art_for(batch.template_version, "front"))
                    rendered_templates.add(batch.template_version)
                archive.writestr(f"artwork/{card.id}-back.png", postcard_controls.render_revision(batch.template_version, url))
            writer.writerow((card.id, sale.deed_ref, batch.market, sale.address, sale.unit or "", sale.city,
                             sale.region, sale.postal_code, batch.template_version, url, image_name))
        archive.writestr("manifest.csv", manifest.getvalue())
    return output.getvalue()
