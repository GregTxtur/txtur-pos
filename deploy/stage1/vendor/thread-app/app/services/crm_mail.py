"""Certificate-backed Microsoft Graph client for the configured CRM mailbox."""
from pathlib import Path
from urllib.parse import quote
from base64 import b64encode, b64decode

import httpx
import msal

from ..config import settings


class CrmMailClient:
    def __init__(self):
        tenant = settings.crm_mail_tenant_id
        client_id = settings.crm_mail_client_id
        mailbox = settings.crm_mail_mailbox
        thumbprint = settings.crm_mail_cert_thumbprint
        key_path = settings.crm_mail_private_key_path
        if not all((tenant, client_id, mailbox, thumbprint, key_path)):
            raise RuntimeError("CRM mail settings are incomplete.")
        try:
            private_key = Path(key_path).read_text(encoding="ascii")
        except OSError as exc:
            raise RuntimeError("The CRM service cannot read its mailbox key.") from exc
        self.mailbox_url = f"https://graph.microsoft.com/v1.0/users/{quote(mailbox, safe='')}"
        self.app = msal.ConfidentialClientApplication(
            client_id,
            authority=f"https://login.microsoftonline.com/{tenant}",
            client_credential={"private_key": private_key, "thumbprint": thumbprint},
            timeout=15,
        )

    def headers(self):
        result = self.app.acquire_token_for_client(scopes=["https://graph.microsoft.com/.default"])
        if "access_token" not in result:
            codes = ", ".join(str(code) for code in result.get("error_codes", []))
            raise RuntimeError(f"Microsoft token request failed ({result.get('error', 'unknown')}; codes: {codes}).")
        return {"Authorization": f"Bearer {result['access_token']}"}

    def check_read_access(self):
        response = httpx.get(
            f"{self.mailbox_url}/mailFolders/inbox/messages",
            params={"$top": "1", "$select": "id"},
            headers=self.headers(),
            timeout=15,
        )
        if response.status_code != 200:
            raise RuntimeError(f"Microsoft Graph mailbox read returned HTTP {response.status_code}.")

    def send(self, message: dict):
        response = httpx.post(
            f"{self.mailbox_url}/sendMail",
            headers=self.headers(),
            json={"message": message, "saveToSentItems": True},
            timeout=15,
        )
        if response.status_code != 202:
            raise RuntimeError(f"Microsoft Graph rejected the send request (HTTP {response.status_code}).")

    def purchase_invoice_documents(self, subjects, recipient, tus):
        """Read PDFs from the verified purchase conversation or a TU-specific reply."""
        fields='id,subject,conversationId,from,toRecipients,hasAttachments'
        def literal(value):
            return "'"+value.replace("'","''")+"'"
        recipient=recipient.casefold()
        with httpx.Client(headers=self.headers(),timeout=30) as client:
            def messages(path, condition):
                url=f'{self.mailbox_url}/{path}'
                params={'$filter':condition,'$select':fields,'$top':50}
                while url:
                    response=client.get(url,params=params);response.raise_for_status()
                    data=response.json()
                    yield from data['value']
                    url=data.get('@odata.nextLink');params=None
                    if url and not url.startswith('https://graph.microsoft.com/v1.0/'):
                        raise ValueError('Invalid Microsoft pagination link.')
            sent=[message for subject in subjects for message in messages('mailFolders/sentitems/messages','subject eq '+literal(subject))
                  if any(entry['emailAddress']['address'].casefold()==recipient for entry in message.get('toRecipients',[]))]
            conversations={message['conversationId'] for message in sent}
            if len(conversations)!=1:
                return
            found={m['id']:m for m in messages('messages','conversationId eq '+literal(next(iter(conversations))))}
            for tu in tus:
                for message in messages('messages','contains(subject,'+literal(tu)+')'):
                    found[message['id']]=message
            for message in found.values():
                sender=(message.get('from') or {}).get('emailAddress',{}).get('address','').casefold()
                if sender!=recipient or not message.get('hasAttachments'):
                    continue
                response=client.get(f'{self.mailbox_url}/messages/{quote(message["id"],safe="")}/attachments',params={'$top':50});response.raise_for_status()
                for attachment in response.json()['value']:
                    if attachment.get('@odata.type')!='#microsoft.graph.fileAttachment' or attachment.get('isInline') or not attachment.get('name','').lower().endswith('.pdf'):
                        continue
                    if attachment.get('size',0)>2_000_000:
                        continue
                    if not attachment.get('contentBytes'):
                        url=f'{self.mailbox_url}/messages/{quote(message["id"],safe="")}/attachments/{quote(attachment["id"],safe="")}'
                        detail=client.get(url);detail.raise_for_status();attachment=detail.json()
                    if attachment.get('contentBytes'):
                        yield {'name':attachment['name'],'data':b64decode(attachment['contentBytes'],validate=True)}

    def purchase_correspondence(self, subjects, recipient):
        """Find the exact sent purchase and return its conversation as original messages."""
        headers = self.headers()
        fields = 'id,subject,conversationId,toRecipients,webLink'
        with httpx.Client(headers=headers,timeout=30) as client:
            matches = []
            for subject in subjects:
                response = client.get(f'{self.mailbox_url}/mailFolders/sentitems/messages',
                    params={'$filter':"subject eq '"+subject.replace("'","''")+"'",'$select':fields,'$top':50})
                response.raise_for_status()
                matches.extend(message for message in response.json()['value'] if any(
                    entry['emailAddress']['address'].casefold()==recipient.casefold() for entry in message.get('toRecipients',[])))
            conversations = {message['conversationId'] for message in matches}
            if len(conversations)!=1:
                raise ValueError('Original purchase correspondence is missing or ambiguous.')
            conversation = next(iter(conversations))
            response = client.get(f'{self.mailbox_url}/messages',params={
                '$filter':"conversationId eq '"+conversation.replace("'","''")+"'",'$select':fields,'$top':50})
            response.raise_for_status()
            messages = {message['id']:message for message in [*matches,*response.json()['value']]}
            links, attachments = [], []
            remaining = 2_000_000  # keep the Graph sendMail request below its small-attachment limit
            for message in messages.values():
                if message.get('webLink','').startswith('https://'):
                    links.append((message['subject'],message['webLink']))
                if remaining<=0:
                    continue
                mime = client.get(f'{self.mailbox_url}/messages/{quote(message["id"],safe="")}/$value')
                mime.raise_for_status()
                if len(mime.content)>remaining:
                    continue
                remaining -= len(mime.content)
                attachments.append({'@odata.type':'#microsoft.graph.fileAttachment',
                    'name':f'Purchase correspondence {len(attachments)+1}.eml','contentType':'message/rfc822',
                    'contentBytes':b64encode(mime.content).decode('ascii')})
            if not (links or attachments):
                raise ValueError('Original purchase correspondence cannot be retrieved.')
            return links,attachments


if __name__ == "__main__":
    try:
        CrmMailClient().check_read_access()
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from None
    print("CRM mailbox read access verified.")
