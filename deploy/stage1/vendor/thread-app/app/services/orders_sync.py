"""Order sync from Airtable (furniture production detail) and Shopify (all orders).

Airtable: Txtur Ops & Data → Active Orders. One row per line item; rows share the Shopify order number.
Shopify: Admin GraphQL API. Order header + line items for everything (cash & carry included).
Both write into Order / OrderLine keyed on the Shopify order number, so the two sources merge.
"""
from __future__ import annotations

import logging
import re
import time
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import httpx
from sqlalchemy import func
from sqlalchemy.orm import Session

from ..config import settings
from ..models import LOB, Contact, IntegrationState, Order, OrderLine, utcnow
from .contacts import find_or_create_contact, norm_email, norm_phone

log = logging.getLogger(__name__)
TZ = ZoneInfo(settings.timezone)

# ---- Airtable field map (Txtur Ops & Data / Active Orders) ----
AT_BASE = "app0XMkG4uX35gfSt"
AT_TABLE = "tbl0Jax06Mf1fsU5P"
AT = {
    "shopify_no": "fld1GqkhvVHj5sl67",
    "customer_name": "fldiSPGQDQWGEK9rA",
    "customer_email": "fldf0JG86nVop3aDt",
    "customer_phone": "fldUkKWMvs3UazCR6",
    "status_master": "fldFFFLphVP2R03pO",
    "entry_status": "fld3leffdc9XXte4F",
    "delivery_status": "fldk2deXJjrGEeAvo",
    "delivery_date": "fldCxhmdrokEW6HS5",
    "delivery_type": "fldM3bZXhFoelODLu",
    "delivery_address": "fld1L6x4dUUDJ7QvN",
    "order_finalized": "fldnXq6VPQpN0u6tT",
    "paid_date": "fldtTtZXzN0HXx7Rw",
    "need_date": "fldUfL5vvJJkmZB09",
    "sold_location": "fldCjlMfNSJrslbVx",
    "sales_contact": "fld0hse8mz9fIvqQE",
    "product_name": "fldkaKmS1xS7PLOim",
    "qty": "fldq9IsehcwJDVZWa",
    "sold_unit": "fldCe7cwOuv5jj3iq",
    "sold_total": "fldmwTjazDqW5WKIL",
    "so_number": "fldsp1EZefyIEmX4r",
    "fabric_status": "fld65gyGLMe6EhspK",
    "fabric_status_raw": "fldHQv3XDdZJ5QGIu",
    "fabric_eta": "fldGbBpXYgefofqE0",
    "payment": "fldVYItbnZjrLvhig",
    "customizations": "fldHT2Qh7mNddaScW",
    "delivery_notes": "fldQediyk5JSZkNKy",
    "customer_notes": "fldQ0Q6OT7AA6PjDq",
    "status_modified": "flduiYAXHLsXGyCOz",
    "photo": "fld3Baz9OT30fIvfm",
}
# rough ordering so an order shows its least-finished line as the header status
STATUS_RANK = ["Archive", "Delivered", "Picked Up", "Fulfilled", "Warehouse Received", "RTD", "Production Complete",
               "In Production", "Sent to Plant", "Chervan Ack", "Fabric", "Ordered", "Pending"]


def _state(db: Session, key: str) -> IntegrationState:
    st = db.get(IntegrationState, key)
    if not st:
        st = IntegrationState(key=key, stats={})
        db.add(st)
        db.flush()
    return st


def _sel(v):
    """Airtable select values arrive as {'name': ...} or [{'name': ...}] or plain strings."""
    if v is None:
        return None
    if isinstance(v, dict):
        return v.get("name")
    if isinstance(v, list):
        names = [(x.get("name") if isinstance(x, dict) else str(x)) for x in v if x]
        return ", ".join(n for n in names if n) or None
    return str(v)


def _dt(v) -> datetime | None:
    if not v:
        return None
    try:
        if len(v) == 10:
            return datetime.fromisoformat(v).replace(tzinfo=TZ)
        return datetime.fromisoformat(v.replace("Z", "+00:00"))
    except Exception:  # noqa: BLE001
        return None


def _num(v) -> float | None:
    try:
        return float(v) if v not in (None, "") else None
    except (TypeError, ValueError):
        return None


