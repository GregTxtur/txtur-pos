"""Bring Shopify sales into hosted Thread within seconds. Read-only, and runs beside the nightly import.

A small check every few seconds asks Shopify for the latest order, draft and customer change. Only when one
moved does it read the changed records, merge them into the snapshot and add them to a journal for open pages.
"""
import json
import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import hosted_import  # Also puts the snapshot script on the path.
from hosted_import import only_writer, read_snapshot, replace_file

RESOURCES = ("customers", "draftOrders", "orders")
LATEST = "{" + " ".join(f"{name}(first: 1, sortKey: UPDATED_AT, reverse: true) {{ nodes {{ id updatedAt }} }}"
                         for name in RESOURCES) + "}"
EVERY, AFTER_ERROR = 5, 60
OVERLAP = timedelta(minutes=5)
JOURNAL_DAYS = timedelta(days=7)


def iso(moment):
    return moment.astimezone(timezone.utc).isoformat()


def merge(snapshot, fetched):
    """Update the snapshot in place and return only the records that differ."""
    changes = {}
    for resource, rows in fetched.items():
        current = {row["id"]: row for row in snapshot[resource]}
        changed = []
        for row in rows:
            done = resource == "draftOrders" and row["status"] == "COMPLETED"
            if (row["id"] not in current) if done else current.get(row["id"]) == row:
                continue
            changed.append(row)
            if done:
                del current[row["id"]]
            else:
                current[row["id"]] = row
        if changed:
            snapshot[resource] = list(current.values())
            changes[resource] = changed
    return changes


def save(folder, fetched, now):
    with only_writer(folder):
        path = folder / "shopify-snapshot.private.js"
        snapshot = read_snapshot(path)
        changes = merge(snapshot, fetched)
        if not changes:
            return changes
        snapshot["syncedAt"] = iso(now)
        journal = folder / "shopify-changes.json"
        kept = json.loads(journal.read_text(encoding="utf-8")) if journal.exists() else []
        kept = [entry for entry in kept if entry["at"] > iso(now - JOURNAL_DAYS)]
        # Journal first: a page that loads the older snapshot still picks the change up.
        replace_file(journal, json.dumps([*kept, {"at": iso(now), **changes}]))
        replace_file(path, "window.threadShopifySnapshot = " + json.dumps(snapshot) + ";\n")
        return changes


def check(client, query, fetch, folder, seen):
    """One look at Shopify. Returns what was seen, or the earlier value when a change is not readable yet."""
    data = query(client, LATEST, {})
    latest = {name: data[name]["nodes"][0] if data[name]["nodes"] else None for name in RESOURCES}
    moved = [name for name in RESOURCES if latest[name] and latest[name] != (seen or {}).get(name)]
    if not moved:
        return latest
    now = datetime.now(timezone.utc)
    snapshot = read_snapshot(folder / "shopify-snapshot.private.js")
    fetched, handled = {}, dict(latest)
    for name in moved:
        # Go back to the last change already handled; after a restart, to the snapshot itself.
        before = ((seen or {}).get(name) or {}).get("updatedAt") or snapshot["syncedAt"]
        since = (datetime.fromisoformat(before.replace("Z", "+00:00")) - OVERLAP).strftime("%Y-%m-%dT%H:%M:%SZ")
        fetched[name] = fetch(client, name, include_address=name in snapshot["addressCoverage"], since=since)
        # Shopify's search can trail a change by a moment. Look again until it returns the record.
        if latest[name]["updatedAt"] > since and all(row["id"] != latest[name]["id"] for row in fetched[name]):
            handled[name] = (seen or {}).get(name)
    changes = save(folder, fetched, now)
    if changes:
        print("Updated " + ", ".join(f"{len(rows)} {name}" for name, rows in changes.items()), flush=True)
    return handled


def main(folder):
    os.umask(0o027)
    hosted_import.use_register_connection()
    import httpx
    from app.services.orders_sync import _shopify_gql
    from shopify_comms_snapshot import fetch_records

    seen = None
    with httpx.Client(timeout=30) as client:
        while True:
            try:
                seen = check(client, _shopify_gql, fetch_records, folder, seen)
                time.sleep(EVERY)
            except (httpx.HTTPError, RuntimeError, OSError, ValueError, KeyError) as error:
                print("Shopify check failed: " + type(error).__name__, flush=True)
                time.sleep(AFTER_ERROR)


if __name__ == "__main__":
    main(Path(sys.argv[1]))
