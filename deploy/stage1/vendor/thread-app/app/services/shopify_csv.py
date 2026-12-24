"""Import Shopify's standard Orders → Export CSV into Order / OrderLine.

Shopify writes one row per line item; only the first row of an order carries the header fields
(Email, Financial Status, Total, Created at, …). Rows are grouped by the 'Name' column (#1234).
Merges with Airtable-sourced furniture orders on the order number; Shopify is the authority on money.
"""
from __future__ import annotations

import hashlib
import re
from datetime import datetime
from zoneinfo import ZoneInfo

from sqlalchemy.orm import Session

from ..config import settings
from ..models import LOB, ImportRun, Order, OrderLine, User, utcnow
from .contacts import norm_email, norm_phone
from .orders_sync import _attach_contact, _order_no, recompute_contact_spend

TZ = ZoneInfo(settings.timezone)

REQUIRED = {"Name"}
KNOWN = {"Name", "Email", "Financial Status", "Paid at", "Fulfillment Status", "Fulfilled at", "Currency", "Subtotal",
         "Total", "Created at", "Lineitem quantity", "Lineitem name", "Lineitem price", "Lineitem sku",
         "Lineitem fulfillment status", "Billing Name", "Shipping Name", "Shipping Address1", "Shipping City",
         "Shipping Zip", "Shipping Province", "Shipping Phone", "Phone", "Notes", "Cancelled at", "Location",
         "Employee", "Source", "Id", "Tags", "Billing Phone", "Refunded Amount"}


def looks_like_shopify(headers: list[str]) -> bool:
    return "Name" in headers and "Lineitem name" in headers


def _dt(s: str | None) -> datetime | None:
    s = (s or "").strip()
    if not s:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S %z", "%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S%z", "%Y-%m-%d"):
        try:
            d = datetime.strptime(s, fmt)
            return d if d.tzinfo else d.replace(tzinfo=TZ)
        except ValueError:
            continue
    return None


def _num(s) -> float | None:
    s = re.sub(r"[^0-9.\-]", "", str(s or ""))
    try:
        return float(s) if s else None
    except ValueError:
        return None


def run_shopify_csv(db: Session, *, rows: list[dict], filename: str | None, user: User | None) -> ImportRun:
    run = ImportRun(system="shopify", filename=filename, run_by_id=user.id if user else None, rows_read=len(rows))
    db.add(run)
    errors: list[str] = []
    # group rows by order name, preserving order
    groups: dict[str, list[dict]] = {}
    for r in rows:
        name = (r.get("Name") or "").strip()
        if not name:
            run.skipped += 1
            continue
        groups.setdefault(name, []).append(r)

    touched_contacts: set[int] = set()
    orders_new = orders_upd = lines_new = 0
    for name, grp in groups.items():
        try:
            head = grp[0]
            # some exports put header fields on the first row only; fall back to any row that has them
            def g(field: str) -> str:
                for r in grp:
                    v = (r.get(field) or "").strip()
                    if v:
                        return v
                return ""
            ono = _order_no(name)
            shop_id = g("Id") or None
            order = None
            if shop_id:
                order = db.query(Order).filter(Order.shopify_id == shop_id).first()
            if not order and ono:
                order = db.query(Order).filter(Order.order_number == ono).first()
            if not order:
                order = Order(order_number=ono, kind="order", category="retail", lob=LOB.b2c)
                db.add(order)
                db.flush()
                orders_new += 1
            else:
                orders_upd += 1
            order.shopify_id = shop_id or order.shopify_id
            order.customer_email = norm_email(g("Email")) or order.customer_email
            order.customer_phone = norm_phone(g("Phone") or g("Shipping Phone") or g("Billing Phone")) or order.customer_phone
            order.customer_name = order.customer_name or g("Billing Name") or g("Shipping Name") or None
            order.placed_at = _dt(g("Created at")) or order.placed_at
            order.paid_at = _dt(g("Paid at")) or order.paid_at
            order.fulfilled_at = _dt(g("Fulfilled at")) or order.fulfilled_at
            order.total = _num(g("Total")) if g("Total") else order.total
            order.subtotal = _num(g("Subtotal")) if g("Subtotal") else order.subtotal
            order.currency = g("Currency") or order.currency or "USD"
            order.financial_status = (g("Financial Status") or order.financial_status or "").lower() or None
            order.fulfillment_status = (g("Fulfillment Status") or order.fulfillment_status or "").lower() or None
            if g("Cancelled at"):
                order.financial_status = "cancelled"
            order.location = order.location or g("Location") or ("Web" if g("Source") == "web" else None)
            order.sales_contact = order.sales_contact or g("Employee") or None
            addr = ", ".join(x for x in (g("Shipping Address1"), g("Shipping City"), g("Shipping Province"), g("Shipping Zip")) if x)
            order.delivery_address = order.delivery_address or addr or None
            order.notes = order.notes or g("Notes") or None
            order.shopify_url = f"https://admin.shopify.com/orders/{shop_id}" if shop_id else order.shopify_url
            order.shopify_synced_at = utcnow()
            order.raw = {**(order.raw or {}), "tags": g("Tags"), "source": g("Source")}

            # line items — only when Airtable hasn't supplied furniture lines for this order
            if not any(l.source == "airtable" for l in order.lines):
                for i, r in enumerate(grp):
                    lname = (r.get("Lineitem name") or "").strip()
                    if not lname:
                        continue
                    key = hashlib.sha1(f"{name}|{i}|{lname}".encode()).hexdigest()[:24]
                    line = db.query(OrderLine).filter(OrderLine.source == "shopify", OrderLine.external_id == key).first()
                    if not line:
                        line = OrderLine(order_id=order.id, source="shopify", external_id=key)
                        db.add(line)
                        lines_new += 1
                    line.product_name = lname[:255]
                    line.sku = (r.get("Lineitem sku") or "").strip()[:100] or None
                    q = _num(r.get("Lineitem quantity"))
                    line.qty = int(q) if q else None
                    line.unit_price = _num(r.get("Lineitem price"))
                    line.total = (line.unit_price or 0) * (line.qty or 1) if line.unit_price is not None else None
                    line.delivery_status = (r.get("Lineitem fulfillment status") or "").strip().lower() or order.fulfillment_status
            if not order.contact_id:
                _attach_contact(db, order, order.customer_name, order.customer_email, order.customer_phone)
            if order.contact_id:
                touched_contacts.add(order.contact_id)
            db.flush()
        except Exception as e:  # noqa: BLE001
            db.rollback()
            errors.append(f"Order {name}: {e}")
            if len(errors) > 200:
                errors.append("… further errors suppressed")
                break
    recompute_contact_spend(db, touched_contacts)
    run.contacts_created = orders_new           # reuse columns: "new" = new orders
    run.contacts_matched = orders_upd           # "matched" = orders updated
    run.touchpoints_created = lines_new         # "visits" = line items added
    run.errors = errors
    db.commit()
    return run
