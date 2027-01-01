"""Background jobs: run Pitches each morning (and every hour, cheap), Release B pulls later."""
from __future__ import annotations

import logging

from apscheduler.schedulers.background import BackgroundScheduler

from .config import settings
from .db import SessionLocal
from .models import Pitch

log = logging.getLogger(__name__)
_sched: BackgroundScheduler | None = None


def job_run_pitches() -> None:
    from .services.pitches import run_pitch
    with SessionLocal() as db:
        for p in db.query(Pitch).filter(Pitch.active.is_(True)).all():
            n = run_pitch(db, p)
            if n:
                log.info("Pitch %s: created %d deals", p.key, n)


def job_sync_orders() -> None:
    from .services.orders_sync import sync_airtable, sync_shopify
    if settings.airtable_token:
        with SessionLocal() as db:
            try:
                sync_airtable(db)
            except Exception as e:  # noqa: BLE001
                log.warning("airtable sync: %s", e)
    from .services.orders_sync import shopify_configured
    if shopify_configured():
        with SessionLocal() as db:
            try:
                sync_shopify(db)
            except Exception as e:  # noqa: BLE001
                log.warning("shopify sync: %s", e)


def job_autolog() -> None:
    from .services.autolog import sync_all
    with SessionLocal() as db:
        try:
            t = sync_all(db)
            if t.get("logged"):
                log.info("autolog: %s", t)
        except Exception as e:  # noqa: BLE001
            log.warning("autolog: %s", e)


def job_backup() -> None:
    from .services.backup import run_backup
    if settings.backup_enabled:
        with SessionLocal() as db:
            try:
                log.info("db backup: %s", run_backup(db))
            except Exception as e:  # noqa: BLE001
                log.warning("db backup: %s", e)


def start_scheduler() -> None:
    global _sched
    if _sched:
        return
    _sched = BackgroundScheduler(timezone=settings.timezone)
    _sched.add_job(job_run_pitches, "cron", minute=5, id="pitches", replace_existing=True)   # hourly at :05
    _sched.add_job(job_sync_orders, "interval", minutes=15, id="orders", replace_existing=True, jitter=60)
    _sched.add_job(job_autolog, "interval", minutes=15, id="autolog", replace_existing=True, jitter=60)
    _sched.add_job(job_backup, "cron", hour=3, minute=20, id="backup", replace_existing=True)
    if settings.paid_order_sandbox_enabled:
        from .services.paid_order_worker import run_pending
        _sched.add_job(run_pending, "interval", seconds=15, id="paid_order_sandbox", replace_existing=True, max_instances=1)
    if settings.paid_order_confirmation_enabled:
        from .services.order_confirmation_worker import run_pending as run_confirmations
        _sched.add_job(run_confirmations,"interval",seconds=15,id="paid_order_confirmation",replace_existing=True,max_instances=1)
    if settings.purchase_review_emails_enabled:
        from .services.purchase_review import run_pending as run_purchase_reviews
        _sched.add_job(run_purchase_reviews,"interval",seconds=30,id="purchase_review_email",replace_existing=True,max_instances=1)
        from .services.purchase_followup import run_pending as run_purchase_followup
        _sched.add_job(run_purchase_followup,"interval",minutes=60,id="purchase_followup",replace_existing=True,max_instances=1)
        from .services.purchase_pickups import run_pending as run_pickup_notices
        _sched.add_job(run_pickup_notices,"interval",seconds=60,id="purchase_pickup_email",replace_existing=True,max_instances=1)
    if settings.purchase_document_rehearsal_enabled:
        from .services.purchase_documents import run_pending as run_purchase_documents
        _sched.add_job(run_purchase_documents,"interval",minutes=5,id="purchase_documents",replace_existing=True,max_instances=1)
    _sched.start()


def stop_scheduler() -> None:
    global _sched
    if _sched:
        _sched.shutdown(wait=False)
        _sched = None
