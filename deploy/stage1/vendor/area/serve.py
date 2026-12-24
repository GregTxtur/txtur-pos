"""Serve the planner and read its footprints from the current POS catalog."""
from functools import partial
from html import unescape
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import json
from math import isfinite
import re
import subprocess
import os
from threading import Lock
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from matrix_release import pricing_data, load_release
from catalog_presentation import catalog_prices
import sys
from uuid import uuid4
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parent
SITE = Path(os.environ.get('TXTUR_CATALOG_SITE', ROOT.parent / 'desktop-website-preview/current'))
STORE = Path(os.environ.get('TXTUR_AREA_PROJECT_STORE', ROOT.parent / 'space-planner-projects'))
SAVE_LOCK = Lock()
CHECKOUT = Path(os.environ.get('TXTUR_SPEC_CHECKOUT', ROOT.parent.parent / 'outputs/txtur-configurator/checkout.cjs'))
ORIGIN = 'http://127.0.0.1:60452'
SPEC_URL = os.environ.get('TXTUR_AREA_SPEC_URL', 'http://127.0.0.1:60445/configurator/staff-study.html')


def pos(action, **fields):
    result = subprocess.run(['node', str(CHECKOUT), str(SITE / 'configurator')],
                            input=json.dumps(dict(posLookup=action, **fields)),
                            text=True, capture_output=True, timeout=12)
    return json.loads(result.stdout)


def project_request(staff, fields):
    token_path = Path(os.environ.get('TXTUR_PROJECT_SERVICE_TOKEN_FILE',
        ROOT.parents[2] / 'Thread/thread-beta/.sales-bridge/project-service-token'))
    service = os.environ.get('TXTUR_PROJECT_SERVICE_URL', 'http://127.0.0.1:60459')
    try:
        body = json.dumps({'app':'Area','actor':{'email':staff['email'],'name':staff['name'],'showroom':staff.get('showroom','')},
                           'request':fields}).encode()
        request = Request(service.rstrip('/')+'/projects', data=body, headers={
            'Content-Type':'application/json','X-TXTUR-Project-Service':token_path.read_text().strip()})
        with urlopen(request, timeout=6) as response:
            return json.loads(response.read())
    except HTTPError as error:
        raise ValueError(json.loads(error.read()).get('error','Project request failed.'))
    except (OSError, KeyError):
        raise ValueError('The shared project service is unavailable. Try again before changing the project.')


def accessible_plan(staff, plan_id):
    if not re.fullmatch(r'[a-f0-9]{32}', plan_id or ''):
        return None
    own = STORE / staff['id'] / (plan_id+'.json')
    if own.is_file():
        return own
    for path in STORE.glob('*/'+plan_id+'.json'):
        if json.loads(path.read_text()).get('state',{}).get('salesOpportunityId'):
            return path
    return None


def save_plan(staff, request):
    state = request['state']
    if not isinstance(state, dict) or any(not isinstance(state.get(key), list)
            for key in ('walls','pieces','measures','openings','cursor')):
        raise ValueError('The plan could not be read.')
    plan_id = request.get('id') or ''
    with SAVE_LOCK:
        target = accessible_plan(staff, plan_id) if plan_id else None
        if plan_id and not target:
            raise ValueError('Saved project could not be found.')
        previous = json.loads(target.read_text()) if target else None
        association = state.get('salesOpportunityId')
        if previous and previous['state'].get('salesOpportunityId') and association != previous['state']['salesOpportunityId']:
            raise ValueError('This plan already belongs to another project. Start a new plan.')
        title, client, email, draft = [str(request.get(key, '')).strip()[:254]
                                    for key in ('title','client','email','draft')]
        shared = None
        if association:
            shared = project_request(staff, {'action':'get','id':association})['opportunity']
            if not shared.get('projectId'):
                raise ValueError('Move the lead to Drafting before saving a project plan.')
            if email and email.casefold()!=shared['email'] and not (previous and previous['email'].casefold()==email.casefold()):
                raise ValueError('This plan belongs to a different customer.')
            if shared.get('archivedStatus'):raise ValueError('Reopen this archived sales record in Thread before revising a plan.')
            client,email = shared['customer'],shared['email']
        owner = target.parent if target else STORE/staff['id']
        owner.mkdir(parents=True,exist_ok=True,mode=0o700)
        if not title:
            title = (shared['title']+' · Plan') if shared else (client+' · Plan' if client else 'Plan')
        plan_id = plan_id or uuid4().hex
        target = owner/(plan_id+'.json')
        data = dict(id=plan_id,title=title,client=client,email=email,draft=draft,state=state,
                    salesProjectId=shared['salesId'] if shared else None,salesTitle=shared['title'] if shared else None)
        revision = previous.get('revision',1) if previous else 0
        if previous and request.get('revision',1)!=revision:
            raise ValueError('This plan was revised by another associate. Reopen it before saving.')
        if not previous or any(previous.get(key)!=data[key] for key in data):
            revision += 1
            changed=[key for key in ('walls','pieces','measures','openings','paths') if not previous or previous['state'].get(key)!=state.get(key)]
            summary=('Updated '+', '.join(changed)) if previous else f"Created layout with {len(state['pieces'])} furniture items"
            data.update(revision=revision,updatedBy={'email':staff['email'],'name':staff['name'],'showroom':staff.get('showroom','')},revisionDetail=summary)
            temporary = owner/(uuid4().hex+'.tmp')
            temporary.write_text(json.dumps(data))
            temporary.replace(target)
        else:
            data=previous
        response={'id':plan_id,'title':title,'revision':revision}
        if association:
            try:
                project_request(data.get('updatedBy') or staff,{'action':'link','id':association,'record':plan_id,
                    'title':title,'revision':str(revision),
                    'description':data.get('revisionDetail') or f"Layout revision {revision} · {len(state['pieces'])} furniture items"})
            except ValueError as error:
                response['projectSyncError']=str(error)
        return response


