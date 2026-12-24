"""The isolated purchasing test on its own: two signed endpoints and the paid-order worker, without the old CRM."""
import asyncio
from contextlib import asynccontextmanager, suppress
import logging

from fastapi import FastAPI

from .routers import paid_orders, purchase_confirmation
from .services import paid_order_worker


async def _worker():
    while True:
        await asyncio.sleep(15)
        try:
            await asyncio.to_thread(paid_order_worker.run_pending)
        except Exception as error:
            logging.getLogger(__name__).warning("Paid test orders could not be processed: %s", type(error).__name__)


@asynccontextmanager
async def lifespan(app):
    task = asyncio.create_task(_worker())
    try:
        yield
    finally:
        task.cancel()
        with suppress(asyncio.CancelledError):
            await task


app = FastAPI(title="TXTUR purchasing test", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
app.include_router(purchase_confirmation.router)
app.include_router(paid_orders.router)


@app.get("/health")
def health():
    return {"ok": True}
