"""Add the Matrix and Area tiles beside the register on Server Home, with health checks. Safe to run twice."""
import json
import shutil
from pathlib import Path

HOME = Path('/var/www/server-home/tools.json')
CHECK = Path('/usr/local/bin/txtur-status-check')
KEEP = Path('/opt/txtur-pos')


def tile_list(node):
    if isinstance(node, list):
        if any(isinstance(item, dict) and item.get('status') == 'pos' for item in node):
            return node
        node = {str(i): item for i, item in enumerate(node)}
    if isinstance(node, dict):
        for value in node.values():
            found = tile_list(value)
            if found is not None:
                return found
    return None


data = json.loads(HOME.read_text())
tiles = tile_list(data)
if tiles is None:
    raise SystemExit('The register tile was not found.')
register = next(item for item in tiles if item.get('status') == 'pos')
register['name'] = 'Spec (Sales Register)'
at = tiles.index(register) + 1
for tile in (
    {**register, 'name': 'Matrix', 'mono': 'MX', 'url': 'https://matrix.txturtools.com/', 'status': 'matrix',
     'desc': 'Price administration: review, change and publish the prices Spec and Area use.', 'meta': 'matrix.txturtools.com'},
    {**register, 'name': 'Area', 'mono': 'AR', 'url': 'https://area.txturtools.com/', 'status': 'area',
     'desc': 'Room planner: lay out a customer\u2019s space with Txtur pieces and send it to Spec.', 'meta': 'area.txturtools.com'},
):
    if not any(item.get('status') == tile['status'] for item in tiles):
        tiles.insert(at, tile)
shutil.copy2(HOME, KEEP / 'tools-before-launch.json')
HOME.write_text(json.dumps(data, indent=2, ensure_ascii=False) + '\n')

lines = CHECK.read_text().splitlines(keepends=True)
at = next(i for i, line in enumerate(lines) if line.split()[:2] == ['check', 'pos'])
for name, port in (('area', 8017), ('matrix', 8015)):
    if not any(line.split()[:2] == ['check', name] for line in lines):
        lines.insert(at + 1, f'  check {name}    http://127.0.0.1:{port}/ "200"\n')
shutil.copy2(CHECK, KEEP / 'status-check-before-launch')
CHECK.write_text(''.join(lines))
print('tiles:', ', '.join(item['name'] for item in tiles))
