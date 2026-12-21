"""Point spec.txturtools.com at the live register in the nginx file written by deploy/stage1/install.sh web."""
import re
import sys
from pathlib import Path

path = Path(sys.argv[1])
text = path.read_text()
blocks = re.split(r'(?m)^(?=server \{)', text)
matches = [i for i, block in enumerate(blocks) if 'server_name spec.txturtools.com;' in block]
if len(matches) != 1:
    raise SystemExit('Expected one spec.txturtools.com block.')
block = blocks[matches[0]]
if 'proxy_pass' in block:
    head = block.split('    include /etc/nginx/snippets/oauth2-endpoints.conf;')[0]
    blocks[matches[0]] = head + '    return 302 https://pos.txturtools.com$request_uri;\n}\n'
    path.write_text(''.join(blocks))
