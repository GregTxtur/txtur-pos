"""Fictional customer journey across the Sales ID service, Spec and Area.

Runs its own throwaway copies on spare ports with empty data, so it never reads or
writes the staging or live records. Usage: python3 journey.py /opt/txtur-stage/spec
"""
import json, os, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path

CODE = Path(sys.argv[1]).resolve()
SPEC, AREA = 'https://spec.txturtools.com', 'https://area.txturtools.com'
REG, SP, AR = 18014, 18016, 18017
failed = []


def post(port, path, body, origin):
    request = urllib.request.Request(f'http://127.0.0.1:{port}{path}', json.dumps(body).encode(),
                                     {'Content-Type': 'application/json', 'Origin': origin})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as error:
        return json.loads(error.read())


def check(name, ok, detail=''):
    print(('PASS ' if ok else 'FAIL ') + name + ('' if ok else ' ' + json.dumps(detail)[:300]))
    if not ok:
        failed.append(name)


with tempfile.TemporaryDirectory() as folder:
    root = Path(folder)
    (root / 'spec').mkdir()
    for name in ('backend', 'site'):
        (root / 'spec' / name).symlink_to(CODE / name)
    vendor = CODE / 'deploy/stage1/vendor'
    env = {**os.environ, 'PYTHONDONTWRITEBYTECODE': '1',
           'TXTUR_SALES_PRIVATE_DIR': str(root / 'registry'), 'TXTUR_SALES_CONFIG': str(root / 'cfg.js'),
           'TXTUR_SALES_BRIDGE_PORT': str(REG), 'TXTUR_PROJECT_SERVICE_URL': f'http://127.0.0.1:{REG}',
           'TXTUR_PROJECT_SERVICE_TOKEN_FILE': str(root / 'registry/project-service-token'),
           'TXTUR_POS_ORIGIN': SPEC, 'TXTUR_AREA_ORIGIN': AREA, 'TXTUR_AREA_PROJECT_STORE': str(root / 'plans'),
           'TXTUR_CATALOG_SITE': str(root / 'spec/site'), 'TXTUR_SPEC_CHECKOUT': str(CODE / 'backend/checkout.cjs')}
    for key in list(env):
        if key.startswith('TXTUR_SHOPIFY'):
            del env[key]
    commands = [[vendor / 'thread-beta/sales_bridge.py'], [CODE / 'backend/server.py', root / 'spec/site', SP],
                [vendor / 'area/serve.py', AR]]
    running = []
    try:
        for command in commands:
            running.append(subprocess.Popen([sys.executable, *map(str, command)], env=env,
                                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL))
            time.sleep(1.5)
        spec = lambda **body: post(SP, '/api/checkout', body, SPEC)
        area = lambda **body: post(AR, '/projects', body, AREA)
        spec(posLookup='quoteStaffAdd', firstName='Test', lastName='Admin', email='admin@example.com', pin='4821', showroom='roanoke')
        signed = spec(posLookup='quoteStaffSignIn', pin='4821')
        check('staff sign-in by PIN', signed.get('session'), signed)
        token = signed.get('session', '')
        bridge = lambda **request: spec(posLookup='quoteSalesBridge', session=token, request=request)
        made = bridge(action='create', customer='Fictional Customer', email='fictional@example.com', phone='5405550100', title='Fictional living room')
        sale = made.get('opportunity', {})
        check('lead gets a six-digit Sales ID', len(sale.get('salesId', '')) == 6, made)
        moved = bridge(action='promote', id=sale.get('id', ''))
        check('lead becomes a project with the same ID', moved.get('opportunity', {}).get('projectId') == sale.get('salesId'), moved)
        found = bridge(action='search', query=sale.get('salesId', ''))
        check('found again by Sales ID', len(found.get('customers', [])) == 1, found)
        line = {'product': 'sway-7-sofa', 'quantity': 1, 'amount': 3589, 'title': 'Sway 7′ Sofa', 'details': [],
                'selections': {'material': 'fabric', 'depth': 'standard', 'insert': 'foam', 'legWood': 'German Beech'}}
        cart = {'lines': [line], 'discounts': {}, 'fulfillment': 'pickup', 'salesOpportunityId': sale.get('id'),
                'customer': {'name': 'Fictional Customer', 'email': 'fictional@example.com'}}
        saved = spec(posLookup='quoteSave', session=token, cart=cart)
        check('quote saved to the project', saved.get('quote', {}).get('number') and not saved.get('projectSyncError'), saved)
        reopened = spec(posLookup='quoteFind', session=token, search=sale.get('salesId', ''))
        check('quote found by Sales ID', len(reopened.get('quotes', [])) == 1, reopened)
        import uuid
        compared = spec(posLookup='quoteCompareSave', session=token, id='CP-' + str(uuid.uuid4()), salesOpportunityId=sale.get('id'),
                        items=[{'product': 'sway-7-sofa'}, {'product': 'shelter-8-sofa'}])
        check('comparison saved to the project', compared.get('comparison'), compared)
        planner = area(action='signIn', pin='4821')
        check('Area accepts the same PIN', planner.get('session'), planner)
        state = {'walls': [], 'pieces': [], 'measures': [], 'openings': [], 'cursor': [0, 0], 'salesOpportunityId': sale.get('id')}
        plan = area(action='save', session=planner.get('session', ''), state=state, title='Plan A')
        check('Area plan saved to the project', plan.get('id') and not plan.get('projectSyncError'), plan)
        opened = area(action='open', session=planner.get('session', ''), id=plan.get('id'))
        check('Area plan reopens with the Sales ID', opened.get('project', {}).get('salesProjectId') == sale.get('salesId'), opened)
        whole = bridge(action='get', id=sale.get('id', ''))
        kinds = sorted(item['app'] for item in whole.get('artifacts', []))
        check('project lists quote, comparison and plan', kinds == ['Area', 'Spec', 'Spec Compare'], kinds)
        paid = spec(**{**cart, 'session': token})
        check('checkout refuses to run without Shopify keys', 'error' in paid and 'url' not in paid, paid)
    finally:
        for process in running:
            process.terminate()
print('ALL PASS' if not failed else f'{len(failed)} FAILED')
sys.exit(bool(failed))
