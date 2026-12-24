"""Calculate display adjustments using the installed approved pricing engine."""
from functools import lru_cache
import json
import subprocess


@lru_cache(maxsize=4)
def _prices(config_path, payload):
    try:
        result = subprocess.run(['node', str(config_path / 'catalog-presentation.cjs')], input=payload,
                                text=True, capture_output=True, timeout=15, check=True)
        return json.loads(result.stdout)
    except (subprocess.SubprocessError, OSError) as error:
        raise ValueError('Approved catalog pricing could not be calculated.') from error


def catalog_prices(config_path, matrix):
    if not isinstance(matrix.get("cryptonRate"), (int, float)):
        return {}
    return _prices(config_path.resolve(), json.dumps(matrix, separators=(',', ':')))