def _s(v, n: int) -> str | None:
    v = (str(v).strip() if v is not None else "") or None
    return v[:n] if v else None


def _order_no(v) -> str | None:
    """Normalize 'Shopify # /Chervan P.O.#' → digits of the Shopify order number."""
    s = str(v or "").strip()
    m = re.search(r"#?\s*(\d{3,7})", s)
    return m.group(1) if m else (s or None)


def _rank(status: str | None) -> int:
    s = status or ""
    for i, k in enumerate(STATUS_RANK):
        if k.lower() in s.lower():
            return i
    return len(STATUS_RANK)


def _attach_contact(db: Session, order: Order, name: str | None, email: str | None, phone: str | None) -> None:
    email, phone = norm_email(email), norm_phone(phone)
    if not (email or phone):
        return
    first, _, last = (name or "").strip().partition(" ")
    try:
        c, created = find_or_create_contact(db, first_name=first, last_name=last, email=email, phone=phone,
                                            source="Order import")
    except ValueError:
        return
    order.contact_id = c.id
    c.is_furniture_customer = c.is_furniture_customer or order.category == "furniture"


def recompute_contact_spend(db: Session, contact_ids: set[int]) -> None:
    """Retail spend = paid orders (furniture + cash & carry), excluding refunded/cancelled/voided.
    The Furniture customer flag comes only from furniture orders."""
    db.flush()
    bad = ("refunded", "cancelled", "voided")
    for cid in contact_ids:
        c = db.get(Contact, cid)
        if not c:
            continue
        total, n, first, last = (db.query(func.coalesce(func.sum(Order.total), 0), func.count(Order.id),
                                          func.min(Order.placed_at), func.max(Order.placed_at))
                                 .filter(Order.contact_id == cid, Order.kind == "order",
                                         Order.category.in_(("furniture", "retail")),
                                         ~func.coalesce(Order.financial_status, "").in_(bad)).one())
        c.spend_retail_calc = float(total) if n else None
        c.order_count = int(n)
        c.first_order_at, c.last_order_at = first, last
        has_furniture = db.query(Order.id).filter(Order.contact_id == cid, Order.category == "furniture",
                                                  ~func.coalesce(Order.financial_status, "").in_(bad)).first()
        if has_furniture:
            c.is_furniture_customer = True


# =====================================================================================
# Airtable
# =====================================================================================

def _airtable_pages(since: datetime | None):
    """Yield record pages from Active Orders. Incremental via LAST_MODIFIED_TIME when we have a cursor."""
    headers = {"Authorization": f"Bearer {settings.airtable_token}"}
    params: dict = {"pageSize": 100, "returnFieldsByFieldId": "true"}
    params["fields[]"] = list(AT.values())
    if since:
        iso = since.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")
        params["filterByFormula"] = f"IS_AFTER(LAST_MODIFIED_TIME(), '{iso}')"
    url = f"https://api.airtable.com/v0/{settings.airtable_base or AT_BASE}/{settings.airtable_table or AT_TABLE}"
    offset = None
    with httpx.Client(timeout=60) as c:
        while True:
            q = dict(params)
            if offset:
                q["offset"] = offset
            r = c.get(url, headers=headers, params=q)
            if r.status_code == 429:
                time.sleep(30)
                continue
            r.raise_for_status()
            data = r.json()
            yield data.get("records", [])
            offset = data.get("offset")
            if not offset:
                break
            time.sleep(0.25)  # 5 req/s limit


