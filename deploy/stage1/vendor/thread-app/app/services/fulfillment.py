"""Project a complete, read-only fulfillment snapshot onto existing orders."""
from calendar import monthrange
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timezone
import re
from typing import Protocol
from zoneinfo import ZoneInfo

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from ..delivery_models import DeliveryAudit, DeliveryProjection
from ..config import settings
from ..models import IntegrationState, Order

SYNC_KEY = 'delivery_read'


@dataclass(frozen=True)
class DeliveryMapping:
    order: str
    status: str
    scheduled: str
    actual: str
    status_values: dict[str, str]

    def __post_init__(self):
        if len({self.order, self.status, self.scheduled}) != 3 or self.actual in (self.order, self.status) or not self.actual:
            raise ValueError('Order, status, and date need approved fields. Scheduled and actual may share a status-dependent date field.')
        if not self.status_values or set(self.status_values.values()) - {'pending', 'scheduled', 'partial', 'delivered', 'canceled'}:
            raise ValueError('Approve explicit delivery status values.')


class FulfillmentReader(Protocol):
    def records(self) -> list[dict]: ...


def order_number(value):
    if isinstance(value, bool) or value is None:
        return None
    match = re.fullmatch(r'#?\s*(\d{4})', str(value).strip())
    return match.group(1) if match else None


def parse_appointment(value):
    if not value:
        return None, None
    if not isinstance(value, str):
        raise ValueError('Expected a mapped date or timestamp field.')
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', value):
        return date.fromisoformat(value), None
    stamp = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if stamp.tzinfo is None:
        raise ValueError('A scheduled timestamp must include a timezone.')
    local = stamp.astimezone(ZoneInfo(settings.timezone))
    return local.date(), local.isoformat(timespec='seconds')


def parse_date(value):
    return parse_appointment(value)[0]


def six_months(value, interval=6):
    month_index = value.year * 12 + value.month - 1 + interval
    year, month = divmod(month_index, 12)
    return date(year, month + 1, min(value.day, monthrange(year, month + 1)[1]))


def _value(value):
    return value.get('name') if isinstance(value, dict) else value


def lock(db):
    if db.get_bind().dialect.name == 'sqlite':
        db.execute(text('BEGIN IMMEDIATE'))
    elif db.get_bind().dialect.name == 'postgresql':
        db.execute(text('SELECT pg_advisory_xact_lock(607411084)'))


def state(db):
    return db.get(IntegrationState, SYNC_KEY)


def _new_state(db):
    row = state(db)
    if not row:
        row = IntegrationState(key=SYNC_KEY, stats={})
        db.add(row)
        db.flush()
    return row


def _group(records, mapping):
    """Only stable exact identifiers participate; retain source errors for review."""
    grouped, issues, source = defaultdict(list), [], {}
    ambiguous = set()
    for raw in records:
        fields = raw.get('fields') or {}
        ref = raw.get('id')
        number = order_number(fields.get(mapping.order))
        if not isinstance(ref, str) or not ref or not number:
            issues.append({'order': number or '', 'reason': 'Missing or invalid stable order number or record identifier'})
            continue
        row = {'ref': ref, 'order': number, 'status': _value(fields.get(mapping.status)),
               'scheduled': fields.get(mapping.scheduled), 'actual': fields.get(mapping.actual)}
        if ref in source:
            prior = source[ref]
            if prior != row:
                ambiguous.update((prior['order'], number))
                issues.append({'order': number, 'reason': 'Conflicting copies of a source record'})
            continue
        source[ref] = row
        grouped[number].append(row)
    return grouped, issues, ambiguous


def _project(lines, mapping, today, prior, ambiguous=False):
    status, reason = 'Awaiting delivery', None
    refs = sorted(line['ref'] for line in lines)
    scheduled, scheduled_at, actual = None, None, None
    try:
        statuses = [mapping.status_values.get(line['status']) if isinstance(line['status'], str) else None for line in lines]
        scheduled_dates = {appointment for line, status in zip(lines, statuses)
                           if (mapping.scheduled != mapping.actual or status == 'scheduled')
                           and (appointment := parse_appointment(line['scheduled']))[0]}
        actual_dates = [parse_date(line['actual']) if mapping.scheduled != mapping.actual or status == 'delivered' else None
                        for line, status in zip(lines, statuses)]
        if ambiguous:
            reason = 'Conflicting source records'
        elif not lines or prior and set(prior.source_records) - set(refs):
            reason = 'Previously matched delivery line missing from the current snapshot'
        elif None in statuses:
            reason = 'Unknown delivery status; confirm mapping'
        elif any(d and d > today for d in actual_dates):
            reason = 'Actual delivery date is in the future'
        elif all(s == 'canceled' for s in statuses):
            status = 'Canceled'
        elif 'canceled' in statuses:
            reason = 'Mixed canceled and active lines; verify fulfillment'
        elif all(s == 'delivered' for s in statuses):
            if any(d is None for d in actual_dates):
                status, reason = 'Fully delivered', 'Actual delivery date missing on a completed line'
            else:
                status, actual = 'Fully delivered', max(actual_dates)
        elif any(s in ('partial', 'delivered') for s in statuses):
            status = 'Partially delivered'
        elif any(s == 'scheduled' for s in statuses):
            status = 'Scheduled'
            if not scheduled_dates:
                reason = 'Scheduled delivery has no appointment date'
        if status not in ('Canceled', 'Fully delivered'):
            if len(scheduled_dates) == 1:
                scheduled, scheduled_at = next(iter(scheduled_dates))
            elif len(scheduled_dates) > 1 and not reason:
                reason = 'Multiple scheduled dates; verify the current appointment'
    except (ValueError, TypeError):
        reason = 'Invalid delivery date; verify source field format'
    if reason and status not in ('Fully delivered', 'Scheduled', 'Partially delivered'):
        status = 'Needs review'
    return {'status': status, 'scheduled_date': scheduled, 'scheduled_at': scheduled_at, 'actual_date': actual,
            'review_reason': reason, 'source_records': refs if not prior else sorted(set(refs) | set(prior.source_records))}


