#!/usr/bin/env bash
# Stage 1: Matrix, Spec and Area beside the live register, for staff testing.
# Never touches /opt/txtur-pos, /var/lib/txtur-pos or the txtur-pos service, except to copy the
# register's data out of it. No Shopify keys are installed, so no order or invoice can be created.
#
#   sudo bash install.sh backup    # archive the live register's data and config
#   sudo bash install.sh install   # code, data copy, services
#   sudo bash install.sh web       # nginx + certificate (needs the three DNS records first)
#   sudo bash install.sh check     # service and pricing-version checks
#   sudo bash install.sh remove    # take staging down; data stays in /var/lib/txtur-stage
set -euo pipefail

APP=/opt/txtur-stage
DATA=/var/lib/txtur-stage
LIVE_DATA=/var/lib/txtur-pos/pos-quotes
RUN_AS=txtur-stage
HOSTS="matrix area spec"
SERVICES="registry matrix spec area"
SPEC_REPO=https://github.com/GregTxtur/txtur-pos.git
AREA_REPO=https://github.com/GregTxtur/Txtur_Apps.git
THREAD_REPO=https://github.com/GregTxtur/-txtur-crm.git
SPEC_BRANCH=claude/project-thread-xlxacw
AREA_BRANCH=claude/project-thread-xlxacw
THREAD_BRANCH=crm-beta
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }

get() { # folder repo branch   (ubuntu holds the server's GitHub token)
  if [ -d "$APP/$1/.git" ]; then
    sudo -u ubuntu git -C "$APP/$1" fetch -q --depth 1 origin "$3"
    sudo -u ubuntu git -C "$APP/$1" checkout -q --detach FETCH_HEAD
  else
    sudo -u ubuntu git clone -q --depth 1 --single-branch --branch "$3" "$2" "$APP/$1"
  fi
  echo "$1 at $(sudo -u ubuntu git -C "$APP/$1" log -1 --format='%h %s')"
}

unit() { # name command [environment lines]
  cat > /etc/systemd/system/txtur-stage-$1.service <<UNIT
[Unit]
Description=TXTUR staging - $1
After=network.target txtur-stage-registry.service

[Service]
User=$RUN_AS
Group=$RUN_AS
WorkingDirectory=$DATA
Environment=PYTHONDONTWRITEBYTECODE=1
${3:-}
ExecStart=$2
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$DATA
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
}

case "${1:-}" in
  backup)
    out=/var/backups/txtur-pos; mkdir -p -m 700 $out
    file=$out/pos-$(date +%F-%H%M%S).tar.gz
    ( umask 077; tar -czf "$file" /var/lib/txtur-pos /etc/txtur-pos /etc/systemd/system/txtur-pos.service /etc/nginx/sites-available/txtur-pos 2>/dev/null )
    tar -tzf "$file" >/dev/null
    echo "backup: $file ($(tar -tzf "$file" | wc -l) entries); live release $(readlink -f /opt/txtur-pos/current)"
    ;;
  install)
    id -u $RUN_AS >/dev/null 2>&1 || useradd --system --home-dir $DATA --shell /usr/sbin/nologin $RUN_AS
    mkdir -p $APP; chown ubuntu:ubuntu $APP
    get spec $SPEC_REPO $SPEC_BRANCH
    get area $AREA_REPO $AREA_BRANCH
    get thread $THREAD_REPO $THREAD_BRANCH
    install -d -m 700 -o $RUN_AS -g $RUN_AS $DATA $DATA/registry $DATA/matrix $DATA/matrix/shared $DATA/area
    if [ ! -d $DATA/pos-quotes ]; then
      cp -r $LIVE_DATA $DATA/pos-quotes
      chown -R $RUN_AS:$RUN_AS $DATA/pos-quotes; chmod -R go= $DATA/pos-quotes
      echo "copied the register's data for testing"
    fi
    ln -sfn $DATA/pos-quotes $APP/spec/pos-quotes
    shared="Environment=TXTUR_MATRIX_RELEASE=$DATA/matrix/shared/approved-release.json
Environment=TXTUR_PROJECT_SERVICE_URL=http://127.0.0.1:8014
Environment=TXTUR_PROJECT_SERVICE_TOKEN_FILE=$DATA/registry/project-service-token"
    unit registry "/usr/bin/python3 $APP/thread/thread-beta/sales_bridge.py" "Environment=TXTUR_SALES_PRIVATE_DIR=$DATA/registry
Environment=TXTUR_SALES_CONFIG=$DATA/registry/sales-bridge.private.js
Environment=TXTUR_SALES_BRIDGE_PORT=8014"
    unit matrix "/usr/bin/node $APP/spec/pricing-admin/server.mjs" "Environment=PRICING_PORT=8015
