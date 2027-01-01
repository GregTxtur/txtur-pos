#!/bin/bash
# Runs Thread at https://thread.txturtools.com on TxturTools2, beside the register.
#   sudo bash thread.sh go       # install or update Thread, its proofreader and the nightly import
#   sudo bash thread.sh web      # nginx and certificate (needs the thread DNS record first)
#   sudo bash thread.sh import   # refresh customers, drafts and orders now
#   sudo bash thread.sh mail     # turn on introduction emails (Greg, 2026-12-24); "mail-off" holds them again
#   sudo bash thread.sh features                       # what is on; read-only
#   sudo bash thread.sh feature <name> on|off          # senior-form, senior-notices, senior-campaign,
#                                                      # airtable-orders, vendor-emails (each needs Greg's yes)
#   sudo bash thread.sh purchasing                     # install the purchasing service; everything in it starts off
#   sudo bash thread.sh orders-key                     # type the Airtable key that may add orders (hidden)
#   sudo bash thread.sh vendor-links on|off            # open only the vendor confirmation form to the public
#   sudo bash thread.sh check    # read-only
# Nothing here deletes files. To go back, point /opt/txtur-thread/current at an earlier release and restart txtur-thread.
set -euo pipefail
APP=/opt/txtur-thread
DATA=/var/lib/txtur-pos
IMPORTS=/var/lib/txtur-thread-imports
RUN_AS=txtur-pos
BRANCH=claude/project-thread-xlxacw
REPO=https://github.com/GregTxtur/txtur-pos.git
CONF=/etc/nginx/sites-available/txtur-thread
CODE=$APP/current/deploy/stage1/vendor/thread-beta
FEATURES=/etc/txtur-pos/features.env
PUBLIC=/etc/nginx/snippets/txtur-thread-public-vendor.conf
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }

unit() { # name description command environment writable-folders
  cat > "/etc/systemd/system/$1.service" <<UNIT
[Unit]
Description=$2
After=network.target txtur-registry.service

[Service]
User=$RUN_AS
Group=$RUN_AS
WorkingDirectory=$DATA
Environment=PYTHONDONTWRITEBYTECODE=1
EnvironmentFile=-/etc/txtur-pos/staff.env
EnvironmentFile=-$FEATURES
$4
ExecStart=$3
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
$5
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
}

# Names used above, and the server setting behind each. Everything is off until someone turns it on.
setting() {
  case "$1" in
    senior-form) echo TXTUR_SENIOR_LIVING_ENABLED ;;
    senior-notices) echo TXTUR_SENIOR_LIVING_MAIL_ENABLED ;;
    senior-campaign) echo TXTUR_SENIOR_LIVING_OUTREACH_ENABLED ;;
    airtable-orders) echo TXTUR_ALLOW_LIVE_AIRTABLE_ORDERS ;;
    vendor-emails) echo TXTUR_ALLOW_LIVE_VENDOR_EMAILS ;;
    *) return 1 ;;
  esac
}

save_feature() { # setting value
  touch "$FEATURES"; chmod 600 "$FEATURES"
  sed -i "/^$1=/d" "$FEATURES"
  echo "$1=$2" >> "$FEATURES"
}

restart_features() {
  systemctl daemon-reload
  systemctl restart txtur-registry txtur-thread
  systemctl try-restart txtur-thread-mail txtur-purchasing 2>/dev/null || true
}

status() { curl -s -m 20 -o /dev/null -w '%{http_code}' "$1" || true; }

