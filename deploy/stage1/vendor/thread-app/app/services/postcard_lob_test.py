"""Local test-only Lob proofs, tied to the existing Thread postcard IDs."""
from datetime import datetime, timedelta, timezone
from io import BytesIO
import hashlib
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import urlsplit
from zipfile import ZipFile

import httpx
from sqlalchemy import select

from ..config import settings
from ..postcard_models import PostcardBatch, PostcardCard, PostcardSale
from . import postcards


ROOT = Path.cwd()
ART = ROOT / "lob-test-artwork"
ORIGINAL_PROOFS = ROOT / "lob-test-proofs-v2"
PROOFS = ROOT / "lob-test-proofs-v5"
SECRET = ROOT / "lob-test-secret"
FRONT = ART / "TXTUR Lob TEST - Front.png"
BACK = ART / "TXTUR Lob TEST - Approved Back v5.png"
SHOWROOMS = {"Richmond": ("604 Hull St", "23224"),
             "Roanoke": ("13 Church Ave SE", "24011")}
API = "https://api.lob.com/v1/postcards"


def test_secret():
    if not SECRET.is_file() or SECRET.stat().st_mode & 0o077:
        raise ValueError("Save the Lob Test secret in the private local setup first.")
    key = SECRET.read_text().strip()
    if not re.fullmatch(r"test_[A-Za-z0-9_-]{8,256}", key) or key.startswith("test_pub"):
        raise ValueError("A Lob Test secret key is required.")
    return key


def check_local():
    if urlsplit(settings.base_url).hostname not in {"127.0.0.1", "localhost"}:
        raise ValueError("This proof test is restricted to the local Thread beta.")


def status_for(card_id):
    if not re.fullmatch(r"[a-f0-9]{32}", card_id):
        return {}
    file = PROOFS / card_id / "record.json"
    result = json.loads(file.read_text()) if file.is_file() else {}
    original = ORIGINAL_PROOFS / card_id / "record.json"
    if original.is_file():
        prior = json.loads(original.read_text())
        result["previousLobId"] = prior.get("lobId")
        result["previousProofUrl"] = prior.get("proofUrl")
    return result


def save_status(card_id, value):
    folder = PROOFS / card_id
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", dir=folder, delete=False) as file:
        file.write(json.dumps(value))
        temporary = Path(file.name)
    os.replace(temporary, folder / "record.json")


def fixtures(db):
    rows = db.execute(
        select(PostcardBatch, PostcardSale, PostcardCard)
        .join(PostcardSale, PostcardSale.batch_id == PostcardBatch.id)
        .outerjoin(PostcardCard, PostcardCard.sale_id == PostcardSale.id)
        .where(PostcardBatch.source_snapshot == postcards.PREVIEW_SOURCE,
               PostcardBatch.archived_at.is_(None), PostcardSale.hold_reason.is_(None))
        .order_by(PostcardBatch.market)
    ).all()
    if len(rows) != 2 or {batch.market for batch, _, _ in rows} != set(SHOWROOMS):
        raise ValueError("Exactly one active fictional proof record per showroom is required.")
    if any(sale.deed_ref not in {"proof-1", "proof-2"} or
           "Fictional Sample Avenue" not in sale.address for _, sale, _ in rows):
        raise ValueError("The proof test only accepts the original fictional fixtures.")
    return rows


def render_back(card_id, url):
    from PIL import Image
    import segno
    import zxingcpp

    with Image.open(BACK) as image:
        back = image.convert("RGB")
    if back.size != (1875, 1275):
        raise ValueError("The postcard back must include the 1875 × 1275 bleed canvas.")
    with Image.open(FRONT) as image:
        if image.size != back.size:
            raise ValueError("The postcard front has the wrong bleed dimensions.")
    code = segno.make_qr(url, error="M")
    extent = code.symbol_size(scale=1, border=4)[0]
    scale = 270 // extent
    if scale < 3:
        raise ValueError("The test URL is too long for this postcard QR slot.")
    qr_bytes = BytesIO()
    code.save(qr_bytes, kind="png", scale=scale, border=4, dark="black", light="white")
    qr_bytes.seek(0)
    with Image.open(qr_bytes) as image:
        qr = image.convert("RGB")
    offset = (270 - qr.width) // 2
    back.paste(qr, (146 + offset, 713 + offset))
    matches = zxingcpp.read_barcodes(back, formats=zxingcpp.BarcodeFormat.QRCode)
    if len(matches) != 1 or matches[0].text != url:
        raise ValueError("The rendered postcard QR did not decode to its own Thread record.")
    folder = PROOFS / card_id
    folder.mkdir(mode=0o700, parents=True, exist_ok=True)
    output = folder / "back.png"
    back.save(output, dpi=(300, 300))
    return output


def prepare(db):
    check_local()
    if not FRONT.is_file() or not BACK.is_file():
        raise ValueError("Stage the approved front and back artwork first.")
    for batch, sale, card in fixtures(db):
        if card is None or batch.state not in {"approved", "released"}:
            raise ValueError("Approve both fictional proof records first.")
        url = settings.base_url.rstrip("/") + "/w/" + postcards.token_for(card.id)
        if postcards.token_hash(postcards.token_for(card.id)) != card.token_hash:
            raise ValueError("The stored QR token no longer matches its registry record.")
        output = render_back(card.id, url)
        data = status_for(card.id)
        data.update(market=batch.market, prepared=True,
                    artworkHash=hashlib.sha256(output.read_bytes()).hexdigest())
        save_status(card.id, data)