Environment=PRICING_STATE=$DATA/matrix/ledger.json
Environment=PRICING_RELEASE_PATH=$DATA/matrix/shared/approved-release.json
Environment=PRICING_STAFF_CONFIG=$APP/spec/site/configurator
Environment=PRICING_ADMIN_ORIGIN=https://matrix.txturtools.com"
    unit spec "/usr/bin/python3 $APP/spec/backend/server.py $APP/spec/site 8016" "$shared
Environment=TXTUR_POS_ORIGIN=https://spec.txturtools.com"
    unit area "/usr/bin/python3 $APP/area/work/txtur-space-planner/serve.py 8017" "$shared
Environment=TXTUR_AREA_ORIGIN=https://area.txturtools.com
Environment=TXTUR_AREA_SPEC_URL=https://spec.txturtools.com/configurator/staff-study.html
Environment=TXTUR_AREA_PROJECT_STORE=$DATA/area
Environment=TXTUR_CATALOG_SITE=$APP/spec/site
Environment=TXTUR_SPEC_CHECKOUT=$APP/spec/backend/checkout.cjs"
    systemctl daemon-reload
    for s in $SERVICES; do systemctl enable -q txtur-stage-$s; systemctl restart txtur-stage-$s; sleep 2; done
    bash "$0" check
    ;;
  web)
    for h in $HOSTS; do
      getent hosts $h.txturtools.com | grep -q 52.71.238.169 || { echo "DNS for $h.txturtools.com does not point here yet."; exit 1; }
    done
    if [ ! -d /etc/letsencrypt/live/txtur-stage ]; then
      certbot certonly --nginx --cert-name txtur-stage --non-interactive --agree-tos \
        -d matrix.txturtools.com -d area.txturtools.com -d spec.txturtools.com
    fi
    conf=/etc/nginx/sites-available/txtur-stage
    {
      echo "# Matrix, Spec and Area for staff testing. Behind the Microsoft sign-in. See txtur-pos deploy/stage1."
      echo "server { listen 80; listen [::]:80; server_name matrix.txturtools.com area.txturtools.com spec.txturtools.com; return 301 https://\$host\$request_uri; }"
      for row in matrix:8015:2m area:8017:8m spec:8016:64k; do
        IFS=: read -r h port body <<< "$row"
        [ $h = spec ] && home='    location = / { return 302 /configurator/staff-study.html; }' || home=''
        cat <<NGINX
server {
    server_name $h.txturtools.com;
    listen 443 ssl; listen [::]:443 ssl;
    ssl_certificate /etc/letsencrypt/live/txtur-stage/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/txtur-stage/privkey.pem;
    include /etc/letsencrypt/options-ssl-nginx.conf;
    ssl_dhparam /etc/letsencrypt/ssl-dhparams.pem;
    include /etc/nginx/snippets/oauth2-endpoints.conf;
$home
    location / {
        include /etc/nginx/snippets/oauth2-require.conf;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_pass http://127.0.0.1:$port;
        proxy_read_timeout 75s;
        client_max_body_size $body;
    }
}
NGINX
      done
    } > $conf
    ln -sfn $conf /etc/nginx/sites-enabled/txtur-stage
    if nginx -t; then systemctl reload nginx; echo "web addresses are on"
    else rm -f /etc/nginx/sites-enabled/txtur-stage; echo "nginx refused the config; nothing changed"; exit 1; fi
    ;;
  check)
    for s in $SERVICES; do echo "$s: $(systemctl is-active txtur-stage-$s)"; done
    for p in 8016 8017; do echo "pricing on $p: $(curl -s -m 20 http://127.0.0.1:$p/api/pricing-version)"; done
    echo "matrix page: $(curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:8015/)"
    echo "area catalog items: $(curl -s -m 30 http://127.0.0.1:8017/catalog.json | python3 -c 'import json,sys; print(len(json.load(sys.stdin)))')"
    echo "live register: $(systemctl is-active txtur-pos) $(curl -s -m 10 -o /dev/null -w '%{http_code}' http://127.0.0.1:8008/configurator/staff-study.html)"
    ;;
  remove)
    rm -f /etc/nginx/sites-enabled/txtur-stage; nginx -t && systemctl reload nginx
    for s in $SERVICES; do systemctl disable -q --now txtur-stage-$s || true; rm -f /etc/systemd/system/txtur-stage-$s.service; done
    systemctl daemon-reload
    echo "Staging is off. Data is kept in $DATA and code in $APP."
    ;;
  *) sed -n 2,11p "$0"; exit 1 ;;
esac
