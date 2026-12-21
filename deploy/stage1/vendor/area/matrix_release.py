"""Read one complete approved release, or the bundled baseline when unconfigured."""
import hashlib
import json
import os
from pathlib import Path

NAMES = {'matrix.json': 'matrix', 'sectional-components.json': 'sectional', 'console-prices.json': 'console'}


def load_release(config_path):
    path = os.environ.get('TXTUR_MATRIX_RELEASE')
    if not path:
        return None
    release = json.loads(Path(path).read_text())
    payload = release['payload']
    if release['schema'] != 1 or not isinstance(release['version'], int) or hashlib.sha256(payload.encode()).hexdigest() != release['sha256']:
        raise ValueError('Matrix release integrity check failed.')
    for name, digest in release['engines'].items():
        file = config_path / name
        if '..' in Path(name).parts or not file.resolve().is_relative_to(config_path.resolve()) or hashlib.sha256(file.read_bytes()).hexdigest() != digest:
            raise ValueError('Matrix pricing engine differs from the approved release.')
    release['data'] = json.loads(payload)
    return release


def pricing_data(config_path, name):
    release = load_release(config_path)
    return release['data'][NAMES[name]] if release else json.loads((config_path / name).read_text())