def sync_airtable(db: Session, full: bool = False) -> dict:
    if not settings.airtable_token:
        raise RuntimeError("AIRTABLE_TOKEN is not set")
    st = _state(db, "airtable_orders")
    st.last_run_at = utcnow()
    db.commit()
    since = None if full or not st.last_success_at else st.last_success_at - timedelta(minutes=10)
    stats = {"records": 0, "orders": 0, "lines": 0, "no_order_number": 0}
    touched_orders: dict[str, Order] = {}
    touched_contacts: set[int] = set()
    try:
        stats["errors"] = 0
        for page in _airtable_pages(since):
            for rec in page:
              try:
                f = rec.get("fields", {})
                stats["records"] += 1
                ono = _order_no(f.get(AT["shopify_no"]))
                if not ono:
                    stats["no_order_number"] += 1
                    continue
                order = touched_orders.get(ono) or db.query(Order).filter(Order.order_number == ono).first()
                if not order:
                    order = Order(order_number=ono, kind="order", category="furniture", lob=LOB.b2c)
                    db.add(order)
                    db.flush()
                    stats["orders"] += 1
                touched_orders[ono] = order
                order.category = "furniture"
                order.customer_name = _s(f.get(AT["customer_name"]), 255) or order.customer_name
                order.customer_email = norm_email(f.get(AT["customer_email"])) or order.customer_email
                order.customer_phone = norm_phone(f.get(AT["customer_phone"])) or order.customer_phone
                order.placed_at = order.placed_at or _dt(f.get(AT["order_finalized"]))
                order.paid_at = _dt(f.get(AT["paid_date"])) or order.paid_at
                order.location = _sel(f.get(AT["sold_location"])) or order.location
                order.sales_contact = _sel(f.get(AT["sales_contact"])) or order.sales_contact
                order.payment_status = _sel(f.get(AT["payment"])) or order.payment_status
                order.delivery_type = _sel(f.get(AT["delivery_type"])) or order.delivery_type
                order.delivery_address = f.get(AT["delivery_address"]) or order.delivery_address
                notes = " · ".join(x for x in (f.get(AT["customer_notes"]), f.get(AT["delivery_notes"])) if x)
                order.notes = notes or order.notes
                order.airtable_synced_at = utcnow()

                line = db.query(OrderLine).filter(OrderLine.source == "airtable", OrderLine.external_id == rec["id"]).first()
                if not line:
                    line = OrderLine(order_id=order.id, source="airtable", external_id=rec["id"])
                    db.add(line)
                    stats["lines"] += 1
                line.order_id = order.id
                line.product_name = _s(f.get(AT["product_name"]), 255)
                line.qty = int(f.get(AT["qty"]) or 0) or None
                line.unit_price = _num(f.get(AT["sold_unit"]))
                line.total = _num(f.get(AT["sold_total"]))
                line.so_number = _s(f.get(AT["so_number"]), 120)
                line.status_master = _sel(f.get(AT["status_master"]))
                line.entry_status = _sel(f.get(AT["entry_status"]))
                line.delivery_status = _sel(f.get(AT["delivery_status"]))
                line.delivery_date = _dt(f.get(AT["delivery_date"]))
                line.need_date = _dt(f.get(AT["need_date"]))
                line.fabric_status = f.get(AT["fabric_status"]) or _sel(f.get(AT["fabric_status_raw"]))
                line.fabric_eta = _dt(f.get(AT["fabric_eta"]))
                line.customizations = f.get(AT["customizations"])
                photos = f.get(AT["photo"])
                if isinstance(photos, list) and photos and isinstance(photos[0], dict):
                    line.photo_url = (photos[0].get("thumbnails", {}).get("large") or {}).get("url") or photos[0].get("url")
                line.status_changed_at = _dt(f.get(AT["status_modified"]))
                line.raw = {k: v for k, v in f.items() if k != AT["photo"]}
                db.flush()
              except Exception as e:  # noqa: BLE001
                db.rollback()
                stats["errors"] += 1
                log.warning("airtable record %s skipped: %s", rec.get("id"), str(e)[:200])
                # rollback dropped in-memory refs; rebuild the touched map from DB on next use
                touched_orders = {k: db.merge(v) for k, v in touched_orders.items()}
            db.commit()

        # roll line status up to the order header and attach contacts
        for order in touched_orders.values():
            db.refresh(order)
            lines = order.lines
            if lines:
                worst = max(lines, key=lambda l: _rank(l.status_master))
                order.status_master = worst.status_master
                order.delivery_status = max(lines, key=lambda l: _rank(l.delivery_status)).delivery_status
                dd = [l.delivery_date for l in lines if l.delivery_date]
                order.delivery_date = max(dd) if dd else None
                nd = [l.need_date for l in lines if l.need_date]
                order.need_date = max(nd) if nd else None
                fs = [l.fabric_status for l in lines if l.fabric_status]
                order.fabric_status = fs[0] if fs else None
                fe = [l.fabric_eta for l in lines if l.fabric_eta]
                order.fabric_eta = max(fe) if fe else None
                if order.shopify_synced_at is None:  # Shopify is the authority on money when present
                    order.subtotal = sum(float(l.total or 0) for l in lines) or None
                    order.total = order.subtotal
            if not order.contact_id:
                _attach_contact(db, order, order.customer_name, order.customer_email, order.customer_phone)
            if order.contact_id:
                touched_contacts.add(order.contact_id)
        recompute_contact_spend(db, touched_contacts)
        st.last_success_at = st.last_run_at
        st.last_error = None
        st.stats = stats
        db.commit()
    except Exception as e:  # noqa: BLE001
        db.rollback()
        st = _state(db, "airtable_orders")
        st.last_error = f"{type(e).__name__}: {e}"[:2000]
        db.commit()
        log.exception("airtable sync failed")
        raise
    return stats


