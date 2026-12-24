"""Isolated delivery QA database. It never opens the operational order database."""
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import hashlib
import json
from pathlib import Path
from threading import RLock
from zoneinfo import ZoneInfo

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from .config import settings
from .db import Base
from .delivery_models import DeliveryAudit, DeliveryProjection
from .models import IntegrationState, Order
from .services import fulfillment
from .services.airtable_delivery import AirtableSandboxReader, verify_notification

FIXTURE_KEY = 'delivery_fixture'
POLICY_KEY = 'reconnect_policy'
MAPPING = fulfillment.DeliveryMapping('order', 'status', 'scheduled', 'actual', {
    'Pending': 'pending', 'Scheduled': 'scheduled', 'Rescheduled': 'scheduled',
    'Partial': 'partial', 'Delivered': 'delivered', 'Canceled': 'canceled',
})
_LOCK = RLock()
_sessions = None


def today():
    return datetime.now(ZoneInfo(settings.timezone)).date()


def _sessions_for_sandbox():
    global _sessions
    if _sessions is None:
        root = Path.cwd()
        engine = create_engine('sqlite:///' + str(root / 'airtable-delivery-sandbox.sqlite3'), future=True)
        Base.metadata.create_all(engine)
        _sessions = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)
    return _sessions


def _interval(db):
    policy = db.get(IntegrationState, POLICY_KEY)
    return policy.stats.get('months', 6) if policy else 6


def reconnect_settings(months=None, actor=None):
    with _LOCK, _sessions_for_sandbox()() as db:
        if months is None:
            return {'months': _interval(db)}
        if type(months) is not int or not 1 <= months <= 24:
            raise ValueError('Choose a whole number from 1 to 24 months.')
        fulfillment.lock(db)
        row = db.get(IntegrationState, POLICY_KEY)
        if not row:
            row = IntegrationState(key=POLICY_KEY, stats={})
            db.add(row)
        previous = row.stats.get('months', 6)
        if previous != months:
            now = datetime.now(timezone.utc)
            row.stats = {'months': months, 'updatedBy': actor, 'updatedAt': now.isoformat()}
            for projection in db.scalars(select(DeliveryProjection).where(DeliveryProjection.reconnect_state == 'Scheduled')):
                if not projection.actual_date or not projection.reconnect_started:
                    continue
                before = fulfillment._previous(projection)
                projection.reconnect_due = fulfillment.six_months(projection.actual_date, months)
                projection.updated_at = now
                db.add(DeliveryAudit(order_id=projection.order_id, source='Admin Reconnect timing',
                    before=fulfillment._serialized(before), after=fulfillment._serialized(fulfillment._previous(projection)), occurred_at=now))
        db.commit()
        return {'months': months}


def _seed(db):
    fixture = db.get(IntegrationState, FIXTURE_KEY)
    if fixture:
        return fixture
    current = today()
    appointment = datetime.combine(current + timedelta(days=5), datetime.min.time(), ZoneInfo(settings.timezone)).replace(hour=13).isoformat()
    old = (current - timedelta(days=250)).isoformat()
    records = []
    def line(ref, number, status, scheduled=None, actual=None):
        records.append({'id': ref, 'fields': {'order': number, 'status': status, 'scheduled': scheduled, 'actual': actual}})
    for number in ('9001', '9002', '9003', '9004', '9005'):
        db.add(Order(order_number=number, kind='order', category='furniture', customer_name='Fictional delivery test'))
    line('fixture-1a', '9001', 'Scheduled', appointment)
    line('fixture-1b', '9001', 'Scheduled', appointment)
    line('fixture-2a', '9002', 'Delivered', actual=old)
    line('fixture-3a', '9003', 'Delivered', actual=current.isoformat())
    line('fixture-3b', '9003', 'Scheduled', appointment)
    line('fixture-4a', '9004', 'Scheduled', appointment)
    line('fixture-5a', '9005', 'Scheduled', appointment)
    line('fixture-unmatched', '9999', 'Scheduled', appointment)
    line('fixture-invalid', 'INVALID', 'Pending')
    fixture = IntegrationState(key=FIXTURE_KEY, stats={'records': records, 'previewHash': '', 'lastScenario': ''})
    db.add(fixture)
    db.commit()
    return fixture


class FixtureReader:
    def __init__(self, rows):
        self.rows = rows

    def records(self):
        return deepcopy(self.rows)


def _external_reader():
    fields = json.loads(settings.airtable_delivery_sandbox_mapping or '{}')
    mapping = fulfillment.DeliveryMapping(fields['order'], fields['status'], fields['scheduled'], fields['actual'], fields['status_values'])
    reader = AirtableSandboxReader(enabled=settings.airtable_delivery_sandbox_enabled,
        base_id=settings.airtable_delivery_sandbox_base, table_id=settings.airtable_delivery_sandbox_table,
        token=settings.airtable_delivery_sandbox_token, mapping=mapping)
    return reader, mapping


def _snapshot(fixture):
    if settings.airtable_delivery_sandbox_enabled:
        reader, mapping = _external_reader()
        try:
            return FixtureReader(reader.records()), mapping
        finally:
            reader.close()
    return FixtureReader(fixture.stats['records']), MAPPING


def _read_snapshot(db, fixture):
    try:
        return _snapshot(fixture)
    except Exception:
        db.rollback()
        state = fulfillment.state(db)
        if state is None:
            state = IntegrationState(key=fulfillment.SYNC_KEY, stats={})
            db.add(state)
        state.last_run_at = datetime.now(timezone.utc)
        state.last_error = 'Sandbox snapshot failed; check the connection and retry.'
        db.commit()
        raise RuntimeError(state.last_error) from None


