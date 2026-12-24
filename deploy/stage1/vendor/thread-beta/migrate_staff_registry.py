"""Preview or import the existing private Spec staff file into the shared registry."""
import argparse
import json
import sqlite3
from pathlib import Path
from datetime import datetime, timezone
import os
import staff_registry

parser=argparse.ArgumentParser()
parser.add_argument('--legacy',type=Path,required=True)
parser.add_argument('--registry',type=Path,required=True)
parser.add_argument('--market-overrides',type=Path)
parser.add_argument('--apply',action='store_true')
args=parser.parse_args()
if not args.registry.is_file():raise SystemExit('Use the initialized shared Sales ID registry.')
if args.legacy.stat().st_mode & 0o077:raise SystemExit('The legacy staff file must be private.')
legacy=json.loads(args.legacy.read_text())
overrides=json.loads(args.market_overrides.read_text()) if args.market_overrides else {}
source=sqlite3.connect(args.registry);source.row_factory=sqlite3.Row
source.execute('PRAGMA foreign_keys=ON')
if args.apply:
    backup=args.registry.with_name(args.registry.name+'.before-staff-'+datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%S'))
    with sqlite3.connect(backup) as destination:source.backup(destination)
    os.chmod(backup,0o600)
    db=source
else:
    db=sqlite3.connect(':memory:');db.row_factory=sqlite3.Row
    source.backup(db)
    db.execute('PRAGMA foreign_keys=ON')
with db:
    staff_registry.initialize(db)
    count=staff_registry.migrate_legacy(db,legacy,overrides)
    reset=sum(not person['hasPin'] for person in staff_registry.profiles(db,True))
print(('Imported' if args.apply else 'Preview validated'),count,'staff identities;',reset,'require a four-digit PIN reset.')
if db is not source:db.close()
source.close()
