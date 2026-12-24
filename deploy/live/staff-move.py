"""Move the register's staff list into the shared staff list that Thread administers.
  staff-move.py preview <thread-beta folder> <data folder>   # works on a temporary copy; changes nothing
  staff-move.py apply   <thread-beta folder> <data folder>   # does nothing if the move already happened
Prints names, showrooms and administrators. Never prints PINs or their digests.
People listed under "both" showrooms need a home showroom in <data>/registry/staff-showrooms.json: {"email": "Roanoke"}."""
import json
import os
import shutil
import sqlite3
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

mode, code, data = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3])
legacy_file = data / "pos-quotes/staff.json"
registry = data / "registry"
overrides_file = registry / "staff-showrooms.json"
legacy = json.loads(legacy_file.read_text())
overrides = {email.casefold(): market for email, market in
             (json.loads(overrides_file.read_text()) if overrides_file.is_file() else {}).items()}

scratch = None
if mode == "preview":
    scratch = Path(tempfile.mkdtemp(prefix="staff-preview-"))
    with sqlite3.connect(f"file:{registry / 'registry.sqlite'}?mode=ro", uri=True) as live, \
            sqlite3.connect(scratch / "registry.sqlite") as copy:
        live.backup(copy)
    folder = scratch
elif mode == "apply":
    folder = registry
    backup = registry / ("registry.sqlite.before-staff-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S"))
    with sqlite3.connect(registry / "registry.sqlite") as live, sqlite3.connect(backup) as copy:
        live.backup(copy)
    backup.chmod(0o600)
else:
    sys.exit(__doc__)

try:
    os.environ["TXTUR_SALES_PRIVATE_DIR"] = str(folder)
    os.environ["TXTUR_SALES_CONFIG"] = str(folder / "unused.js")
    sys.path.insert(0, str(code))
    import sales_bridge
    import staff_registry

    with sales_bridge.connect() as db:
        if db.execute("SELECT 1 FROM staff_identity LIMIT 1").fetchone():
            print("The staff list has already moved.")
        else:
            unplaced = [person["email"] for person in legacy["users"]
                        if str(person.get("showroom", "")).title() not in staff_registry.MARKETS
                        and person["email"].casefold() not in overrides
                        and not db.execute("SELECT 1 FROM lead_staff WHERE email=?", (person["email"].casefold(),)).fetchone()]
            if unplaced:
                sys.exit("Needs a home showroom in staff-showrooms.json: " + ", ".join(unplaced))
            staff_registry.migrate_legacy(db, legacy, overrides)
        people = staff_registry.profiles(db, True)
        ids = db.execute("SELECT COUNT(*) FROM sales_reference").fetchone()[0]
    old = {person["email"].casefold(): person for person in legacy["users"]}
    for person in people:
        notes = [person["market"], "administrator" if person["admin"] else person["role"]]
        if person["disabled"]:
            notes.append("turned off")
        if not person["hasPin"]:
            notes.append("needs a new PIN")
        if old.get(person["email"], {}).get("admin") and not person["admin"]:
            notes.append("was a register administrator")
        print(f"  {person['name']} <{person['email']}>: {', '.join(notes)}")
    listed = {person["email"] for person in people}
    for email in sorted(staff_registry.recovery_admins() - listed):
        print(f"  {email}: administrator, not on the staff list yet (no register PIN)")
    print(f"{len(people)} staff; {ids} Sales IDs kept")
finally:
    if scratch:
        shutil.rmtree(scratch)
