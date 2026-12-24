"""Shopify signed paid-order webhook; durable acknowledgement with no vendor side effects."""
import json
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from ..config import settings
from ..services import paid_order_worker
from ..services.paid_order_entry import verify_payment_event

router = APIRouter(prefix='/webhooks')


@router.post('/shopify-paid')
async def shopify_paid(request: Request):
    if not paid_order_worker.configured():
        return JSONResponse({}, status_code=404)
    raw = await request.body()
    signature = request.headers.get('X-Shopify-Hmac-Sha256','')
    shop = request.headers.get('X-Shopify-Shop-Domain','')
    topic = request.headers.get('X-Shopify-Topic','')
    event_id = request.headers.get('X-Shopify-Event-Id','') or request.headers.get('X-Shopify-Webhook-Id','')
    if not verify_payment_event(raw, signature, settings.paid_order_webhook_secret):
        return JSONResponse({}, status_code=401)
    if shop != paid_order_worker._shop_host() or topic != 'orders/paid' or not event_id:
        return JSONResponse({}, status_code=400)
    try:
        data = json.loads(raw)
        if not paid_order_worker.is_test_order(data):
            return {'status':'ignored'}
        result = paid_order_worker.inbox().receive(raw, signature=signature, shop=shop,topic=topic,event_id=event_id)
    except (ValueError, TypeError):
        return JSONResponse({'status':'review'}, status_code=400)
    return {'status':result}
