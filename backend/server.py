"""Local checkout preview and isolated Wi-Fi register demo."""
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address, IPv4Network
import json
import os
import re
from pathlib import Path
import subprocess
from threading import Lock
from urllib.parse import urlsplit
from matrix_release import load_release, NAMES
from matrix_catalog import updated_catalog
import sys
from material_inventory import InventoryReader

site = Path(sys.argv[1])
port = int(sys.argv[2]) if len(sys.argv) > 2 else 60444
checkout = Path(__file__).with_name('checkout.cjs')
matrixify = Path(__file__).with_name('matrixify.cjs')
lan_demo = "--lan-demo" in sys.argv[3:]
host = sys.argv[sys.argv.index("--lan-demo") + 1] if lan_demo else "127.0.0.1"
if lan_demo and not any(IPv4Address(host) in IPv4Network(block)
                        for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")):
    raise SystemExit("Use a private Wi-Fi IPv4 address for the POS demo.")
browser_setup = False
allowed_origins = ({f"http://{host}:{port}"} if lan_demo else
                   {f"http://127.0.0.1:{port}", f"http://localhost:{port}"})
staff_origin = os.environ.get('TXTUR_POS_ORIGIN')
if staff_origin:
    if not re.fullmatch(r'https://[a-zA-Z0-9.-]+', staff_origin):
        raise SystemExit('Set TXTUR_POS_ORIGIN to the HTTPS register origin.')
    allowed_origins.add(staff_origin)
demo_quote_actions = {"quoteStaffStatus", "quoteStaffAdd", "quoteStaffSignIn", "quoteStaffList",
                      "quoteFind", "quoteSave", "quoteReview", "quoteShare", "quoteWorkCurrent", "quoteWorkSet"}
shopify_credentials = None
matrixify_token = None
matrixify_attempts = {}
matrixify_lock = Lock()
inventory = InventoryReader(site / "configurator")


class PreviewHandler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('X-TXTUR-Preview', 'website')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Security-Policy', "default-src 'self' data: blob:; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; form-action 'none'")
        super().end_headers()

    def send_json(self, status, payload):
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def list_directory(self, path):
        return self.send_error(404)

    def do_GET(self):
        route = urlsplit(self.path).path
        name = route.removeprefix('/configurator/') if route.startswith('/configurator/') else None
        if name in NAMES or route == '/api/pricing-version':
            try:
                release = load_release(site / 'configurator')
                if route == '/api/pricing-version':
                    return self.send_json(200, {'source': 'Matrix' if release else 'bundled', 'version': release['version'] if release else None})
                if release:
                    return self.send_json(200, release['data'][NAMES[name]])
            except (OSError, ValueError, KeyError, TypeError):
                return self.send_json(503, {'error': 'Approved Matrix pricing is unavailable. Contact the sales team.'})
        if self.path == "/api/material-inventory":
            try:
                return self.send_json(200, inventory.read())
            except (OSError, ValueError, KeyError):
                return self.send_json(503, {"error": "Plant inventory is temporarily unavailable."})
        if os.environ.get('TXTUR_MATRIX_RELEASE') and route.startswith('/collections'):
            try:
                release = load_release(site / 'configurator')
                body = updated_catalog(site, route, release)
                if body is not None:
                    self.send_response(200)
                    self.send_header('Content-Type', 'text/html; charset=utf-8')
                    self.send_header('Content-Length', str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
            except (OSError, ValueError, KeyError, TypeError):
                return self.send_json(503, {'error': 'Approved Matrix pricing is unavailable. Contact the sales team.'})
        if browser_setup and self.path == '/shopify-setup':
            body = Path(__file__).with_name('shopify-setup.html').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def save_shopify_credentials(self, body):
        global shopify_credentials
        fields = json.loads(body)
        if not isinstance(fields, dict):
            return self.send_json(400, {'error': 'Enter both app credentials.'})
        client_id = fields.get('clientId')
        secret = fields.get('clientSecret')
        if not all(isinstance(value, str) and re.fullmatch(r'[A-Za-z0-9_-]{16,256}', value)
                   for value in (client_id, secret)):
            return self.send_json(400, {'error': 'Enter both app credentials from Shopify.'})
        shopify_credentials = {
            'TXTUR_SHOPIFY_STORE': 'txtur-living.myshopify.com',
            'TXTUR_SHOPIFY_CLIENT_ID': client_id,
            'TXTUR_SHOPIFY_CLIENT_SECRET': secret,
            'TXTUR_SHOPIFY_ADMIN_TOKEN': '',
        }
        return self.send_json(200, {'saved': True})

    def do_POST(self):
        setup_request = browser_setup and self.path == '/api/shopify/setup'
        if not setup_request and self.path != '/api/checkout':
            return self.send_json(404, {'error': 'Page not found.'})
        if self.headers.get('Origin') not in allowed_origins:
            return self.send_json(403, {'error': 'Open checkout from the TXTUR preview.'})
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= 64000 or self.headers.get_content_type() != 'application/json':
                return self.send_json(400, {'error': 'Invalid checkout request.'})
            body = self.rfile.read(length)
            if setup_request:
                return self.save_shopify_credentials(body)
            cart = json.loads(body)
            if lan_demo:
                if self.path != '/api/checkout' or not isinstance(cart, dict):
                    return self.send_json(403, {'error': 'Available only in the Mac preview.'})
                if 'deliveryQuote' not in cart and cart.get('posLookup') not in demo_quote_actions:
                    return self.send_json(403, {'error': 'Shopify is unavailable in the Wi-Fi demo.'})
            if self.path.endswith('/check'):
                return self.check_matrixify(body)
            if 'deliveryQuote' in cart:
                result = subprocess.run(
                    ['node', str(matrixify)], input=json.dumps({'cart': cart}).encode(),
                    capture_output=True, timeout=25,
                )
                return self.send_json(422 if result.returncode else 200, json.loads(result.stdout))
            credentials = shopify_credentials or (
                os.environ if os.environ.get('TXTUR_SHOPIFY_ADMIN_TOKEN') or
                (os.environ.get('TXTUR_SHOPIFY_CLIENT_ID') and os.environ.get('TXTUR_SHOPIFY_CLIENT_SECRET'))
                else None
            )
            manual_quote = cart.get('fulfillment') == 'delivery' and cart.get('deliveryFee') is None
            quote_request = str(cart.get('posLookup', '')).startswith('quote')
            if matrixify_token and not quote_request and (not credentials or manual_quote):
                return self.checkout_matrixify(body)
            if 'fulfillment' in cart and not credentials:
                return self.send_json(422, {'error': 'Connect Matrixify in the local preview before checking out.'})
            result = subprocess.run(
                ['node', str(checkout), str(site / 'configurator')],
                input=body, capture_output=True, timeout=65, check=False,
                env={**os.environ, **credentials} if credentials else None,
            )
            return self.send_json(422 if result.returncode else 200, json.loads(result.stdout))
        except (ValueError, OSError, subprocess.TimeoutExpired):
            return self.send_json(502, {'error': 'Checkout could not be confirmed. Check Shopify before retrying.'})

    def check_matrixify(self, body):
        global matrixify_token
        token = json.loads(body).get('token')
        result = subprocess.run(['node', str(matrixify)], input=body, capture_output=True, timeout=45)
        payload = json.loads(result.stdout)
        if not result.returncode and payload.get('connected'):
            matrixify_token = token
            return self.send_json(200, {'connected': True})
        return self.send_json(422, {'error': payload.get('error', 'Matrixify connection failed.')})

    def checkout_matrixify(self, body):
        cart = json.loads(body)
        key = json.dumps(cart, sort_keys=True, separators=(',', ':'))
        with matrixify_lock:
            if key in matrixify_attempts:
                status, payload = matrixify_attempts[key]
                return self.send_json(status, payload)
            matrixify_attempts[key] = (409, {'error': 'This cart is already being sent to Matrixify.'})
        try:
            result = subprocess.run(
                ['node', str(matrixify), str(site / 'configurator')],
                input=json.dumps({'token': matrixify_token, 'cart': cart}).encode(),
                capture_output=True, timeout=120,
            )
            response = (422 if result.returncode else 200, json.loads(result.stdout))
        except (ValueError, OSError, subprocess.TimeoutExpired):
            response = (502, {'error': 'Checkout could not be confirmed. Check Matrixify for a draft before retrying.'})
        with matrixify_lock:
            matrixify_attempts[key] = response
        return self.send_json(*response)


ThreadingHTTPServer((host, port), partial(PreviewHandler, directory=str(site))).serve_forever()
