"""Authenticated Outlook actions, explicitly limited to fictional Airtable TUs."""
from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse
from itsdangerous import BadSignature
import jwt

from ..config import settings
from ..services.actionable_purchase import authorize_outlook, receive_response
from ..services.airtable_order_sandbox import OrderSandbox

router = APIRouter(prefix='/webhooks')


@router.post('/purchase-confirmation')
async def confirmation(request: Request):
    if not all((settings.purchase_card_secret, settings.purchase_card_audience,
                settings.purchase_card_ledger, settings.airtable_delivery_sandbox_token)):
        return JSONResponse({}, status_code=404)
    try:
        actor = authorize_outlook(request.headers.get('Authorization',''), settings.crm_mail_tenant_id, settings.purchase_card_audience, settings.purchase_card_global_audience)
        payload = await request.json()
        sandbox = OrderSandbox(settings.airtable_delivery_sandbox_token)
        sandbox.schema()
        message = receive_response(payload, actor, settings.purchase_card_secret, settings.purchase_card_ledger, sandbox)
    except (jwt.PyJWTError, BadSignature):
        return JSONResponse({}, status_code=401, headers={'CARD-ACTION-STATUS':'Authorization failed'})
    except (ValueError, KeyError, TypeError):
        return JSONResponse({}, status_code=400, headers={'CARD-ACTION-STATUS':'Check all required fields and submit again.'})
    return JSONResponse({}, headers={'CARD-ACTION-STATUS':message})