def _reconnect(proposed, prior, baseline_date, baseline, interval):
    started = bool(prior and prior.reconnect_started)
    actual = proposed['actual_date']
    if proposed['status'] == 'Fully delivered' and actual and not proposed['review_reason']:
        if baseline or (prior and prior.reconnect_state == 'Historical review' and prior.status == 'Fully delivered') or (not started and actual < baseline_date):
            return {'reconnect_started': started, 'reconnect_due': None, 'reconnect_state': 'Historical review'}
        return {'reconnect_started': True, 'reconnect_due': six_months(actual, interval), 'reconnect_state': 'Scheduled'}
    return {'reconnect_started': started, 'reconnect_due': None,
            'reconnect_state': 'Held' if started or proposed['review_reason'] or proposed['status'] == 'Canceled' else 'Waiting for delivery'}


def _serialized(values):
    return {key: value.isoformat() if isinstance(value, date) else value for key, value in values.items()}


def _previous(prior):
    if not prior:
        return {}
    return {key: getattr(prior, key) for key in ('status', 'scheduled_date', 'scheduled_at', 'actual_date', 'review_reason', 'source_records',
                                                  'reconnect_started', 'reconnect_due', 'reconnect_state')}


def build_preview(db: Session, records, mapping, today, interval=6):
    """Read-only proposal from a complete snapshot; no writes or order creation."""
    grouped, issues, ambiguous = _group(records, mapping)
    existing = db.scalars(select(Order).where(Order.kind == 'order', Order.order_number.in_(list(grouped)))).all()
    by_number = {order.order_number: order for order in existing}
    previous = {projection.order_id: projection for projection in db.scalars(select(DeliveryProjection)).all()}
    for projection in previous.values():
        order = db.get(Order, projection.order_id)
        if order and order.order_number:
            by_number[order.order_number] = order
    proposals = []
    s = state(db)
    baseline = not s or not s.stats.get('baselineDate')
    baseline_date = today if baseline else date.fromisoformat(s.stats['baselineDate'])
    for number in sorted(set(grouped) | set(by_number)):
        order = by_number.get(number)
        if not order:
            issues.append({'order': number, 'reason': 'No matching existing Thread order'})
            continue
        prior = previous.get(order.id)
        proposed = _project(grouped.get(number, []), mapping, today, prior, number in ambiguous)
        proposed.update(_reconnect(proposed, prior, baseline_date, baseline, interval))
        if proposed['review_reason']:
            issues.append({'order': number, 'reason': proposed['review_reason']})
        proposals.append((order, prior, proposed))
    return proposals, issues, baseline


def preview(db, reader, mapping, today, interval=6):
    proposals, issues, baseline = build_preview(db, reader.records(), mapping, today, interval)
    return {'baseline': baseline, 'orders': [{'order': order.order_number, **_serialized(values)} for order, _, values in proposals], 'review': issues}


def sync(db, reader: FulfillmentReader, mapping, today, *, source='Catch-up', allow_baseline=False, interval=6):
    """Resolve current state from a complete authoritative read. Notifications are hints, never historical deltas."""
    now = datetime.now(timezone.utc)
    try:
        lock(db)
        run = _new_state(db)
        run.last_run_at = now
        # Lock before reading to prevent an older overlapping snapshot overwriting a newer one.
        records = reader.records()
        proposals, issues, baseline = build_preview(db, records, mapping, today, interval)
        if baseline and not allow_baseline:
            raise ValueError('Review the initial snapshot before applying it.')
        changed = 0
        for order, prior, proposed in proposals:
            before, after = _previous(prior), proposed
            if before == after:
                continue
            if not prior:
                prior = DeliveryProjection(order_id=order.id)
                db.add(prior)
            for key, value in after.items():
                setattr(prior, key, value)
            prior.updated_at = now
            order.delivery_status = proposed['status']
            order.airtable_synced_at = now
            db.add(DeliveryAudit(order_id=order.id, source=source, before=_serialized(before), after=_serialized(after), occurred_at=now))
            changed += 1
        run.last_success_at, run.last_error = now, None
        run.stats = {'baselineDate': today.isoformat() if baseline else run.stats['baselineDate'],
                     'matched': len(proposals), 'changes': changed, 'review': issues, 'source': source}
        db.commit()
        return run.stats
    except Exception as exc:
        db.rollback()
        lock(db)
        run = _new_state(db)
        run.last_run_at = now
        # Never store provider bodies or credentials in sync/audit logs.
        run.last_error = 'Initial snapshot needs approval.' if isinstance(exc, ValueError) and str(exc) == 'Review the initial snapshot before applying it.' else 'Fulfillment sync failed; retry catch-up.'
        db.commit()
        raise
