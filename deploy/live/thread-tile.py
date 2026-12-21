"""Add Thread beside Spec on Server Home, with its health check. Safe to run twice."""
import json
import shutil
from pathlib import Path

HOME = Path('/var/www/server-home/tools.json')
CHECK = Path('/usr/local/bin/txtur-status-check')
KEEP = Path('/opt/txtur-thread')


def tile_list(node):
    if isinstance(node, list) and any(isinstance(item, dict) and item.get('status') == 'pos' for item in node):
        return node
    children = node.values() if isinstance(node, dict) else node if isinstance(node, list) else ()
    return next((found for child in children if (found := tile_list(child)) is not None), None)


data = json.loads(HOME.read_text())
tiles = tile_list(data)
if tiles is None:
    raise SystemExit('The register tile was not found.')
if not any(item.get('status') == 'thread' for item in tiles):
    at = next(i for i, item in enumerate(tiles) if item.get('status') == 'pos')
    tiles.insert(at, {**tiles[at], 'name': 'Thread', 'mono': 'TH', 'url': 'https://thread.txturtools.com/',
                      'status': 'thread', 'meta': 'thread.txturtools.com',
                      'desc': 'Staff workspace: Outlook and Teams, sales pipeline, customers and orders.'})
    shutil.copy2(HOME, KEEP / 'tools-before-thread.json')
    HOME.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n')

lines = CHECK.read_text().splitlines(keepends=True)
if not any(line.split()[:2] == ['check', 'thread'] for line in lines):
    at = next(i for i, line in enumerate(lines) if line.split()[:2] == ['check', 'pos'])
    lines.insert(at + 1, '  check thread    http://127.0.0.1:8018/health "200"\n')
    shutil.copy2(CHECK, KEEP / 'status-check-before-thread')
    CHECK.write_text(''.join(lines))
print('tiles:', ', '.join(item['name'] for item in tiles))
