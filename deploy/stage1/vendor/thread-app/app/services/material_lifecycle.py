"""Material purchasing states advance from observed events, not timestamps alone."""
from datetime import date, timedelta

# "Ordering" is the existing Airtable email trigger. New grouped dispatch uses
# a distinct status after successful dispatch to avoid a duplicate vendor email.
PENDING = 'Pending'
SENT = 'PO Sent (Auto)'
CONFIRMED = 'PO Accepted (Auto)'
ISSUE = 'Review'
OVERDUE = {SENT, CONFIRMED, 'In Transit'}


def transition(current, event, *, occurred_on=None, reason=None, delivery_days=21):
    if event == 'request_sent' and current == PENDING:
        if not isinstance(occurred_on, date):
            raise ValueError('Actual dispatch date is required.')
        return {'Status Physical Location': SENT, 'Date Ordered': occurred_on.isoformat(),
                'NEED By/ ETA/Received Date': (occurred_on + timedelta(days=delivery_days)).isoformat()}
    transitions = {
        (SENT, 'vendor_accepted'): CONFIRMED,
        (SENT, 'vendor_issue'): ISSUE,
        (ISSUE, 'vendor_accepted'): CONFIRMED,
        (CONFIRMED, 'vendor_issue'): ISSUE,
        (CONFIRMED, 'shipped'): 'In Transit',
        (CONFIRMED, 'reserved'): 'Reserved',
        ('Reserved', 'shipped'): 'In Transit',
        ('In Transit', 'dock_received'): 'Receiving',
        ('Reserved', 'dock_received'): 'Receiving',
        ('Receiving', 'put_away'): 'Plant',
        (ISSUE, 'dock_received'): 'Receiving',
    }
    target = transitions.get((current, event))
    if not target:
        raise ValueError('Material state does not support that event.')
    changes = {'Status Physical Location': target}
    if target == ISSUE:
        if not reason or not str(reason).strip():
            raise ValueError('A material issue requires a review note.')
        changes['Review Note'] = str(reason).strip()
    elif current == ISSUE:
        changes['Review Note'] = None
    return changes


def overdue_review(fields, *, today):
    """Day 22 after dispatch, once per open request. Receiving means dock arrival."""
    status = fields.get('Status Physical Location')
    if status not in OVERDUE:
        return None
    sent = fields.get('Date Ordered')
    if not sent:
        return None
    deadline = date.fromisoformat(sent) + timedelta(days=21)
    if today <= deadline:
        return None
    return {'Status Physical Location': ISSUE,
            'Review Note': f'Material has not arrived by {deadline.isoformat()} (21 days after the purchase request). Review and follow up with the vendor.'}


def vendor_confirmation_updates(results, states):
    """Convert validated per-TU responses into first-response lifecycle changes."""
    changes = {}
    for result in results:
        tu = result['tu']
        if states[tu] != SENT:
            continue  # A repeated notification cannot undo receipt or human mediation.
        status = result['status']
        if status == 'yes' and not result.get('review'):
            changes[tu] = transition(SENT, 'vendor_accepted')
            if result.get('fulfillment')=='pickup':
                changes[tu].update(transition(CONFIRMED,'reserved'))
                changes[tu]['NEED By/ ETA/Received Date']=result['ship_date']
            continue
        reason = {
            'later': 'Vendor reports a delay; estimated '+('pickup readiness' if result.get('fulfillment')=='pickup' else 'ship')+' date: ' + str(result.get('ship_date') or 'unconfirmed') + '.',
            'unavailable': 'Vendor reports that the requested material is unavailable.',
            'other': 'Vendor reports an issue requiring review.',
            'yes': 'Vendor confirmed availability but provided additional details requiring review.',
        }[status]
        if result.get('note'):
            reason += ' ' + result['note']
        changes[tu] = transition(SENT,'vendor_issue',reason=reason)
    return changes
