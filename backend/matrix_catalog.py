"""Refresh displayed catalog prices from approved Matrix data, preserving existing page markup."""
import json
import re
from pathlib import Path
from catalog_presentation import catalog_prices

CARD = re.compile(r'(<a class="card product-card"[^>]*?href="(/collections/[^"/]+/)"[^>]*>)(.*?)(</a>)', re.S)
CONFIG = re.compile(r'data-config="([^\"]+)"')
DISPLAY = re.compile(r'(<span class="price">from \$)([\d,]+(?:\.\d+)?)(</span>)', re.I)
BASE = re.compile(r'(<p class="txtur-price"[^>]*>\$)([\d,]+(?:\.\d+)?)(</p>)')
METADATA = re.compile(r'(price:From \$)([\d,]+(?:\.\d+)?)')


def price_text(value):
    return f'{value:,.0f}' if value == int(value) else f'{value:,.2f}'


def display_price(product):
    return product.get('displayPrice') or product.get('price')


def product_for(site, route, matrix, presented=None):
    path = site / route.lstrip('/') / 'index.html'
    if not path.is_file() or not path.resolve().is_relative_to(site.resolve()):
        return None
    match = CONFIG.search(path.read_text())
    if not match:
        return None
    product = matrix['products'].get(match[1])
    display = presented.get(match[1]) if presented else None
    if product and display:
        return {**product, 'price': display['price'], 'displayPrice': display['starting'],
                'default': {**product['default'], 'price': display['default']}}
    return product


def updated_catalog(site, route, release):
    baseline = json.loads((site / 'configurator/matrix.json').read_text())
    present = catalog_prices(site / 'configurator', release['data']['matrix'])
    if route in ('/collections/', '/collections/index.html'):
        path = site / 'collections/index.html'
        html = path.read_text()
        def refresh(match):
            product = product_for(site, match[2], release['data']['matrix'], present)
            prior = product_for(site, match[2], baseline)
            if not product or not prior or display_price(product) == display_price(prior):
                return match[0]
            value = display_price(product)
            if not isinstance(value, (int, float)) or value <= 0:
                return match[0]
            body = DISPLAY.sub(lambda match: match[1] + price_text(value) + match[3], match[3])
            return match[1] + body + match[4]
        return CARD.sub(refresh, html).encode()
    match = re.fullmatch(r'/collections/([a-zA-Z0-9-]+)/(?:index\.html)?', route)
    if not match:
        return None
    route = f'/collections/{match[1]}/'
    product = product_for(site, route, release['data']['matrix'], present)
    prior = product_for(site, route, baseline)
    if not product or not prior:
        return None
    html = (site / route.lstrip('/') / 'index.html').read_text()
    display = display_price(product)
    def refresh_initial(match):
        original = float(match[2].replace(',', ''))
        prior_default = prior.get('default', {}).get('price')
        # A configured table's default build can cost more than its advertised minimum.
        if (product.get('tableVariants') or product.get('tableSizes')) and original == prior_default:
            value = product.get('default', {}).get('price')
        elif original == prior.get('price'):
            value = product.get('price')
        else:
            return match[0]
        if not isinstance(value, (int, float)) or value <= 0 or value == original:
            return match[0]
        return match[1] + price_text(value) + match[3]
    html = BASE.sub(refresh_initial, html)
    if display != display_price(prior) and isinstance(display, (int, float)) and display > 0:
        html = METADATA.sub(lambda match: match[1] + price_text(display), html)
    return html.encode()
