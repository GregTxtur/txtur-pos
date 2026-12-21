"""Refresh hosted Thread's customer history from Shopify and the CRM's synced Airtable orders. Read-only.

    cd /opt/txtur-crm && PYTHONPATH=/opt/txtur-crm .venv/bin/python <release>/hosted_import.py <imports folder>
"""
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]  # The snapshot script sits beside this file on the server.

SHOWROOM = re.compile(r"richmond|roanoke", re.I)


def attribution(orders):
    """Original seller, showroom and delivery date by Shopify order. Unknown facts are left out."""
    result = {}
    for shopify_id, seller, location, fulfilled, delivered in orders:
        digits = re.search(r"\d+\Z", shopify_id or "")
        if not digits:
            continue
        showroom = SHOWROOM.search(location or "")
        facts = {"originalSeller": (seller or "").strip(),
                 "showroom": showroom[0].title() if showroom else "",
                 # An Airtable delivery date is a plan until Shopify marks the order fulfilled.
                 "deliveredAt": delivered.date().isoformat() if delivered and fulfilled == "fulfilled" else ""}
        result["gid://shopify/Order/" + digits[0]] = facts
    return result


def main(folder):
    import shopify_comms_snapshot
    from sqlalchemy import select
    from app.db import SessionLocal
    from app.models import Order

    os.umask(0o027)
    shopify_comms_snapshot.main(folder / "shopify-snapshot.private.js")
    (folder / "shopify-snapshot.private.js").chmod(0o640)
    with SessionLocal() as db:
        facts = attribution(db.execute(select(
            Order.shopify_id, Order.sales_contact, Order.location, Order.fulfillment_status, Order.delivery_date,
        ).where(Order.shopify_id.is_not(None), Order.kind == "order")).all())
    staging = folder / "sales-growth-orders.partial"
    staging.write_text("window.threadGrowthOrders=" + json.dumps(facts) + ";\n", encoding="utf-8")
    os.replace(staging, folder / "sales-growth-orders.private.js")
    print(f"{len(facts)} orders with seller, showroom or delivery details")


if __name__ == "__main__":
    sys.argv, target = sys.argv[:1], Path(sys.argv[1])
    main(target)
