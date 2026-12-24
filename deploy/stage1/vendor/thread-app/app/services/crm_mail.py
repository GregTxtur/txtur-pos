"""Certificate-backed Microsoft Graph client for the configured CRM mailbox."""
from pathlib import Path
from urllib.parse import quote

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


if __name__ == "__main__":
    try:
        CrmMailClient().check_read_access()
    except RuntimeError as exc:
        raise SystemExit(str(exc)) from None
    print("CRM mailbox read access verified.")
