"""Refresh hosted Thread's customer history from Shopify and the CRM's synced Airtable orders. Read-only.

    cd /opt/txtur-crm && PYTHONPATH=/opt/txtur-crm .venv/bin/python <release>/hosted_import.py <imports folder>
"""
import fcntl
import json
import os
import re
import sys
from contextlib import contextmanager
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent)]  # The snapshot script sits beside this file on the server.

SHOWROOM = re.compile(r"richmond|roanoke", re.I)


def attribution(shopify_orders, airtable_orders):
    """Original seller, showroom and delivery date by Shopify order. Unknown facts are left blank."""
    known = {number: rest for number, *rest in airtable_orders}
    result = {}
    for order in shopify_orders:
        facts = known.get(order["name"].lstrip("#"))
        if not facts:
            continue
        seller, location, delivered = facts
        showroom = SHOWROOM.search(location or "")
        # An Airtable delivery date is a plan until Shopify marks the order fulfilled.
        arrived = delivered and order.get("displayFulfillmentStatus") == "FULFILLED"
        result[order["id"]] = {"originalSeller": (seller or "").strip(),
                               "showroom": showroom[0].title() if showroom else "",
                               "deliveredAt": delivered.date().isoformat() if arrived else ""}
    return result


def use_register_connection():
    """The register keeps the same Shopify settings under its own names."""
    for name, source in (("SHOPIFY_SHOP", "TXTUR_SHOPIFY_STORE"), ("SHOPIFY_CLIENT_ID", "TXTUR_SHOPIFY_CLIENT_ID"),
                         ("SHOPIFY_CLIENT_SECRET", "TXTUR_SHOPIFY_CLIENT_SECRET")):
        if os.environ.get(source) and not os.environ.get(name):
            os.environ[name] = os.environ[source]


@contextmanager
def only_writer(folder):
    """The nightly import and the live updates take turns with the snapshot."""
    with (folder / "import.lock").open("w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield


def replace_file(path, text):
    staging = path.with_suffix(".partial")
    staging.write_text(text, encoding="utf-8")
    staging.chmod(0o640)
    os.replace(staging, path)


def read_snapshot(path):
    return json.loads(path.read_text(encoding="utf-8").split("=", 1)[1].rstrip().rstrip(";"))


def main(folder):
    os.umask(0o027)
    use_register_connection()
    import shopify_comms_snapshot
    from sqlalchemy import select
    from app.db import SessionLocal
    from app.models import Order

    snapshot = folder / "shopify-snapshot.private.js"
    shopify_comms_snapshot.main(snapshot)
    snapshot.chmod(0o640)
    orders = read_snapshot(snapshot)["orders"]
    with SessionLocal() as db:
        facts = attribution(orders, db.execute(select(
            Order.order_number, Order.sales_contact, Order.location, Order.delivery_date,
        ).where(Order.order_number.is_not(None), Order.kind == "order")).all())
    replace_file(folder / "sales-growth-orders.private.js", "window.threadGrowthOrders=" + json.dumps(facts) + ";\n")
    print(f"{len(facts)} orders matched to a seller, showroom or delivery date")


if __name__ == "__main__":
    sys.argv, target = sys.argv[:1], Path(sys.argv[1])
    with only_writer(target):
        main(target)
