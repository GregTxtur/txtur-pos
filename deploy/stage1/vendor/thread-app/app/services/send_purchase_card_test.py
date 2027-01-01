"""Send the actual Outlook form from the configured mailbox to the approved recipient."""
import argparse
import json
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo
from urllib.parse import urlsplit
from pathlib import Path

from ..config import settings
from .actionable_purchase import issue_token, outlook_email, browser_token, browser_email, decode_request, test_material_records
from .crm_mail import CrmMailClient
from .airtable_order_sandbox import OrderSandbox
from .material_lifecycle import PENDING, transition
from .purchase_review import read_policy


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('requests_file', type=Path)
    parser.add_argument('--recipient', required=True, choices=['nick@txtur.com'])
    parser.add_argument('--include-outlook-card',action='store_true',help='Also embed the native Outlook form when its Microsoft registration is ready.')
    args = parser.parse_args()
    requests = json.loads(args.requests_file.read_text())
    if len(requests) != 2 or not settings.purchase_card_ledger or not settings.airtable_delivery_sandbox_token:
        raise ValueError('Configure the internal test receiver and exactly two fictional requests.')
    endpoint=settings.purchase_browser_endpoint
    if not endpoint or urlsplit(endpoint).scheme!='https' or urlsplit(endpoint).fragment:
        raise ValueError('Configure the public HTTPS browser confirmation endpoint.')
    sandbox = OrderSandbox(settings.airtable_delivery_sandbox_token)
    sandbox.schema()
    sent_on = datetime.now(ZoneInfo("America/New_York")).date()
    policy=read_policy(settings.paid_order_registry_path) if settings.paid_order_registry_path else {}
    days=policy.get("deliveryDays",21)
    formatting={}
    if policy.get("receivingAddress"):formatting["receiving_address"]=policy["receivingAddress"]
    if policy.get("billingRecipient"):formatting["billing_email"]=policy["billingRecipient"]
    messages=[]
    for request in requests:
        request = {**request, "sent_on": sent_on.isoformat(), "needed_by": (sent_on + timedelta(days=days)).isoformat()}
        token=issue_token(request,args.recipient,settings.purchase_card_secret)
        paths, states = test_material_records(decode_request(token, settings.purchase_card_secret), sandbox)
        if any(state != PENDING for state in states.values()):
            raise ValueError("Use fresh, pending fictional requests for the hosted test.")
        link=endpoint+'#'+browser_token(token,settings.purchase_card_secret,settings.purchase_card_ledger)
        if args.include_outlook_card:
            if not settings.purchase_card_audience:
                raise ValueError('Configure the native Outlook provider audience first.')
            message = outlook_email(request,args.recipient,token,settings.purchase_card_endpoint,settings.purchase_card_originator,link)
        else:
            message = browser_email(request,args.recipient,link,**formatting)
        messages.append((message, paths))
    client = CrmMailClient()
    for message, paths in messages:
        client.send(message)
        for path in paths.values():
            sandbox.request("PATCH", path, json={"fields": transition(PENDING, "request_sent", occurred_on=sent_on,delivery_days=days)})
        print(message['subject']+' — accepted by Microsoft')


if __name__ == '__main__':
    main()