# =====================================================================================
# Shopify (Admin GraphQL)
# =====================================================================================

SHOPIFY_QUERY = """
query($cursor: String, $q: String) {
  orders(first: 50, after: $cursor, query: $q, sortKey: UPDATED_AT) {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name legacyResourceId createdAt processedAt updatedAt cancelledAt
      displayFinancialStatus displayFulfillmentStatus
      email phone
      customer { id firstName lastName email phone }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      currentSubtotalPriceSet { shopMoney { amount } }
      sourceName tags note
      retailLocation { name }
      shippingAddress { address1 city provinceCode zip }
      fulfillments { createdAt }
      lineItems(first: 50) { nodes { id name sku quantity originalUnitPriceSet { shopMoney { amount } } discountedTotalSet { shopMoney { amount } } } }
    }
  }
}"""


_shopify_token_cache: dict = {"token": None, "expires": 0.0}


def _shop_host() -> str:
    h = settings.shopify_shop.strip().replace("https://", "").replace("http://", "").strip("/")
    return h if "." in h else f"{h}.myshopify.com"


def shopify_access_token() -> str:
    """Legacy shpat_ token if configured; otherwise a Dev Dashboard client-credentials token (24h, cached)."""
    if settings.shopify_token:
        return settings.shopify_token
    if not (settings.shopify_client_id and settings.shopify_client_secret):
        raise RuntimeError("Set SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (or SHOPIFY_TOKEN)")
    if _shopify_token_cache["token"] and time.time() < _shopify_token_cache["expires"] - 300:
        return _shopify_token_cache["token"]
    r = httpx.post(f"https://{_shop_host()}/admin/oauth/access_token",
                   data={"grant_type": "client_credentials", "client_id": settings.shopify_client_id,
                         "client_secret": settings.shopify_client_secret}, timeout=30)
    if r.status_code >= 300:
        raise RuntimeError(f"Shopify token request failed: {r.status_code} {r.text[:200]}")
    data = r.json()
    _shopify_token_cache["token"] = data["access_token"]
    _shopify_token_cache["expires"] = time.time() + int(data.get("expires_in", 86399))
    return data["access_token"]


def shopify_configured() -> bool:
    return bool(settings.shopify_shop and (settings.shopify_token or (settings.shopify_client_id and settings.shopify_client_secret)))


def _shopify_gql(client: httpx.Client, query: str, variables: dict) -> dict:
    url = f"https://{_shop_host()}/admin/api/2025-07/graphql.json"
    for attempt in range(5):
        r = client.post(url, json={"query": query, "variables": variables},
                        headers={"X-Shopify-Access-Token": shopify_access_token(), "Content-Type": "application/json"})
        if r.status_code == 429:
            time.sleep(2 ** attempt)
            continue
        r.raise_for_status()
        data = r.json()
        if "errors" in data:
            msg = str(data["errors"])[:500]
            if "THROTTLED" in msg:
                time.sleep(2 ** attempt)
                continue
            raise RuntimeError(msg)
        return data["data"]
    raise RuntimeError("Shopify throttled repeatedly")


