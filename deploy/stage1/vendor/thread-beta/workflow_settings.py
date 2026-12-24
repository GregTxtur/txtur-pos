"""Administrator-managed timing policy for newly created commitments."""
import json
from datetime import datetime, timezone

DEFAULTS = {'Respond': 1, 'Follow up': 3, 'Samples': 5, 'Layout': 5, 'Invoice': 2,
            'New lead': 1, 'Manual': 7, 'Postponement': 14, 'Appointment early': 24,
            'Appointment late': 1}
ACTIONS = {'workflowSettings', 'workflowSettingsSave'}


def initialize(db):
    db.execute('CREATE TABLE IF NOT EXISTS workflow_policy (id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT NOT NULL)')
    db.execute('CREATE TABLE IF NOT EXISTS workflow_policy_history (id INTEGER PRIMARY KEY AUTOINCREMENT, actor TEXT NOT NULL, at TEXT NOT NULL, before TEXT NOT NULL, after TEXT NOT NULL)')


def get(db):
    row = db.execute('SELECT settings FROM workflow_policy WHERE id=1').fetchone()
    return {**DEFAULTS, **(json.loads(row['settings']) if row else {})}


def save(db, settings, actor):
    if not isinstance(settings, dict) or set(settings) != set(DEFAULTS):
        raise ValueError('Enter every workflow timing.')
    if any(type(value) is not int or not 1 <= value <= (168 if key.startswith('Appointment') else 90) for key, value in settings.items()):
        raise ValueError('Enter whole numbers within the allowed timing range.')
    if settings['Appointment early'] <= settings['Appointment late']:
        raise ValueError('The earlier appointment reminder must be farther in advance.')
    before = get(db)
    db.execute('INSERT INTO workflow_policy VALUES(1,?) ON CONFLICT(id) DO UPDATE SET settings=excluded.settings', (json.dumps(settings),))
    db.execute('INSERT INTO workflow_policy_history(actor,at,before,after) VALUES(?,?,?,?)',
               (actor['email'], datetime.now(timezone.utc).isoformat(), json.dumps(before), json.dumps(settings)))
    return settings
