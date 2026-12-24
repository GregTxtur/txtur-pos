"""Narrow Airtable adapter for an approved sandbox only. Record writes are absent."""
import base64
import hashlib
import hmac
import re
import time
from urllib.parse import urlsplit

import httpx

from .fulfillment import DeliveryMapping
from .orders_sync import AT_BASE

API = 'https://api.airtable.com/v0'


def verify_notification(body: bytes, signature: str, secret_base64: str):
    try:
        key = base64.b64decode(secret_base64, validate=True)
    except (TypeError, ValueError):
        return False
    expected = 'hmac-sha256=' + hmac.new(key, body, hashlib.sha256).hexdigest()
    return bool(key and hmac.compare_digest(expected, signature))


class AirtableSandboxReader:
    def __init__(self, *, enabled: bool, base_id: str, table_id: str, token: str,
                 mapping: DeliveryMapping, client=None):
        if not enabled or base_id == AT_BASE:
            raise ValueError('A separately approved Airtable sandbox base is required.')
        if not re.fullmatch(r'app[A-Za-z0-9]{14}', base_id) or not re.fullmatch(r'tbl[A-Za-z0-9]{14}', table_id) or not token:
            raise ValueError('Configure the approved sandbox base, table and read-only token on the server.')
        for field in (mapping.order, mapping.status, mapping.scheduled, mapping.actual):
            if not re.fullmatch(r'fld[A-Za-z0-9]{14}', field):
                raise ValueError('Use approved Airtable field IDs.')
        self.base_id, self.table_id, self.mapping = base_id, table_id, mapping
        self._headers = {'Authorization': 'Bearer ' + token}
        self._client = client or httpx.Client(timeout=25, follow_redirects=False, trust_env=False)
        self._owns_client = client is None

    def close(self):
        if self._owns_client:
            self._client.close()

    def _request(self, method, path, **kwargs):
        # Only explicitly named methods below control endpoint paths. No generic write API.
        for attempt in range(3):
            try:
                response = self._client.request(method, API + path, headers=self._headers, **kwargs)
            except httpx.RequestError as exc:
                raise RuntimeError('Airtable sandbox request failed') from exc
            if response.status_code == 429 and attempt < 2:
                time.sleep(30)
                continue
            if not response.is_success:
                raise RuntimeError(f'Airtable sandbox request rejected (HTTP {response.status_code})')
            return response.json()
        raise RuntimeError('Airtable sandbox rate limit')

    def records(self):
        records, offset, seen = [], None, set()
        while True:
            params = [('pageSize', '100'), ('returnFieldsByFieldId', 'true')]
            params += [('fields[]', field) for field in dict.fromkeys((self.mapping.order, self.mapping.status, self.mapping.scheduled, self.mapping.actual))]
            if offset:
                params.append(('offset', offset))
            result = self._request('GET', f'/{self.base_id}/{self.table_id}', params=params)
            if not isinstance(result.get('records'), list):
                raise RuntimeError('Incomplete Airtable snapshot')
            records.extend(result['records'])
            offset = result.get('offset')
            if not offset:
                return records
            if offset in seen:
                raise RuntimeError('Airtable pagination repeated a cursor')
            seen.add(offset)
            time.sleep(.25)

    def create_webhook(self, notification_url):
        url = urlsplit(notification_url)
        if url.scheme != 'https' or not url.hostname or url.username or url.password or url.fragment:
            raise ValueError('Use the approved HTTPS sandbox webhook endpoint.')
        return self._request('POST', f'/bases/{self.base_id}/webhooks', json={
            'notificationUrl': notification_url,
            'specification': {'options': {'filters': {'dataTypes': ['tableData'], 'recordChangeScope': self.table_id}}},
        })

    def refresh_webhook(self, webhook_id):
        if not re.fullmatch(r'ach[A-Za-z0-9]{14}', webhook_id):
            raise ValueError('Invalid webhook ID.')
        return self._request('POST', f'/bases/{self.base_id}/webhooks/{webhook_id}/refresh')