def _fingerprint(reader):
    return hashlib.sha256(json.dumps(reader.records(), sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def _status(db, fixture, preview=None):
    state = fulfillment.state(db)
    orders = []
    for order in db.scalars(select(Order).order_by(Order.order_number)):
        projection = db.get(DeliveryProjection, order.id)
        row = {'order': order.order_number, 'status': order.delivery_status or 'Unchanged'}
        if projection:
            row.update(fulfillment._serialized(fulfillment._previous(projection)))
        orders.append(row)
    audit = []
    for event, order in db.execute(select(DeliveryAudit, Order).join(Order).order_by(DeliveryAudit.id.desc()).limit(35)):
        audit.append({'order': order.order_number, 'at': event.occurred_at.isoformat(), 'source': event.source,
                      'before': event.before, 'after': event.after})
    return {'environment': 'Airtable sandbox' if settings.airtable_delivery_sandbox_enabled else 'Fictional sandbox',
            'applied': bool(state and state.stats.get('baselineDate')),
            'lastSuccessfulSync': state.last_success_at.isoformat() if state and state.last_success_at else None,
            'lastError': state.last_error if state else None, 'review': state.stats.get('review', []) if state else [],
            'orders': orders, 'audit': audit, 'lastScenario': fixture.stats.get('lastScenario'),
            'preview': preview, 'reconnectMonths': _interval(db)}


def _scenario(fixture, scenario):
    stats = deepcopy(fixture.stats)
    rows = stats['records']
    current = today()
    def update(ref, **values):
        next(row for row in rows if row['id'] == ref)['fields'].update(values)
    if scenario == 'reschedule':
        for ref in ('fixture-1a', 'fixture-1b'):
            update(ref, status='Rescheduled', scheduled=datetime.combine(current + timedelta(days=9), datetime.min.time(), ZoneInfo(settings.timezone)).replace(hour=11).isoformat(), actual=None)
    elif scenario == 'partial':
        update('fixture-1a', status='Delivered', actual=current.isoformat())
    elif scenario == 'complete':
        for ref in ('fixture-1a', 'fixture-1b'):
            update(ref, status='Delivered', actual=current.isoformat())
    elif scenario == 'correction':
        for ref in ('fixture-1a', 'fixture-1b'):
            update(ref, status='Delivered', actual=(current - timedelta(days=2)).isoformat())
    elif scenario == 'cancel':
        for ref in ('fixture-1a', 'fixture-1b'):
            update(ref, status='Canceled', scheduled=None, actual=None)
    elif scenario == 'missingDate':
        update('fixture-5a', status='Delivered', actual=None)
    elif scenario == 'missed':
        update('fixture-3b', status='Delivered', actual=current.isoformat())
    elif scenario not in ('duplicate', 'late'):
        raise ValueError('Choose a sandbox scenario.')
    stats['lastScenario'] = scenario
    fixture.stats = stats


def action(name, scenario=None):
    with _LOCK, _sessions_for_sandbox()() as db:
        fixture = _seed(db)
        if name == 'status':
            return _status(db, fixture)
        if name == 'preview':
            reader, mapping = _read_snapshot(db, fixture)
            result = fulfillment.preview(db, reader, mapping, today(), interval=_interval(db))
            fixture.stats = {**fixture.stats, 'previewHash': _fingerprint(reader)}
            db.commit()
            return _status(db, fixture, result)
        if name == 'apply':
            reader, mapping = _read_snapshot(db, fixture)
            if not fixture.stats.get('previewHash') or fixture.stats['previewHash'] != _fingerprint(reader):
                raise ValueError('Run and review the current sandbox snapshot first.')
            interval = _interval(db)
            db.commit()
            fulfillment.sync(db, reader, mapping, today(), source='Approved sandbox preview', allow_baseline=True, interval=interval)
        elif name == 'scenario':
            if settings.airtable_delivery_sandbox_enabled:
                raise ValueError('Fictional scenarios are unavailable with an external sandbox.')
            state = fulfillment.state(db)
            if not state or not state.stats.get('baselineDate'):
                raise ValueError('Review and apply the sandbox baseline first.')
            _scenario(fixture, scenario)
            db.commit()
            if scenario != 'missed':
                reader, mapping = _read_snapshot(db, fixture)
                fulfillment.sync(db, reader, mapping, today(), source='Webhook · fictional', interval=_interval(db))
        elif name == 'catchup':
            db.commit()
            reader, mapping = _read_snapshot(db, fixture)
            fulfillment.sync(db, reader, mapping, today(), source='Catch-up', interval=_interval(db))
        else:
            raise ValueError('Unknown sandbox action.')
        return _status(db, fixture)


def catch_up_if_ready(source='Periodic catch-up'):
    with _LOCK, _sessions_for_sandbox()() as db:
        fixture = db.get(IntegrationState, FIXTURE_KEY)
        state = fulfillment.state(db)
        if not fixture or not state or not state.stats.get('baselineDate'):
            return
        db.commit()
        try:
            reader, mapping = _read_snapshot(db, fixture)
            fulfillment.sync(db, reader, mapping, today(), source=source, interval=_interval(db))
        except Exception:
            # Errors during external snapshot access occur before the common sync.
            db.rollback()
            state = fulfillment.state(db)
            state.last_run_at = datetime.now(timezone.utc)
            state.last_error = 'Sandbox catch-up failed; check the connection and retry.'
            db.commit()


def authenticate_webhook(body, signature):
    if not settings.airtable_delivery_sandbox_enabled or not verify_notification(body, signature, settings.airtable_delivery_sandbox_webhook_secret):
        return False
    try:
        notification = json.loads(body)
        return (notification['base']['id'] == settings.airtable_delivery_sandbox_base and
                notification['webhook']['id'] == settings.airtable_delivery_sandbox_webhook_id)
    except (ValueError, TypeError, KeyError):
        return False
