"""Administrator-managed campaign settings and immutable postcard artwork revisions."""
import base64
import hashlib
import io
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from uuid import uuid4

from PIL import Image

ROOT = Path.cwd() / 'postcard-controls'
ART = Path.cwd() / 'lob-test-artwork'
BASE_FRONT = ART / 'TXTUR Lob TEST - Front.png'
BASE_BACK = ART / 'TXTUR Lob TEST - Approved Back v5.png'
SIZE = (1875, 1275)
SHOWROOMS = ('Richmond', 'Roanoke')


def _atomic(path, content):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(content)
    os.replace(file.name, path)


def _artwork(encoded):
    if not isinstance(encoded, str) or len(encoded) > 16_000_000:
        raise ValueError('Choose a PNG no larger than 12 MB.')
    try:
        raw = base64.b64decode(encoded, validate=True)
        with Image.open(io.BytesIO(raw)) as image:
            if image.format != 'PNG' or image.size != SIZE:
                raise ValueError('Artwork must be a 1875 × 1275 PNG including bleed.')
            image.verify()
    except (OSError, ValueError) as error:
        raise ValueError('Artwork must be a valid 1875 × 1275 PNG including bleed.') from error
    return raw


def _put(raw):
    digest = hashlib.sha256(raw).hexdigest()
    path = ROOT / 'art' / (digest + '.png')
    if not path.exists():
        _atomic(path, raw)
    return digest


def _path(digest):
    return ROOT / 'art' / (digest + '.png')


def load():
    path = ROOT / 'campaigns.json'
    if path.exists():
        return json.loads(path.read_text())
    front, back = _put(BASE_FRONT.read_bytes()), _put(BASE_BACK.read_bytes())
    campaigns = [{'id': market.lower(), 'name': market + ' homeowner', 'marketTag': market,
             'showroom': market, 'versions': [{'id': market.lower() + '-v5', 'front': front, 'back': back,
             'x': 146, 'y': 713, 'size': 270, 'label': 'Approved back v5'}]} for market in SHOWROOMS]
    _atomic(path, json.dumps(campaigns, indent=2).encode())
    return campaigns


def _thumbnail(digest):
    with Image.open(_path(digest)) as image:
        image.thumbnail((470, 320))
        out = io.BytesIO()
        image.convert('RGB').save(out, format='JPEG', quality=80)
    return 'data:image/jpeg;base64,' + base64.b64encode(out.getvalue()).decode()


def listing():
    return [{**campaign, 'versions': [dict(version, testProof=proof_status(campaign['id'], version['id']), frontPreview=_thumbnail(version['front']),
               backPreview=_thumbnail(version['back'])) if version == campaign['versions'][-1] else version
               for version in campaign['versions']]} for campaign in load()]


def save(fields):
    campaigns = load()
    ident = fields.get('id')
    current = next((item for item in campaigns if item['id'] == ident), None)
    if ident and not current:
        raise ValueError('Campaign no longer exists.')
    source = current or next((item for item in campaigns if item['id'] == fields.get('copyFrom')), None)
    if not source:
        raise ValueError('Choose a campaign to copy.')
    name, tag, showroom = (str(fields.get(key, '')).strip() for key in ('name', 'marketTag', 'showroom'))
    if not name or len(name) > 100 or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9 -]{0,39}', tag):
        raise ValueError('Enter a name and a unique market tag (up to 40 characters for the tag).')
    if showroom not in SHOWROOMS:
        raise ValueError('Select the showroom that receives consultation requests.')
    if any(item['marketTag'].casefold() == tag.casefold() and item is not current for item in campaigns):
        raise ValueError('This market tag is already assigned to another campaign.')
    prior = source['versions'][-1]
    try:
        x, y, size = (int(fields[key]) for key in ('x', 'y', 'size'))
    except (KeyError, TypeError, ValueError) as error:
        raise ValueError('Enter whole-pixel QR coordinates.') from error
    if not (size >= 180 and x >= 38 and y >= 38 and x + size <= 900 and y + size <= 1237):
        raise ValueError('Keep a QR of at least 180 px in the left safe area within the bleed.')
    updated = {'front': _put(_artwork(fields['front'])) if fields.get('front') else prior['front'],
               'back': _put(_artwork(fields['back'])) if fields.get('back') else prior['back'],
               'x': x, 'y': y, 'size': size}
    if current is None:
        current = {'id': uuid4().hex[:12], 'versions': []}
        campaigns.append(current)
    current.update(name=name, marketTag=tag, showroom=showroom)
    if not current['versions'] or any(updated[key] != prior[key] for key in updated):
        version_id = uuid4().hex
        current['versions'].append({'id': version_id, 'label': 'Revision '+str(len(current['versions'])+1), **updated})
    _atomic(ROOT / 'campaigns.json', json.dumps(campaigns, indent=2).encode())


def selected_for(market):
    campaign = next((item for item in load() if item['marketTag'].casefold() == market.casefold()), None)
    return campaign


def art_for(version_id, side):
    if side not in ('front', 'back'):
        raise ValueError('Choose front or back.')
    for campaign in load():
        for version in campaign['versions']:
            if version['id'] == version_id:
                return _path(version[side]).read_bytes()
    raise ValueError('Artwork revision not found.')


