"""One Do Not Contact list for every marketing campaign, kept by email address.

Campaign code asks blocked() before it prepares, releases or sends a marketing email. Importing a list
again never clears an entry; only an administrator can, with the reason the person may be contacted again.
"""
import re

import drafting_work as work
import lead_work

ACTIONS = {'doNotContactList', 'doNotContactAdd', 'doNotContactRemove'}


def initialize(db):
    db.executescript('''CREATE TABLE IF NOT EXISTS marketing_do_not_contact (
        email TEXT PRIMARY KEY, reason TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS marketing_do_not_contact_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, change TEXT NOT NULL,
        reason TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL);''')


def address(data):
    value = data.get('email')
    value = value.strip().casefold() if isinstance(value, str) else ''
    if len(value) > 254 or not re.fullmatch(r'[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+', value):
        raise ValueError('Enter one valid email address.')
    return value


def reason(data, required=False):
    value = data.get('reason', '')
    if not isinstance(value, str) or len(value) > 300 or required and not value.strip():
        raise ValueError('Enter a short reason.')
    return value.strip()


def blocked(db, email):
    return bool(db.execute('SELECT 1 FROM marketing_do_not_contact WHERE email=?', (email.strip().casefold(),)).fetchone())


def record(db, email, change, why, actor):
    db.execute('INSERT INTO marketing_do_not_contact_history(email,change,reason,actor,at) VALUES(?,?,?,?,?)',
               (email, change, why, actor['email'].casefold(), work.clock().isoformat()))


def add(db, email, why, actor):
    if blocked(db, email):
        return
    db.execute('INSERT INTO marketing_do_not_contact VALUES(?,?,?,?)', (email, why, actor['email'].casefold(), work.clock().isoformat()))
    record(db, email, 'Added', why, actor)
    import senior_living_outreach
    senior_living_outreach.cancel_blocked(db)


def listing(db):
    return [dict(row) for row in db.execute('SELECT * FROM marketing_do_not_contact ORDER BY at DESC,email')]


def dispatch(db, data, actor, app):
    if app != 'Thread' or not actor.get('email'):
        raise ValueError('Open Thread to manage the Do Not Contact list.')
    # Anyone on staff may record a request to stop. Seeing the whole list or undoing an entry is for administrators.
    if data['action'] == 'doNotContactAdd':
        email = address(data)
        add(db, email, reason(data) or 'Asked not to be contacted', actor)
        return {'email': email, 'doNotContact': True}
    lead_work.require_admin(actor, app, db)
    if data['action'] == 'doNotContactRemove':
        email, why = address(data), reason(data, True)
        if data.get('confirmed') is not True:
            raise ValueError('Confirm that this person agreed to be contacted again.')
        if db.execute('DELETE FROM marketing_do_not_contact WHERE email=?', (email,)).rowcount:
            record(db, email, 'Removed', why, actor)
    return {'doNotContact': listing(db)}