def submit(db, *, client=None):
    check_local()
    key = test_secret()
    prepare(db)
    for batch, sale, card in fixtures(db):
        data = status_for(card.id)
        if data.get("lobId"):
            card.provider_ref = data["lobId"]
            postcards.record_event(db, card, "Lob test proof created", data["lobId"])
            verify_proof(card, data, client=client)
            continue
        now = datetime.now(timezone.utc)
        if data.get("attemptedAt") and data.get("requestVersion") != 2:
            if data.get("priorRejection") != "failed_deliverability_strictness":
                raise ValueError("Reconcile the previous fictional-address request before retrying.")
            data.pop("attemptedAt")
        if data.get("attemptedAt") and now - datetime.fromisoformat(data["attemptedAt"]) >= timedelta(hours=23):
            raise ValueError("A previous Lob attempt is too old to retry safely. Reconcile it in Lob Test first.")
        data.setdefault("attemptedAt", now.isoformat())
        street, zip_code = SHOWROOMS[batch.market]
        data.update(requestVersion=2, mailingLabel=f"{street}, {batch.market}, VA {zip_code}")
        save_status(card.id, data)
        form = {
            "description": "Thread fictional postcard proof v5 – " + batch.market,
            "size": "4x6", "use_type": "marketing",
            "to[name]": "Fictional Test Recipient",
            "to[address_line1]": street,
            "to[address_city]": batch.market, "to[address_state]": "VA",
            "to[address_zip]": zip_code,
            "from[name]": "TXTUR",
            "from[address_line1]": SHOWROOMS["Roanoke"][0],
            "from[address_city]": "Roanoke", "from[address_state]": "VA",
            "from[address_zip]": SHOWROOMS["Roanoke"][1],
        }
        path = PROOFS / card.id / "back.png"
        try:
            with FRONT.open("rb") as front, path.open("rb") as back:
                post = client.post if client else httpx.post
                response = post(API, auth=(key, ""), data=form, files={
                    "front": ("front.png", front, "image/png"),
                    "back": ("back.png", back, "image/png"),
                }, headers={"Idempotency-Key": "thread-proof-" + card.id + "-showroom-layout5"}, timeout=60)
        except httpx.RequestError as exc:
            raise ValueError("Lob Test did not confirm the request. Retry safely from Thread.") from exc
        if not response.is_success:
            raise ValueError(f"Lob Test rejected the {batch.market} proof (HTTP {response.status_code}). Check Lob API Logs.")
        result = response.json()
        lob_id, proof = result.get("id"), result.get("url")
        if not isinstance(lob_id, str) or not lob_id.startswith("psc_"):
            raise ValueError("Lob returned an unexpected postcard response. Reconcile it before retrying.")
        data["lobId"] = lob_id
        if isinstance(proof, str) and urlsplit(proof).scheme == "https":
            data["proofUrl"] = proof
        save_status(card.id, data)
        card.provider_ref = lob_id
        postcards.record_event(db, card, "Lob test proof created", lob_id)
        verify_proof(card, data, client=client)


def verify_proof(card, data, *, client=None):
    """Decode the returned proof itself once Lob has finished rendering."""
    if data.get("proofVerified"):
        return
    proof_url = data.get("proofUrl", "")
    parsed = urlsplit(proof_url)
    host = parsed.hostname or ""
    if parsed.scheme != "https" or not (
        host == "lob-assets.com" or host.endswith(".lob-assets.com") or
        host.endswith(".lob.com") or host.endswith(".amazonaws.com") or host.endswith(".cloudfront.net")
    ):
        return
    try:
        get = client.get if client else httpx.get
        result = get(proof_url, timeout=15, follow_redirects=False)
        if not result.is_success or not result.content.startswith(b"%PDF"):
            return
        import pymupdf
        import zxingcpp
        from PIL import Image

        expected = settings.base_url.rstrip("/") + "/w/" + postcards.token_for(card.id)
        codes = []
        with pymupdf.open(stream=result.content, filetype="pdf") as document:
            for page in document:
                pixels = page.get_pixmap(dpi=300, alpha=False)
                image = Image.frombytes("RGB", (pixels.width, pixels.height), pixels.samples)
                codes.extend(barcode.text for barcode in zxingcpp.read_barcodes(
                    image, formats=zxingcpp.BarcodeFormat.QRCode))
        (PROOFS / card.id / "lob-proof.pdf").write_bytes(result.content)
        data["proofVerified"] = codes == [expected]
        save_status(card.id, data)
    except (httpx.HTTPError, OSError, ValueError, RuntimeError):
        # Lob may still be rendering. Keep the returned ID for a safe retry.
        return


def proof_zip(db):
    check_local()
    output = BytesIO()
    with ZipFile(output, "w") as bundle:
        bundle.write(FRONT, "front.png")
        for batch, _, card in fixtures(db):
            if card is None or not status_for(card.id).get("prepared"):
                raise ValueError("Prepare the fictional postcard artwork first.")
            bundle.write(PROOFS / card.id / "back.png", batch.market + "-back.png")
            pdf = PROOFS / card.id / "lob-proof.pdf"
            if pdf.is_file():
                bundle.write(pdf, batch.market + "-Lob-TEST-proof.pdf")
    return output.getvalue()