def catalog_photo(path):
    if not isinstance(path, str) or not re.fullmatch(r'/img/[\w./ -]+\.(?:webp|jpe?g|png|avif)', path, re.I):
        return None
    root = (SITE / 'img').resolve()
    file = (SITE / path.lstrip('/')).resolve()
    return file if file.is_relative_to(root) and file.is_file() else None


def catalog_items():
    matrix = pricing_data(SITE / 'configurator', 'matrix.json')
    presentation = catalog_prices(SITE / 'configurator', matrix)
    artwork = json.loads((SITE / 'configurator/phase-one-artwork.json').read_text())
    shop = (SITE / 'collections/index.html').read_text()
    thumbnails = dict(re.findall(r'<a class="card product-card" href="([^"]+)"[^>]*>\s*<img\b[^>]*src="([^"]+)"', shop))
    categories = {}
    for section in re.findall(r'<section [^>]*class="shop-category"[^>]*>(.*?)</section>', shop, re.S):
        category = unescape(re.search(r'<h2[^>]*>([^<]+)', section)[1])
        family = category
        for item in re.finditer(r'<h3 class="shop-group-title"[^>]*>([^<]+)|href="(/collections/[^"]+/)"', section):
            if item[1]:
                family = unescape(item[1])
            else:
                categories[item[2]] = (category, family)
    shape_rules = json.loads((ROOT / 'catalog-shapes.json').read_text())
    data = []
    seat_requests = []
    for route, (category, family) in categories.items():
        page = SITE / route.lstrip('/') / 'index.html'
        if not page.is_file():
            continue
        html = page.read_text()
        match = re.search(r'data-config="([^"]+)"', html)
        product = matrix['products'].get(match[1], {}) if match else {}
        if product.get('shopHidden'):
            continue
        images = artwork.get(match[1], {}).get('bySku', {}) if match else {}
        hero = re.search(r'<img\b[^>]*class="main"[^>]*src="([^"]+)"', html)
        standard = product.get('default', {})
        options = product.get('tableVariants') or product.get('tableSizes') or [standard]
        handed = {standard.get('orientation'): standard} if standard.get('orientation') else {}
        if handed:
            for variant in sorted(product.get('variants', []), key=lambda row: row.get('layout') != standard.get('layout')):
                if variant.get('orientation'):
                    handed.setdefault(variant['orientation'], variant)
            options = list(handed.values())
        seen = set()
        for option in [standard, *options]:
            dims = option.get('dimensions') or {}
            orientation = option.get('orientation')
            extension = option.get('verifiedChaiseExtension') or standard.get('verifiedChaiseExtension')
            if orientation and product.get('chaiseExtensions'):
                extension = extension or product['chaiseExtensions'][-1]
                dims = {**dims, 'depth': product['chaiseBodyDepth'] + extension}
            width, depth = dims.get('width'), dims.get('depth')
            if not isinstance(width, (int, float)) or not isinstance(depth, (int, float)) or min(width, depth) <= 0:
                continue
            size = option.get('size') or option.get('name') or ''
            identity = (width, depth, size.lower(), orientation)
            if identity in seen:
                continue
            seen.add(identity)
            title = product['title']
            shape = next((kind for kind, patterns in shape_rules.items()
                          if any(re.search(pattern, title, re.I) for pattern in patterns)), None)
            if not shape:
                shape = ('ellipse' if re.search(r'\b(?:round|oval)\b', size or title, re.I)
                         else 'sofa' if category == 'Sofas & Loveseats' and not re.search(r'chaise', title, re.I)
                         else 'rectangle')
            if handed or options == [standard]:
                prices = [presentation.get(match[1], {}).get('starting') or product.get('displayPrice') or product.get('price') or standard.get('price')]
            else:
                prices = [variant.get('price') for variant in options
                          if (variant.get('size') or variant.get('name') or '').lower() == size.lower()]
                if not any(type(price) in (int, float) and isfinite(price) and price >= 0 for price in prices):
                    prices = [option.get('price')]
            prices = [price for price in prices if type(price) in (int, float) and isfinite(price) and price >= 0]
            photos = []
            for variant in [option, *product.get('variants', [])]:
                sku = variant.get('sku')
                if variant is not option and (
                    variant.get('orientation') != orientation
                    or any((variant.get('dimensions') or {}).get(axis) != (option.get('dimensions') or {}).get(axis)
                           for axis in ('width', 'depth'))
                ):
                    continue
                path = images.get(str(sku), {}).get('primary')
                if catalog_photo(path) and all(photo['src'] != '/catalog-photo' + path for photo in photos):
                    photos.append(dict(id=str(sku), label=variant.get('layout') or variant.get('name') or title,
                                       src='/catalog-photo' + path))
            default_photo = thumbnails.get(route) or (hero[1] if hero else None)
            if not photos and not orientation and default_photo and default_photo.startswith('/img/phase-one/') and catalog_photo(default_photo):
                photos.append(dict(id='default', label='Catalog image', src='/catalog-photo' + default_photo))
            data.append(dict(name=title, category=category, family=family, width=width, depth=depth,
                             size=size, shape=shape, route=route, orientation=orientation, photos=photos,
                             layout=option.get('layout') if orientation else None, chaiseExtension=extension,
                             startingPrice=min(prices) if prices else None))
            if match and re.match(r'^(?:sleek|sway|shelter|roll)-', match[1]) and not re.search(r'sleeper|ottoman', match[1]):
                seat_requests.append((len(data)-1, dict(id=match[1], layout=option.get('layout'),
                    orientation=orientation, extension=extension)))
    if seat_requests:
        result = subprocess.run(['node', str(ROOT / 'catalog-seating.mjs'),
                                 str(SITE / 'configurator/pricing.js')],
                                input=json.dumps(dict(matrix=matrix, requests=[request for _, request in seat_requests])),
                                text=True, capture_output=True, timeout=12, check=True)
        updates = dict(zip((index for index, _ in seat_requests), json.loads(result.stdout)))
        expanded = []
        for index, item in enumerate(data):
            options = updates.get(index)
            if not options:
                expanded.append(item)
                continue
            configurable_depth = any(option['deepSeat'] for option in options)
            for option in options:
                # Keep the existing standard starting price for ordinary seating.
                if not option['deepSeat'] and option['chaiseExtension'] is None:
                    option['startingPrice'] = item['startingPrice']
                expanded.append({**item, **option, 'depthOptions': configurable_depth})
        data = expanded
    return data