def render_revision(version_id, url):
    """Compose the checked QR onto an immutable back for a local proof."""
    import segno
    import zxingcpp

    version = next((version for campaign in load() for version in campaign['versions']
                    if version['id'] == version_id), None)
    if version is None:
        raise ValueError('Artwork revision not found.')
    back = Image.open(io.BytesIO(art_for(version_id, 'back'))).convert('RGB')
    code = segno.make_qr(url, error='M')
    scale = version['size'] // code.symbol_size(scale=1, border=4)[0]
    if scale < 3:
        raise ValueError('The QR slot is too small for this link.')
    output = io.BytesIO()
    code.save(output, kind='png', scale=scale, border=4)
    qr = Image.open(io.BytesIO(output.getvalue())).convert('RGB')
    offset = (version['size'] - qr.width) // 2
    back.paste(qr, (version['x'] + offset, version['y'] + offset))
    if [item.text for item in zxingcpp.read_barcodes(back, formats=zxingcpp.BarcodeFormat.QRCode)] != [url]:
        raise ValueError('The composed QR was not uniquely readable.')
    output = io.BytesIO()
    back.save(output, format='PNG', dpi=(300, 300))
    return output.getvalue()


def proof_status(campaign_id, version_id):
    path = ROOT / 'proofs' / campaign_id / (version_id + '.json')
    return json.loads(path.read_text()) if path.is_file() else {}


def submit_test_revision(db, campaign_id, version_id, client=None):
    """Submit fictional showroom proofs only; retain previous proof IDs across retries."""
    from datetime import datetime, timezone, timedelta
    import httpx
    from . import postcard_lob_test as lob, postcards
    from ..config import settings
    from urllib.parse import urlsplit

    lob.check_local()
    campaign = next((item for item in load() if item['id'] == campaign_id), None)
    if not campaign or not any(v['id'] == version_id for v in campaign['versions']):
        raise ValueError('Choose an existing campaign artwork revision.')
    if version_id.endswith('-v5'):
        raise ValueError('The original v5 proofs are available in Test batches.')
    market = campaign['showroom']
    _, _, card = next((row for row in lob.fixtures(db) if row[0].market == market))
    if not card:
        raise ValueError('Prepare the original fictional showroom test postcards first.')
    qr = settings.base_url.rstrip('/') + '/w/' + postcards.token_for(card.id)
    status = proof_status(campaign_id, version_id)
    path = ROOT / 'proofs' / campaign_id / (version_id + '.json')
    if not status.get('lobId'):
        now = datetime.now(timezone.utc)
        if status.get('attemptedAt') and now - datetime.fromisoformat(status['attemptedAt']) >= timedelta(hours=23):
            raise ValueError('Reconcile this earlier Lob Test request before retrying.')
        key = lob.test_secret()
        back = render_revision(version_id, qr)
        status.setdefault('attemptedAt', now.isoformat())
        _atomic(path, json.dumps(status).encode())
        street, zipcode = lob.SHOWROOMS[market]
        form = {'description': 'Thread artwork revision test - ' + market, 'size': '4x6', 'use_type': 'marketing',
                'to[name]': 'Fictional Test Recipient', 'to[address_line1]': street, 'to[address_city]': market,
                'to[address_state]': 'VA', 'to[address_zip]': zipcode, 'from[name]': 'TXTUR',
                'from[address_line1]': lob.SHOWROOMS['Roanoke'][0], 'from[address_city]': 'Roanoke',
                'from[address_state]': 'VA', 'from[address_zip]': lob.SHOWROOMS['Roanoke'][1]}
        try:
            response = (client.post if client else httpx.post)(lob.API, auth=(key, ''), data=form,
                files={'front': ('front.png', art_for(version_id, 'front'), 'image/png'),
                       'back': ('back.png', back, 'image/png')},
                headers={'Idempotency-Key': 'thread-template-' + campaign_id + '-' + version_id}, timeout=60)
        except httpx.RequestError as error:
            raise ValueError('Lob Test did not confirm this request. Retry from Thread.') from error
        if not response.is_success:
            raise ValueError(f'Lob Test rejected the artwork revision (HTTP {response.status_code}).')
        result = response.json()
        if not str(result.get('id', '')).startswith('psc_'):
            raise ValueError('Unexpected Lob Test response; reconcile before retrying.')
        status['lobId'] = result['id']
        status['proofUrl'] = result.get('url', '')
        _atomic(path, json.dumps(status).encode())
    url = status.get('proofUrl', '')
    parsed = urlsplit(url)
    host = parsed.hostname or ''
    if not status.get('proofVerified') and parsed.scheme == 'https' and (host == 'lob-assets.com' or host.endswith(('.lob-assets.com','.lob.com','.amazonaws.com','.cloudfront.net'))):
        try:
            import pymupdf
            import zxingcpp
            result = (client.get if client else httpx.get)(url, timeout=15, follow_redirects=False)
            if result.is_success and result.content.startswith(b'%PDF'):
                codes = []
                with pymupdf.open(stream=result.content, filetype='pdf') as document:
                    for page in document:
                        pix = page.get_pixmap(dpi=300, alpha=False)
                        image = Image.frombytes('RGB', (pix.width, pix.height), pix.samples)
                        codes.extend(code.text for code in zxingcpp.read_barcodes(image, formats=zxingcpp.BarcodeFormat.QRCode))
                status['proofVerified'] = codes == [qr]
                _atomic(path.with_suffix('.pdf'), result.content)
                _atomic(path, json.dumps(status).encode())
        except (httpx.HTTPError, OSError, ValueError, RuntimeError):
            pass
    return status