case "${1:-}" in
  go)
    sha=$(sudo -u ubuntu env GIT_TERMINAL_PROMPT=0 git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -c1-7)
    [ -n "$sha" ] || { echo "GitHub did not answer."; exit 1; }
    install -d -o ubuntu -g ubuntu "$APP" "$APP/releases"
    new=$APP/releases/r-$sha
    if [ ! -d "$new" ]; then
      sudo -u ubuntu env GIT_TERMINAL_PROMPT=0 git clone -q --depth 1 --single-branch --filter=blob:none --sparse --branch "$BRANCH" "$REPO" "$new"
      sudo -u ubuntu env GIT_TERMINAL_PROMPT=0 git -C "$new" sparse-checkout set deploy
      ( cd "$new/deploy/stage1/vendor/thread-beta" && sudo -u ubuntu -H npm ci --silent --omit=dev )
    fi
    install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$DATA/thread"
    # The import runs as the CRM's user, which can read the synced Airtable orders. Thread can only read the result.
    install -d -m 2750 -o crm -g "$RUN_AS" "$IMPORTS"
    [ -e "$DATA/thread/imports" ] || ln -s "$IMPORTS" "$DATA/thread/imports"

    # Campaigns: postcard planning and proofs. Mailing is off: no Lob key is installed and the live pilot stays disabled.
    install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$DATA/campaigns" "$DATA/campaigns/lob-test-artwork"
    for art in "$new"/deploy/stage1/vendor/thread-app/lob-test-artwork/*.png; do
      [ -f "$DATA/campaigns/lob-test-artwork/$(basename "$art")" ] || install -m 600 -o "$RUN_AS" -g "$RUN_AS" "$art" "$DATA/campaigns/lob-test-artwork/"
    done
    [ -x "$APP/app-venv/bin/python" ] || python3 -m venv "$APP/app-venv"
    "$APP/app-venv/bin/pip" -q install -r "$new/deploy/stage1/vendor/thread-app/requirements.txt"
    install -d -m 700 /etc/txtur-thread
    if [ ! -f /etc/txtur-thread/campaigns.env ]; then
      ( umask 077; { echo "SECRET_KEY=$(openssl rand -hex 32)"; echo "POSTCARD_THREAD_TOKEN=$(cat "$DATA/registry/token")"; } > /etc/txtur-thread/campaigns.env )
    fi
    unit txtur-thread-campaigns "TXTUR Thread campaigns (mailing off)" "$APP/app-venv/bin/uvicorn app.postcard_app:app --host 127.0.0.1 --port 8022 --no-access-log" "EnvironmentFile=/etc/txtur-thread/campaigns.env
WorkingDirectory=$DATA/campaigns
ExecStartPre=$APP/app-venv/bin/python -m app.postcard_schema
Environment=PYTHONPATH=$APP/current/deploy/stage1/vendor/thread-app
Environment=DATABASE_URL=sqlite:///$DATA/campaigns/campaigns.sqlite3
Environment=BASE_URL=https://thread.txturtools.com
Environment=POSTCARDS_PREVIEW_ENABLED=true
Environment=POSTCARD_DRY_RUN_ENABLED=true
Environment=POSTCARD_LIVE_PILOT_ENABLED=false
Environment=POSTCARD_THREAD_URL=http://127.0.0.1:8018
Environment=POSTCARD_THREAD_ORIGIN=https://thread.txturtools.com" "ReadWritePaths=$DATA/campaigns"

    # Calendar deliveries stay "not configured" until Greg approves an Airtable key: see calendar-key.
    [ -f /etc/txtur-thread/airtable-token ] || install -m 600 /dev/null /etc/txtur-thread/airtable-token

    unit txtur-thread "TXTUR Thread staff workspace" "/usr/bin/python3 $CODE/hosted_server.py" "Environment=TXTUR_THREAD_PORT=8018
Environment=TXTUR_THREAD_ORIGIN=https://thread.txturtools.com
Environment=TXTUR_MICROSOFT_REDIRECT_URI=https://thread.txturtools.com/auth/callback
Environment=TXTUR_THREAD_STAFF=$DATA/pos-quotes/staff.json
Environment=TXTUR_THREAD_DATA=$DATA/thread
Environment=TXTUR_THREAD_SPEC_URL=https://pos.txturtools.com/configurator/staff-study.html
Environment=TXTUR_THREAD_AREA_URL=https://area.txturtools.com/
Environment=TXTUR_SALES_PRIVATE_DIR=$DATA/registry
Environment=TXTUR_SALES_CONFIG=$DATA/thread/unused-local-config.js
Environment=TXTUR_SALES_SHOPIFY_SNAPSHOT=$IMPORTS/shopify-snapshot.private.js
Environment=TXTUR_CAMPAIGNS_PORT=8022
Environment=PYTHONPATH=$APP/current/deploy/stage1/vendor/thread-app
LoadCredential=airtable-token:/etc/txtur-thread/airtable-token
Environment=TXTUR_CALENDAR_AIRTABLE_TOKEN_FILE=/run/credentials/txtur-thread.service/airtable-token
Environment=TXTUR_POLISH_PORT=8019" "ReadWritePaths=$DATA/thread $DATA/registry"
    unit txtur-thread-polish "TXTUR Thread proofreader" "/usr/bin/node $CODE/draft_polish_server.mjs" \
      "Environment=TXTUR_POLISH_PORT=8019
Environment=TXTUR_POLISH_TOKEN_FILE=$DATA/registry/token" ""

    cat > /etc/systemd/system/txtur-thread-import.service <<UNIT
[Unit]
Description=Refresh Thread's customers, drafts and orders (reads Shopify and the synced Airtable orders)

[Service]
Type=oneshot
User=crm
Group=$RUN_AS
WorkingDirectory=/opt/txtur-crm
Environment=PYTHONPATH=/opt/txtur-crm
Environment=PYTHONDONTWRITEBYTECODE=1
# Greg chose the register's Shopify connection for this read-only import (2026-12-21).
EnvironmentFile=/etc/txtur-pos/shopify.env
ExecStart=/opt/txtur-crm/.venv/bin/python $CODE/hosted_import.py $IMPORTS
UMask=0027
UNIT
    cat > /etc/systemd/system/txtur-thread-live.service <<UNIT
[Unit]
Description=Bring new Shopify sales into Thread within seconds (read-only)
After=network-online.target postgresql.service

[Service]
User=crm
Group=$RUN_AS
WorkingDirectory=/opt/txtur-crm
Environment=PYTHONPATH=/opt/txtur-crm
Environment=PYTHONDONTWRITEBYTECODE=1
EnvironmentFile=/etc/txtur-pos/shopify.env
ExecStart=/opt/txtur-crm/.venv/bin/python $CODE/hosted_live.py $IMPORTS
Restart=always
RestartSec=15
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$IMPORTS
UMask=0027

[Install]
WantedBy=multi-user.target
UNIT
    cat > /etc/systemd/system/txtur-thread-import.timer <<UNIT
[Unit]
Description=Refresh Thread's customer history every night

[Timer]
OnCalendar=*-*-* 05:30 America/New_York
Persistent=true

[Install]
WantedBy=timers.target
UNIT
    # Lets Spec read the emails staff turn into quotes in Thread.
    cat > /etc/systemd/system/txtur-pos.service.d/email-quote.conf <<DROP
[Service]
Environment=TXTUR_EMAIL_QUOTE_URL=http://127.0.0.1:8014
Environment=TXTUR_EMAIL_QUOTE_TOKEN_FILE=$DATA/registry/token
DROP
    # The email sender was installed on its own (see "mail"), so give it the feature settings here.
    install -d /etc/systemd/system/txtur-thread-mail.service.d
    printf '[Service]\nEnvironmentFile=-%s\n' "$FEATURES" > /etc/systemd/system/txtur-thread-mail.service.d/features.conf
    ln -sfn "$new" "$APP/next"
    mv -T "$APP/next" "$APP/current"
    systemctl daemon-reload
    systemctl enable -q txtur-thread-campaigns txtur-thread txtur-thread-polish txtur-thread-live txtur-thread-import.timer
    systemctl start txtur-thread-import.timer
    systemctl restart txtur-thread-campaigns txtur-thread txtur-thread-polish txtur-thread-live txtur-pos
    systemctl try-restart txtur-thread-mail txtur-purchasing 2>/dev/null || true  # only once installed
    sleep 4
    bash "$0" check
    ;;
  web)
    [ -d /etc/letsencrypt/live/txtur-thread ] || certbot certonly --nginx --cert-name txtur-thread --non-interactive -d thread.txturtools.com
    cat > "$CONF" <<NGINX
server { listen 80; listen [::]:80; server_name thread.txturtools.com; return 301 https://\$host\$request_uri; }
server {
    listen 443 ssl;
    listen [::]:443 ssl;
    server_name thread.txturtools.com;
    ssl_certificate /etc/letsencrypt/live/txtur-thread/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/txtur-thread/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
    include /etc/nginx/snippets/oauth2-endpoints.conf;
    include /etc/nginx/snippets/txtur-thread-public-*.conf;
    location / {
        include /etc/nginx/snippets/oauth2-require.conf;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 120s;
        client_max_body_size 10m;
        proxy_pass http://127.0.0.1:8018;
    }
}
NGINX
    ln -sfn "$CONF" /etc/nginx/sites-enabled/txtur-thread
    if nginx -t; then systemctl reload nginx; echo "thread.txturtools.com is on"
    else mv /etc/nginx/sites-enabled/txtur-thread "$APP/nginx-refused.conf"; echo "nginx refused the config; nothing changed"; exit 1; fi
    ;;
  import)
    systemctl start txtur-thread-import || true
    journalctl -u txtur-thread-import -n 6 --no-pager -o cat
    ;;
  mail)
    # "Txtur CRM Mail" in Entra, whose certificate is already on this server. The key is handed to the sender by systemd.
    key=/etc/txtur-crm/crm-mail.key
    [ -f "$key" ] && [ -f "${key%.key}.crt" ] || { echo "The mail certificate is not on this server. Introduction emails stay held."; exit 1; }
    install -d -m 700 /etc/txtur-thread
    cat > /etc/txtur-thread/mail.env <<ENV
CRM_MAIL_TENANT_ID=3116ed93-5e34-4ae0-8423-677a2ddd8442
CRM_MAIL_CLIENT_ID=a3719f39-64fa-4224-bd96-e2cbb3224665
CRM_MAIL_CERT_THUMBPRINT=$(openssl x509 -in "${key%.key}.crt" -noout -fingerprint -sha1 | cut -d= -f2 | tr -d :)
ENV
    [ -x "$APP/mail-venv/bin/python" ] || python3 -m venv "$APP/mail-venv"
    "$APP/mail-venv/bin/pip" -q install 'msal>=1.28' 'httpx>=0.27'
    unit txtur-thread-mail "TXTUR introduction emails" "$APP/mail-venv/bin/python $CODE/hosted_mail.py run" "EnvironmentFile=/etc/txtur-thread/mail.env
LoadCredential=mail-key:$key
RestartSec=30
Environment=TXTUR_SALES_PRIVATE_DIR=$DATA/registry
Environment=TXTUR_SALES_CONFIG=/tmp/unused-local-config.js" "ReadWritePaths=$DATA/registry"
    systemctl daemon-reload
    # The worker signs in to Microsoft before anything else and stops if that fails. Nothing is queued yet.
    systemctl restart txtur-thread-mail
    sleep 6
    if ! journalctl -u txtur-thread-mail --since "-15s" -o cat | grep -q "accepted the mail certificate"; then
      journalctl -u txtur-thread-mail -n 4 --no-pager -o cat
      systemctl stop txtur-thread-mail
      echo "The email sender did not start. Introduction emails stay held."
      exit 1
    fi
    systemctl enable -q txtur-thread-mail
    touch /etc/txtur-pos/intro-mail-on
    sed -i '/^TXTUR_INTRO_MAIL_HOLD=/d' /etc/txtur-pos/staff.env
    systemctl restart txtur-registry txtur-thread txtur-area txtur-pos
    echo "Introduction emails are on."
    ;;
  mail-off)
    systemctl disable -q --now txtur-thread-mail
    mv /etc/txtur-pos/intro-mail-on /etc/txtur-pos/intro-mail-off
    echo TXTUR_INTRO_MAIL_HOLD=1 >> /etc/txtur-pos/staff.env
    systemctl restart txtur-registry txtur-thread txtur-area txtur-pos
    echo "Introduction emails are held. Any already queued stay unsent."
    ;;
  calendar-key)
    # Greg's choice, not part of "go". Type a read-only Airtable key at the hidden prompt,
    # or run "calendar-key reuse" to give Thread the old CRM's key. Neither is printed.
    if [ "${2:-}" = reuse ]; then
      key="$(sed -n 's/^AIRTABLE_TOKEN=//p' /opt/txtur-crm/.env | tail -1 | tr -d "\"' \r")"
    else
      read -rsp "Airtable key: " key; echo
    fi
    [ -n "$key" ] || { echo "No key given. Nothing changed."; exit 1; }
    ( umask 077; printf %s "$key" > /etc/txtur-thread/airtable-token )
    systemctl restart txtur-thread
    echo "Calendar now reads the Airtable delivery view."
    ;;
  features)
    for name in senior-form senior-notices senior-campaign airtable-orders vendor-emails; do
      grep -qs "^$(setting "$name")=1$" "$FEATURES" && echo "$name: on" || echo "$name: off"
    done
    echo "airtable-orders and vendor-emails are only permits. The switches are in Thread, Admin, Live automation."
    [ -f "$PUBLIC" ] && echo "vendor-links: on" || echo "vendor-links: off"
    ;;
  feature)
    key=$(setting "${2:-}") || { sed -n 2,16p "$0"; exit 1; }
    case "${3:-}" in on) save_feature "$key" 1 ;; off) save_feature "$key" 0 ;; *) echo "Say on or off."; exit 1 ;; esac
    restart_features
    bash "$0" features
    ;;
  purchasing)
    key=/etc/txtur-crm/crm-mail.key
    [ -f "$key" ] && [ -f /etc/txtur-thread/mail.env ] || { echo "Run thread.sh mail first. Nothing changed."; exit 1; }
    install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$DATA/purchasing"
    secrets=/etc/txtur-thread/purchasing.env
    [ -f "$secrets" ] || ( umask 077; echo "PURCHASE_CARD_SECRET=$(openssl rand -hex 32)" > "$secrets" )
    save_feature PAID_ORDER_LIVE_LEDGER_PATH "$DATA/purchasing/live-orders.sqlite"
    save_feature PURCHASE_CARD_LEDGER "$DATA/purchasing/vendor-requests.sqlite"
    unit txtur-purchasing "TXTUR purchasing (live work off until switched on in Thread)" "$APP/app-venv/bin/uvicorn app.purchasing_app:app --host 127.0.0.1 --port 8023 --no-access-log" "EnvironmentFile=/etc/txtur-pos/shopify.env
EnvironmentFile=/etc/txtur-thread/mail.env
EnvironmentFile=$secrets
LoadCredential=mail-key:$key
WorkingDirectory=$DATA/purchasing
Environment=PYTHONPATH=$APP/current/deploy/stage1/vendor/thread-app
Environment=CRM_MAIL_PRIVATE_KEY_PATH=/run/credentials/txtur-purchasing.service/mail-key
Environment=CRM_MAIL_MAILBOX=crm-agent@txtur.com
Environment=PAID_ORDER_REGISTRY_PATH=$DATA/registry/registry.sqlite
Environment=PURCHASE_BROWSER_ENDPOINT=https://thread.txturtools.com/webhooks/purchase-web
Environment=PURCHASE_REVIEW_EMAILS_ENABLED=true
Environment=PAID_ORDER_SANDBOX_ENABLED=false
Environment=PAID_ORDER_CONFIRMATION_ENABLED=false
Environment=PAID_ORDER_CONFIRMATION_LIVE_ENABLED=false
Environment=PURCHASE_DOCUMENT_REHEARSAL_ENABLED=false" "ReadWritePaths=$DATA/purchasing $DATA/registry"
    systemctl daemon-reload
    systemctl enable -q txtur-purchasing
    restart_features
    systemctl restart txtur-purchasing
    sleep 4
    echo "purchasing: $(status http://127.0.0.1:8023/health)"
    bash "$0" features
    ;;
  orders-key)
    # Greg's choice. The key may only need data.records:read, data.records:write and schema.bases:read on "Txtur Ops & Data".
    [ -f /etc/txtur-thread/purchasing.env ] || { echo "Run thread.sh purchasing first."; exit 1; }
    read -rsp "Airtable key for adding orders: " key; echo
    [ -n "$key" ] || { echo "No key given. Nothing changed."; exit 1; }
    sed -i '/^AIRTABLE_LIVE_ORDERS_TOKEN=/d' /etc/txtur-thread/purchasing.env
    printf 'AIRTABLE_LIVE_ORDERS_TOKEN=%s\n' "$key" >> /etc/txtur-thread/purchasing.env
    systemctl restart txtur-purchasing
    echo "Saved. Within a minute Thread, Admin, Live automation lists what Airtable still needs. Nothing is added to Airtable."
    ;;
  vendor-links)
    case "${2:-}" in
      on) cat > "$PUBLIC" <<'NGINX'
# Vendors have no Txtur sign-in. Only this form is open, and it shows nothing without an unguessable link.
location ~ ^/webhooks/purchase-web(/details|/submit)?$ {
    access_log off;
    client_max_body_size 64k;
    proxy_set_header Host $host;
    proxy_set_header X-Auth-Request-Email "";
    proxy_read_timeout 30s;
    proxy_pass http://127.0.0.1:8023;
}
NGINX
        ;;
      off) [ ! -f "$PUBLIC" ] || mv "$PUBLIC" "$APP/vendor-links-off.conf" ;;
      *) echo "Say on or off."; exit 1 ;;
    esac
    bash "$0" web
    bash "$0" features
    ;;
  check)
    echo "release: $(readlink -f "$APP/current")"
    for s in txtur-thread txtur-thread-campaigns txtur-thread-polish txtur-thread-live txtur-thread-mail txtur-purchasing txtur-registry txtur-pos txtur-thread-import.timer; do echo "$s: $(systemctl is-active "$s" || true)"; done
    echo "thread: $(status http://127.0.0.1:8018/health)   unsigned visitor: $(status http://127.0.0.1:8018/)   register: $(status http://127.0.0.1:8008/configurator/staff-study.html)"
    ls -l "$IMPORTS"
    ;;
  *) sed -n 2,16p "$0"; exit 1 ;;
esac
