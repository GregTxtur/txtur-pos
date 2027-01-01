"""Purchasing on its own, without the old CRM: signed endpoints, the rehearsal, and live workers that stay off until switched on."""
import asyncio
from contextlib import asynccontextmanager, suppress
import logging

from fastapi import FastAPI

from .routers import paid_orders, purchase_confirmation, purchase_web_form
from .services import (paid_order_live, paid_order_worker, purchase_dispatch, purchase_documents, purchase_followup,
                       purchase_pickups, purchase_review)


# Each worker checks its own settings and switches, and does nothing until they allow it.
WORKERS = {
    "Paid test orders": (paid_order_worker, 15), "Live paid orders": (paid_order_live, 30),
    "Vendor requests": (purchase_dispatch, 60), "Purchase reviews": (purchase_review, 30),
    "Purchase follow-up": (purchase_followup, 900), "Pickup notices": (purchase_pickups, 60),
    "Invoice rehearsal": (purchase_documents, 120),
}


async def _worker(name, module, seconds):
    while True:
        await asyncio.sleep(seconds)
        try:
            await asyncio.to_thread(module.run_pending)
        except Exception as error:
            logging.getLogger(__name__).warning("%s could not be processed: %s", name, type(error).__name__)


@asynccontextmanager
async def lifespan(app):
    tasks = [asyncio.create_task(_worker(name, *job)) for name, job in WORKERS.items()]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
            with suppress(asyncio.CancelledError):
                await task


app = FastAPI(title="TXTUR purchasing", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.include_router(purchase_confirmation.router)
app.include_router(paid_orders.router)
app.include_router(purchase_web_form.router)


@app.get("/health")
def health():
    return {"ok": True}
