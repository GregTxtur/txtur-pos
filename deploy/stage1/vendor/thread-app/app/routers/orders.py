from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import APIRouter, Depends, Form, HTTPException, Request
from fastapi.responses import RedirectResponse
from sqlalchemy import or_
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import current_user, require_role
from ..models import Contact, Deal, Order, User
from ..services.orders_sync import recompute_contact_spend
from ..templating import templates

router = APIRouter(prefix="/orders")


@router.get("", name="orders")
def list_orders(request: Request, q: str = "", cat: str = "", open_only: bool = False, page: int = 1, paid_only: bool = False,
                user: User = Depends(current_user), db: Session = Depends(get_db)):
    per = 50
    query = db.query(Order).options(joinedload(Order.contact)).filter(Order.kind == "order")
    if q.strip():
        like = f"%{q.strip().lstrip('#')}%"
        query = query.filter(or_(Order.order_number.ilike(like), Order.customer_name.ilike(like),
                                 Order.customer_email.ilike(like), Order.sales_contact.ilike(like)))
    if cat in ("furniture", "retail", "hospitality"):
        query = query.filter(Order.category == cat)
    if paid_only:
        query = query.filter(Order.financial_status.ilike("paid"))
    if open_only:
        query = query.filter(Order.category == "furniture",
                             ~or_(Order.delivery_status.ilike("%delivered%"), Order.status_master.ilike("%archive%"),
                                  Order.status_master.ilike("%fulfilled%")))
    total = query.count()
    rows = query.order_by(Order.placed_at.desc().nullslast(), Order.id.desc()).offset((page - 1) * per).limit(per).all()
    return templates.TemplateResponse(request, "orders.html", {
        "user": user, "orders": rows, "q": q, "cat": cat, "open_only": open_only, "page": page, "per": per,
        "total": total, "has_more": page * per < total, "paid_only": paid_only,
        "quotes_enabled": bool(os.environ.get("TXTUR_POS_QUOTES_DIR"))})


def quote_view(record: dict) -> dict:
    cart = record["cart"]
    pricing = record.get("pricing") or {}
    net_lines = pricing.get("lineNets", [])
    lines = cart["lines"]
    for index, line in enumerate(lines):
        line["quantity"] = line.get("quantity") or 1
        line["net"] = net_lines[index] / 100 if index < len(net_lines) else None
    delivery = cart.get("deliveryFee") if cart.get("fulfillment") == "delivery" else 0
    record["delivery_net"] = pricing["deliveryNet"] / 100 if delivery is not None and "deliveryNet" in pricing else delivery
    if record.get("tax") is not None and record["delivery_net"] is not None:
        record["total"] = record["subtotal"] + record["tax"] + record["delivery_net"]
    return record


@router.get("/quotes", name="pos_quotes")
def pos_quotes(request: Request, q: str = "", page: int = 1, user: User = Depends(current_user)):
    directory = os.environ.get("TXTUR_POS_QUOTES_DIR")
    if not directory:
        raise HTTPException(404)
    term = q.strip().casefold()
    records = []
    for path in Path(directory).glob("QT-*.json"):
        try:
            record = json.loads(path.read_text())
            customer = record["cart"]["customer"]
            staff = record.get("staff") or {}
            values = (record["number"], customer.get("name"), customer.get("email"),
                      customer.get("phone"), staff.get("name"), staff.get("email"))
            if not term or any(term in str(value or "").casefold() for value in values):
                records.append(quote_view(record))
        except (OSError, ValueError, KeyError, TypeError, AttributeError):
            continue
    records.sort(key=lambda record: record.get("updatedAt", ""), reverse=True)
    per_page = 25
    page = max(1, page)
    return templates.TemplateResponse(request, "pos_quotes.html", {
        "user": user, "quotes": records[(page - 1) * per_page:page * per_page], "q": q, "page": page,
        "has_more": page * per_page < len(records),
    })


@router.get("/{order_id}", name="order")
def order_detail(request: Request, order_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    o = db.get(Order, order_id)
    if not o:
        raise HTTPException(404)
    deals = db.query(Deal).options(joinedload(Deal.pipeline), joinedload(Deal.stage)).filter(
        Deal.contact_id == o.contact_id).order_by(Deal.opened_at.desc()).all() if o.contact_id else []
    return templates.TemplateResponse(request, "order.html", {"user": user, "o": o, "deals": deals})


@router.post("/{order_id}/link", name="order_link")
def order_link(request: Request, order_id: int, contact_id: int | None = Form(None), deal_id: int | None = Form(None),
               user: User = Depends(require_role("sales", "ops")), db: Session = Depends(get_db)):
    """Manually attach an order to a contact and/or deal when matching by email/phone didn't find it."""
    o = db.get(Order, order_id)
    if not o:
        raise HTTPException(404)
    touched = set()
    if contact_id and db.get(Contact, contact_id):
        if o.contact_id:
            touched.add(o.contact_id)
        o.contact_id = contact_id
        touched.add(contact_id)
    if deal_id is not None:
        d = db.get(Deal, deal_id) if deal_id else None
        o.deal_id = d.id if d else None
        if d and not o.contact_id:
            o.contact_id = d.contact_id
            touched.add(d.contact_id)
    recompute_contact_spend(db, {t for t in touched if t})
    db.commit()
    return RedirectResponse(request.url_for("order", order_id=o.id), status_code=303)
