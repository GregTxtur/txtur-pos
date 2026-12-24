"""Send the actual Outlook form from the configured mailbox to the approved recipient."""
import argparse
import json
from pathlib import Path

from ..config import settings
from .actionable_purchase import issue_token, outlook_email
from .crm_mail import CrmMailClient


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('requests_file', type=Path)
    parser.add_argument('--recipient', required=True, choices=['nick@txtur.com'])
    args = parser.parse_args()
    requests = json.loads(args.requests_file.read_text())
    if len(requests) != 2 or not settings.purchase_card_audience or not settings.purchase_card_ledger or not settings.airtable_delivery_sandbox_token:
        raise ValueError('Configure the internal test receiver and exactly two fictional requests.')
    messages = [outlook_email(request, args.recipient, issue_token(request, args.recipient, settings.purchase_card_secret),
                              settings.purchase_card_endpoint, settings.purchase_card_originator) for request in requests]
    client = CrmMailClient()
    for message in messages:
        client.send(message)
        print(message['subject']+' — accepted by Microsoft')


if __name__ == '__main__':
    main()
