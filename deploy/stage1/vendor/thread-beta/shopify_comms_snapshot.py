"""Refresh the private, read-only Shopify snapshot for the local Comms beta."""

import argparse
import getpass
import json
import re
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

import httpx

CUSTOMER = "id displayName"
ADDRESS = "address1 address2 city provinceCode zip countryCodeV2"
MONEY_FIELDS = "{ shopMoney { amount currencyCode } }"
TOTALS = " ".join(field + MONEY_FIELDS for field in (
    "totalPriceSet", "subtotalPriceSet", "totalDiscountsSet", "totalShippingPriceSet", "totalTaxSet",
))
LINE_FIELDS = (
    "id name sku quantity variantTitle customAttributes { key value } "
    f"originalUnitPriceSet {MONEY_FIELDS} discountedTotalSet {MONEY_FIELDS}"
)
LINES = f"lineItems(first: 20) {{ nodes {{ {LINE_FIELDS} }} pageInfo {{ hasNextPage endCursor }} }}"
QUERIES = {
    "customers": CUSTOMER + " createdAt defaultEmailAddress { emailAddress }",
    "draftOrders": f"id name createdAt updatedAt status customer {{ {CUSTOMER} }} {TOTALS} {LINES}",
    "orders": f"id name createdAt processedAt updatedAt cancelledAt displayFinancialStatus "
              f"displayFulfillmentStatus customer {{ {CUSTOMER} }} {TOTALS} {LINES}",
}


def complete_line_items(client, record, query_graphql):
    items = record["lineItems"]
    query = f"""
      query ($id: ID!, $cursor: String) {{
        node(id: $id) {{
          ... on Order {{ lineItems(first: 100, after: $cursor) {{
            nodes {{ {LINE_FIELDS} }} pageInfo {{ hasNextPage endCursor }}
          }} }}
          ... on DraftOrder {{ lineItems(first: 100, after: $cursor) {{
            nodes {{ {LINE_FIELDS} }} pageInfo {{ hasNextPage endCursor }}
          }} }}
        }}
      }}
    """
    while items["pageInfo"]["hasNextPage"]:
        node = query_graphql(client, query, {"id": record["id"], "cursor": items["pageInfo"]["endCursor"]})["node"]
        if not node:
            break
        items["nodes"].extend(node["lineItems"]["nodes"])
        items["pageInfo"] = node["lineItems"]["pageInfo"]



def fetch_records(client, resource, *, include_address=False, since=None):
    """Every record, or with since only those updated from that time on, completed drafts included."""
    from app.services.orders_sync import _shopify_gql

    fields = QUERIES[resource]
    if include_address:
        fields += (f" defaultAddress {{ {ADDRESS} }} addressesV2(first: 10) {{ nodes {{ {ADDRESS} }} "
                   f"pageInfo {{ hasNextPage endCursor }} }}" if resource == "customers"
                   else f" shippingAddress {{ {ADDRESS} }} billingAddress {{ {ADDRESS} }}")
    page_size = 5 if since else 100 if resource == "customers" else 20
    changed = f', query: "updated_at:>=\'{since}\'"' if since else ""
    query = f"""
      query ($cursor: String) {{
        {resource}(first: {page_size}, after: $cursor{changed}) {{
          nodes {{ {fields} }}
          pageInfo {{ hasNextPage endCursor }}
        }}
      }}
    """
    records = {}
    cursor = None
    while True:
        page = _shopify_gql(client, query, {"cursor": cursor})[resource]
        for row in page["nodes"]:
            if resource == "draftOrders" and row["status"] == "COMPLETED" and not since:
                continue
            if row.get("lineItems", {}).get("pageInfo", {}).get("hasNextPage"):
                complete_line_items(client, row, _shopify_gql)
            records[row["id"]] = row
        if not page["pageInfo"]["hasNextPage"]:
            return list(records.values())
        cursor = page["pageInfo"]["endCursor"]


def main(target=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--connect", action="store_true", help="Prompt for the app credentials for this run.")
    args = parser.parse_args()
    if args.connect:
        client_id = input("TXTUR Thread client ID: ").strip()
        secret = getpass.getpass("TXTUR Thread client secret (hidden): ").strip()
        if not all(re.fullmatch(r"[A-Za-z0-9_-]{16,256}", value) for value in (client_id, secret)):
            raise SystemExit("Check that both values came from the TXTUR Thread app.")
        os.environ.update(SHOPIFY_SHOP="txtur-living.myshopify.com", SHOPIFY_TOKEN="",
                          SHOPIFY_CLIENT_ID=client_id, SHOPIFY_CLIENT_SECRET=secret)
    from app.services.orders_sync import shopify_configured

    if not shopify_configured():
        raise SystemExit("Shopify read access is not configured for Thread.")
    snapshot = {}
    denied = []
    address_coverage = []
    with httpx.Client(timeout=60) as client:
        from app.services.orders_sync import _shopify_gql

        installation = _shopify_gql(client, "{ currentAppInstallation { accessScopes { handle } } }", {})
        scopes = {entry["handle"] for entry in installation["currentAppInstallation"]["accessScopes"]}
        for resource in QUERIES:
            try:
                try:
                    snapshot[resource] = fetch_records(client, resource, include_address=True)
                except RuntimeError as exc:
                    error = str(exc).casefold()
                    if not any(marker in error for marker in ("access denied", "access_denied", "not approved", "protected customer")):
                        raise
                    snapshot[resource] = fetch_records(client, resource)
                else:
                    address_coverage.append(resource)
            except RuntimeError as exc:
                error = str(exc).casefold()
                if "access denied" not in error and "access_denied" not in error and "not approved" not in error:
                    raise
                denied.append(resource)
    diagnostic = (target.parent if target else Path(__file__).resolve().parent / "var") / "shopify-read-check.json"
    diagnostic.parent.mkdir(exist_ok=True)
    diagnostic.write_text(json.dumps({key: "access denied" if key in denied else len(snapshot[key])
                                     for key in QUERIES}), encoding="utf-8")
    if not snapshot:
        raise SystemExit("Shopify denied access to customers, draft orders, and orders.")
    snapshot["unavailable"] = denied
    snapshot["addressCoverage"] = address_coverage
    snapshot["allOrdersAccess"] = "read_all_orders" in scopes
    for resource in denied:
        snapshot[resource] = []
    snapshot["draftOrders"] = [draft for draft in snapshot["draftOrders"] if draft["status"] != "COMPLETED"]
    snapshot["syncedAt"] = datetime.now(timezone.utc).isoformat()

    target = target or Path(__file__).resolve().parent / "thread-beta/after-hours/shopify-snapshot.private.js"
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=target.parent, delete=False) as output:
        staging = Path(output.name)
        try:
            output.write("window.threadShopifySnapshot = " + json.dumps(snapshot) + ";\n")
            output.close()
            os.replace(staging, target)
        finally:
            staging.unlink(missing_ok=True)
    labels = {"customers": "customers", "draftOrders": "draft orders", "orders": "orders"}
    imported = [f"{len(snapshot[key])} {labels[key]}" for key in QUERIES if key not in denied]
    if denied:
        imported.append("Shopify denied access to " + ", ".join(labels[key] for key in denied))
    print(". ".join([", ".join(imported[:-1]), imported[-1]]) if denied else ", ".join(imported))


if __name__ == "__main__":
    main()
