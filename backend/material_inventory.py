"""Read-only plant inventory for the existing Spec material catalog."""
import json
import math
import os
import re
import time
import unicodedata
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from threading import Lock
from urllib.parse import urlencode
from urllib.request import Request, urlopen

BASE = 'app0XMkG4uX35gfSt'
TABLE = 'tblTAkoRHdJQqofEG'
ID_FIELD = 'fldiHZMsXxEhqL725'
LIBRARIES = {'fabric': ('Crypton', 'swatches.json', 'yd'), 'burch': ('Burch', 'burch-swatches.json', 'yd'),
             'leather': ('Moore & Giles', 'leathers.json', 'sq ft'), 'carroll': ('Carroll Leather', 'carroll-swatches.json', 'sq ft')}
FIELDS = {'vendor': 'Uph Vendor', 'pattern': 'Uph Type', 'color': 'Uph Name', 'status': 'Status Physical Location',
          'quantity': 'Unallocated QT', 'unit': 'Yds or Hids', 'tu': 'TU Autonumber', 'id': 'Spec Material ID'}


def normalize(value):
    return re.sub(r'[^a-z0-9]', '', unicodedata.normalize('NFKD', str(value or '').casefold()))


def identity(vendor, pattern, color):
    return tuple(normalize(v) for v in (vendor, pattern, color))


def catalog_index(config):
    ids = json.loads((config / 'material-ids.json').read_text())
    index = {}
    for library, (vendor, filename, unit) in LIBRARIES.items():
        for swatch in json.loads((config / filename).read_text()):
            key = identity(vendor, swatch['pattern'], swatch['color'])
            if key in index:
                raise ValueError('Ambiguous material catalog identity.')
            material_id = ids[library][swatch['file']]
            index[key] = {'id': material_id, 'library': library, 'file': swatch['file'], 'unit': unit}
    for vendor, pattern, color, canonical_pattern, canonical_color in json.loads((config / 'material-inventory-aliases.json').read_text()):
        source = identity(vendor, pattern, color)
        target = identity(vendor, canonical_pattern, canonical_color)
        if source in index and index[source] != index[target]:
            raise ValueError('Material alias conflicts with a catalog identity.')
        index[source] = index[target]
    return index


def resolve(fields, index):
    material = index.get(identity(fields.get(FIELDS['vendor']), fields.get(FIELDS['pattern']), fields.get(FIELDS['color'])))
    tag = fields.get(FIELDS['id'])
    # A renamed or reused TU must never silently match an obsolete label.
    return material if material and (not tag or tag == material['id']) else None


def plant_inventory(records, index):
    entries = defaultdict(list)
    for record in records:
        fields = record['fields']
        if fields.get(FIELDS['status']) != 'Plant':
            continue
        material = resolve(fields, index)
        quantity = fields.get(FIELDS['quantity'])
        unit = {'Yds Fabric': 'yd', 'Sqft Leather': 'sq ft'}.get(fields.get(FIELDS['unit']))
        tu = fields.get(FIELDS['tu'])
        if not material or unit != material['unit'] or isinstance(quantity, bool) or not isinstance(quantity, (int, float)) or not math.isfinite(quantity) or quantity <= 0 or not tu:
            continue
        entries[material['library'] + '|' + material['file']].append({'tu': tu, 'available': quantity, 'unit': unit})
    return {key: sorted(items, key=lambda item: (item['available'], item['tu'])) for key, items in entries.items()}


class InventoryReader:
    def __init__(self, config):
        self.config = config
        self.lock = Lock()
        self.snapshot = None
        self.cached_at = 0

    def read(self):
        token_path = os.environ.get('TXTUR_AIRTABLE_INVENTORY_TOKEN_FILE')
        token = os.environ.get('TXTUR_AIRTABLE_INVENTORY_TOKEN') or (Path(token_path).read_text().strip() if token_path else '')
        if not token:
            raise ValueError('Inventory connection is not configured.')
        with self.lock:
            if self.snapshot and time.monotonic() - self.cached_at < 30:
                return self.snapshot
            index = catalog_index(self.config)
            vendor_filter = ','.join("{Uph Vendor}='"+vendor+"'" for vendor, _, _ in LIBRARIES.values())
            formula = "AND({Status Physical Location}='Plant',{Unallocated QT}>0,OR("+vendor_filter+"))"
            params = [('pageSize', '100'), ('filterByFormula', formula)]
            params += [('fields[]', name) for name in FIELDS.values()]
            records, offset = [], None
            while True:
                query = params + ([('offset', offset)] if offset else [])
                request = Request(f'https://api.airtable.com/v0/{BASE}/{TABLE}?'+urlencode(query), headers={'Authorization': 'Bearer '+token})
                with urlopen(request, timeout=20) as response:
                    body = json.load(response)
                records.extend(body['records'])
                offset = body.get('offset')
                if not offset:
                    break
                time.sleep(.25)
            self.snapshot = {'checkedAt': datetime.now(timezone.utc).isoformat(), 'materials': plant_inventory(records, index)}
            self.cached_at = time.monotonic()
            return self.snapshot