class Preview(SimpleHTTPRequestHandler):
    def list_directory(self, path):
        return self.send_error(404)

    def send_json(self, payload, status=200):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        if self.path != '/projects':
            return self.send_json({'error': 'Unknown planner action.'}, 404)
        if self.headers.get('Origin') != ORIGIN or self.headers.get_content_type() != 'application/json':
            return self.send_json({'error': 'Open the planner before submitting a project.'}, 403)
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= 8000000:
                return self.send_json({'error': 'This project is too large to save.'}, 413)
            request = json.loads(self.rfile.read(length))
            action = request.get('action')
            if action == 'signIn':
                result = pos('quoteStaffSignIn', pin=request.get('pin', ''))
                if not result.get('staff'):
                    return self.send_json({'error': 'PIN was not accepted.'}, 401)
                return self.send_json({**result,'specUrl':SPEC_URL})
            token = request.get('session', '')
            staff = pos('quoteStaffStatus', session=token).get('staff')
            if not staff or not re.fullmatch(r'[a-f0-9-]{36}', staff['id']):
                return self.send_json({'error': 'Sign in with your POS PIN.'}, 401)
            if action == 'status':
                return self.send_json({'staff': staff,'specUrl':SPEC_URL})
            if action == 'projectBridge':
                fields=request.get('request')
                if not isinstance(fields,dict) or fields.get('action') not in {'search','list','get','create','promote','updateCustomer','customerHistory','rename','assign'}:
                    raise ValueError('Unsupported project request.')
                return self.send_json(project_request(staff,fields))
            if action == 'prepareSale':
                association=request.get('salesOpportunityId')
                if association:
                    shared=project_request(staff,{'action':'get','id':association})['opportunity']
                    if not shared.get('projectId') or shared.get('archivedStatus'): raise ValueError('Select an active drafting project first.')
                    request.update(client=shared['customer'],email=shared['email'])
                catalog = catalog_items()
                lines = []
                for item in request['items']:
                    if not isinstance(item, dict):
                        raise ValueError('The product list could not be read.')
                    matches = [entry for entry in catalog if all(
                        entry[key] == item.get(key) for key in ('name', 'width', 'depth', 'size'))
                        and (not item.get('route') or entry['route'] == item['route'])
                        and (not item.get('orientation') or entry.get('orientation') == item['orientation'])
                        and ('deepSeat' not in item or entry.get('deepSeat') == item['deepSeat'])
                        and (item.get('chaiseExtension') is None or entry.get('chaiseExtension') == item['chaiseExtension'])]
                    quantity = item.get('quantity')
                    if len(matches) != 1:
                        raise ValueError('Select an unambiguous POS size, seat depth and chaise extension.')
                    if type(quantity) is not int or not 1 <= quantity <= 99:
                        raise ValueError('Enter quantities between 1 and 99.')
                    entry = matches[0]
                    lines.append({**entry, 'quantity': quantity})
                result = pos('quotePlanSave', session=token, lines=lines,
                             title=request.get('title'), client=request.get('client'), email=request.get('email'),
                             salesOpportunityId=request.get('salesOpportunityId'))
                if not result.get('id'):
                    raise ValueError(result.get('error') or 'Could not prepare the POS sale.')
                return self.send_json(result)
            if action == 'findDrafts':
                term = str(request.get('term', '')).strip()
                if len(term) < 2:
                    raise ValueError('Enter a draft number, customer name, or email.')
                records = pos('quoteFind', session=token, search=term).get('quotes', [])
                return self.send_json({'matches': [
                    {'number': record['number'], 'name': ((record.get('cart') or {}).get('customer') or {}).get('name', ''),
                     'salesId': (record.get('salesReference') or {}).get('salesId') or (record.get('cart') or {}).get('salesProjectId'),
                     'title': (record.get('salesReference') or {}).get('title') or (record.get('cart') or {}).get('salesTitle')}
                    for record in records]})
            if action == 'draft':
                number = str(request.get('number', '')).strip().upper()
                if not re.fullmatch(r'QT-[A-F0-9-]{36}', number):
                    raise ValueError('Enter the full POS draft number.')
                matches = pos('quoteFind', session=token, search=number).get('quotes', [])
                draft = next((row for row in matches if row['number'].upper() == number), None)
                if not draft:
                    raise ValueError('That saved POS draft could not be found.')
                customer = draft['cart'].get('customer') or {}
                release = load_release(SITE / 'configurator')
                result = subprocess.run(['node', str(ROOT / 'draft-footprints.mjs'),
                                         str((SITE / 'configurator').resolve()), str(CHECKOUT.parent)],
                                        input=json.dumps(dict(cart=draft['cart'], pricing=release['data'] if release else None)),
                                        text=True, capture_output=True, timeout=12)
                if result.returncode:
                    return self.send_json({'error': 'The saved draft footprints could not be loaded.'}, 503)
                return self.send_json({'client': customer.get('name', ''),
                                       'email': customer.get('email', ''), 'draft': draft['number'],
                                       'salesOpportunityId': draft['cart'].get('salesOpportunityId'),
                                       'items': json.loads(result.stdout)})
            owner = STORE / staff['id']
            owner.mkdir(parents=True, exist_ok=True, mode=0o700)
            if action == 'list':
                projects=[]
                shared_records={}
                shared_unavailable=False
                try:
                    shared_records={entry['id']:entry for entry in project_request(staff,{'action':'directory'})['opportunities']}
                except ValueError:
                    shared_unavailable=True
                for path in STORE.glob('*/*.json'):
                    project=json.loads(path.read_text())
                    association=project.get('state',{}).get('salesOpportunityId')
                    if path.parent!=owner and not association:
                        continue
                    item={key:project.get(key) for key in ('id','title','client','salesProjectId','salesTitle')}
                    item['salesOpportunityId']=association
                    shared=shared_records.get(association)
                    if shared:
                        item.update(salesProjectId=shared['salesId'],salesTitle=shared['title'],
                                    client=shared['customer'],titleAliases=shared['titleAliases'],archivedStatus=shared['archivedStatus'])
                    projects.append(item)
                return self.send_json({'projects':projects,'opportunities':list(shared_records.values()),'sharedUnavailable':shared_unavailable})
            if action == 'open':
                target=accessible_plan(staff,request.get('id'))
                if not target: return self.send_json({'error':'Saved project could not be found.'},404)
                project=json.loads(target.read_text())
                if project.get('state',{}).get('salesOpportunityId'):
                    shared=project_request(staff,{'action':'get','id':project['state']['salesOpportunityId']})['opportunity']
                    project.update(client=shared['customer'],email=shared['email'],salesProjectId=shared['salesId'],salesTitle=shared['title'])
                return self.send_json({'project':project})
            if action != 'save':
                return self.send_json({'error':'Unknown planner action.'},400)
            return self.send_json(save_plan(staff,request))
        except (ValueError, TypeError, KeyError) as error:
            return self.send_json({'error': str(error) if isinstance(error, ValueError) else 'Invalid planner request.'}, 400)
        except (OSError, subprocess.SubprocessError):
            return self.send_json({'error': 'The local POS or project store is unavailable.'}, 503)


    def do_GET(self):
        name = unquote(urlsplit(self.path).path).rsplit('/', 1)[-1]
        if name.startswith('.') or name.endswith(('.py', '.md')):
            return self.send_error(404)
        if self.path.startswith('/catalog-photo/'):
            file = catalog_photo(unquote(urlsplit(self.path).path.removeprefix('/catalog-photo')))
            if file is None:
                return self.send_error(404)
            with file.open('rb') as image:
                self.send_response(200)
                self.send_header('Content-Type', self.guess_type(str(file)))
                self.send_header('Content-Length', str(file.stat().st_size))
                self.end_headers()
                self.copyfile(image, self.wfile)
            return
        if self.path == '/api/pricing-version':
            try:
                release = load_release(SITE / 'configurator')
                return self.send_json({'source':'Matrix' if release else 'bundled', 'version':release['version'] if release else None})
            except (OSError, ValueError, KeyError, TypeError):
                return self.send_json({'error':'Approved Matrix pricing is unavailable.'}, 503)
        if self.path == '/vignette-components.json':
            try:
                components = pricing_data(SITE / 'configurator', 'sectional-components.json')
                result = subprocess.run(['node', str(ROOT / 'vignette-components.mjs'), str(SITE / 'configurator')],
                                        input=json.dumps(components), text=True, capture_output=True, check=True, timeout=12)
                return self.send_json(json.loads(result.stdout))
            except (OSError, ValueError, subprocess.SubprocessError):
                return self.send_json({'error': 'Modular furniture options are unavailable.'}, 503)
        if self.path != '/catalog.json':
            return super().do_GET()
        try:
            self.send_json(catalog_items())
        except (OSError, ValueError, KeyError, TypeError):
            self.send_json({"error":"Approved Matrix pricing is unavailable."}, 503)


if __name__ == '__main__':
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 60452
    ORIGIN = os.environ.get('TXTUR_AREA_ORIGIN') or f'http://127.0.0.1:{port}'
    if os.environ.get('TXTUR_AREA_ORIGIN') and not re.fullmatch(r'https://[a-zA-Z0-9.-]+', ORIGIN):
        raise SystemExit('Set TXTUR_AREA_ORIGIN to the HTTPS planner origin.')
    ThreadingHTTPServer(('127.0.0.1', port), partial(Preview, directory=str(ROOT))).serve_forever()