def sync_shopify(db: Session, full: bool = False) -> dict:
    if not shopify_configured():
        raise RuntimeError("Shopify is not configured (SHOPIFY_SHOP + client id/secret)")
    st = _state(db, "shopify_orders")
    st.last_run_at = utcnow()
    db.commit()
    since = None if full or not st.last_success_at else st.last_success_at - timedelta(minutes=10)
    q = f"updated_at:>={since.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}" if since else None
    stats = {"orders": 0, "new_orders": 0, "lines": 0}
    touched_contacts: set[int] = set()
    try:
        cursor = None
        with httpx.Client(timeout=60) as c:
            while True:
                data = _shopify_gql(c, SHOPIFY_QUERY, {"cursor": cursor, "q": q})
                for o in data["orders"]["nodes"]:
                    stats["orders"] += 1
                    ono = _order_no(o["name"])
                    order = db.query(Order).filter((Order.shopify_id == o["legacyResourceId"]) | (Order.order_number == ono)).first()
                    if not order:
                        order = Order(order_number=ono, kind="order", category="retail", lob=LOB.b2c)
                        db.add(order)
                        db.flush()
                        stats["new_orders"] += 1
                    order.shopify_id = o["legacyResourceId"]
                    order.order_number = order.order_number or ono
                    cust = o.get("customer") or {}
                    order.customer_name = order.customer_name or " ".join(x for x in (cust.get("firstName"), cust.get("lastName")) if x) or None
                    order.customer_email = norm_email(o.get("email") or cust.get("email")) or order.customer_email
                    order.customer_phone = norm_phone(o.get("phone") or cust.get("phone")) or order.customer_phone
                    order.placed_at = _dt(o.get("processedAt") or o.get("createdAt")) or order.placed_at
                    order.total = _num((o.get("currentTotalPriceSet") or {}).get("shopMoney", {}).get("amount"))
                    order.subtotal = _num((o.get("currentSubtotalPriceSet") or {}).get("shopMoney", {}).get("amount"))
                    order.currency = (o.get("currentTotalPriceSet") or {}).get("shopMoney", {}).get("currencyCode") or "USD"
                    order.financial_status = (o.get("displayFinancialStatus") or "").lower() or None
                    order.fulfillment_status = (o.get("displayFulfillmentStatus") or "").lower() or None
                    fl = [f.get("createdAt") for f in (o.get("fulfillments") or []) if f.get("createdAt")]
                    order.fulfilled_at = _dt(max(fl)) if fl else order.fulfilled_at
                    if o.get("cancelledAt"):
                        order.financial_status = "cancelled"
                    loc = (o.get("retailLocation") or {}).get("name")
                    order.location = order.location or loc or ("Web" if (o.get("sourceName") or "") == "web" else None)
                    sa = o.get("shippingAddress") or {}
                    order.delivery_address = order.delivery_address or ", ".join(x for x in (sa.get("address1"), sa.get("city"), sa.get("provinceCode"), sa.get("zip")) if x) or None
                    order.shopify_url = f"https://{_shop_host()}/admin/orders/{o['legacyResourceId']}"
                    order.shopify_synced_at = utcnow()
                    order.raw = {"tags": o.get("tags"), "note": o.get("note"), "source": o.get("sourceName")}
                    # lines from Shopify only when Airtable hasn't supplied furniture lines
                    if not any(l.source == "airtable" for l in order.lines):
                        for li in o["lineItems"]["nodes"]:
                            line = db.query(OrderLine).filter(OrderLine.source == "shopify", OrderLine.external_id == li["id"]).first()
                            if not line:
                                line = OrderLine(order_id=order.id, source="shopify", external_id=li["id"])
                                db.add(line)
                                stats["lines"] += 1
                            line.product_name, line.sku, line.qty = li.get("name"), li.get("sku"), li.get("quantity")
                            line.unit_price = _num((li.get("originalUnitPriceSet") or {}).get("shopMoney", {}).get("amount"))
                            line.total = _num((li.get("discountedTotalSet") or {}).get("shopMoney", {}).get("amount"))
                            line.delivery_status = order.fulfillment_status
                    if not order.contact_id:
                        _attach_contact(db, order, order.customer_name, order.customer_email, order.customer_phone)
                    if order.contact_id:
                        touched_contacts.add(order.contact_id)
                db.commit()
                pi = data["orders"]["pageInfo"]
                if not pi["hasNextPage"]:
                    break
                cursor = pi["endCursor"]
        recompute_contact_spend(db, touched_contacts)
        st.last_success_at = st.last_run_at
        st.last_error = None
        st.stats = stats
        db.commit()
    except Exception as e:  # noqa: BLE001
        db.rollback()
        st = _state(db, "shopify_orders")
        st.last_error = f"{type(e).__name__}: {e}"[:2000]
        db.commit()
        log.exception("shopify sync failed")
        raise
    return stats
