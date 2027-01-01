#!/bin/bash
# Runs Spec (as the live register), Matrix, Area and the Sales ID service on TxturTools2.
#   sudo bash live.sh go         # back up, stop staging, switch the live register, turn on Matrix and Area
#   sudo bash live.sh preview    # what the staff list move and the price update would do (changes nothing)
#   sudo bash live.sh check      # health, pricing version and Shopify connection (read-only)
#   sudo bash live.sh rollback   # previous register release; new quotes and Sales IDs are kept
# Nothing here deletes files: earlier releases, configs and data stay on the server.
set -euo pipefail
HERE=$(cd "$(dirname "$0")" && pwd)
APP=/opt/txtur-pos
DATA=/var/lib/txtur-pos
RUN_AS=txtur-pos
BRANCH=claude/project-thread-xlxacw
REPO=https://github.com/GregTxtur/txtur-pos.git
DROPIN=/etc/systemd/system/txtur-pos.service.d
CONF=/etc/nginx/sites-available/txtur-stage
STAFF_ENV=/etc/txtur-pos/staff.env
PAGE=http://127.0.0.1:8008/configurator/staff-study.html
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }

shared="Environment=TXTUR_MATRIX_RELEASE=$DATA/matrix/shared/approved-release.json
Environment=TXTUR_PROJECT_SERVICE_URL=http://127.0.0.1:8014
Environment=TXTUR_PROJECT_SERVICE_TOKEN_FILE=$DATA/registry/project-service-token"

unit() { # name description command folder environment
  cat > "/etc/systemd/system/$1.service" <<UNIT
[Unit]
Description=$2
After=network.target

[Service]
User=$RUN_AS
Group=$RUN_AS
WorkingDirectory=$DATA
Environment=PYTHONDONTWRITEBYTECODE=1
EnvironmentFile=-$STAFF_ENV
EnvironmentFile=-/etc/txtur-pos/features.env
$5
ExecStart=$3
Restart=on-failure
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$4 $DATA/pos-quotes
UMask=0077

[Install]
WantedBy=multi-user.target
UNIT
}

register_start() { # python flags, extra environment
  mkdir -p "$DROPIN"
  cat > "$DROPIN/launch.conf" <<DROP
[Service]
EnvironmentFile=-$STAFF_ENV
${2:-}
ExecStart=
ExecStart=/usr/bin/python3 $1 $APP/current/backend/server.py $APP/current/site 8008
DROP
}

fetch() { # sets $new to the current release of the branch
  sha=$(sudo -u ubuntu env GIT_TERMINAL_PROMPT=0 git ls-remote "$REPO" "refs/heads/$BRANCH" | cut -c1-7)
  [ -n "$sha" ] || { echo "GitHub did not answer."; exit 1; }
  new=$APP/releases/r-$sha
  [ -d "$new" ] || sudo -u ubuntu env GIT_TERMINAL_PROMPT=0 git clone -q --depth 1 --single-branch --branch "$BRANCH" "$REPO" "$new"
}

# One staff list for Thread, Spec, Matrix and Area. Greg chose the administrators (2026-12-24).
staff_env() {
  cat <<ENV
TXTUR_CENTRAL_STAFF_ENABLED=1
TXTUR_STAFF_PIN_ENABLED=1
TXTUR_SALES_ADMIN_EMAILS=greg@txtur.com,nick@txtur.com
ENV
  # Introduction emails stay held until "thread.sh mail" has proved the company mail certificate works.
  [ -e /etc/txtur-pos/intro-mail-on ] || echo TXTUR_INTRO_MAIL_HOLD=1
}

staff_move() { # preview|apply
  sudo -u "$RUN_AS" env $(staff_env) PYTHONDONTWRITEBYTECODE=1 python3 "$new/deploy/live/staff-move.py" "$1" "$new/deploy/stage1/vendor/thread-beta" "$DATA"
}

status() { curl -s -m 20 -o /dev/null -w '%{http_code}' "$1" || true; }
wait_for() { for _ in $(seq 20); do [ "$(status "$1")" = 200 ] && return 0; sleep 1; done; return 1; }

rollback() {
  [ -f "$APP/previous-release" ] || { echo "No previous release is recorded."; exit 1; }
  register_start -I
  ln -sfn "$(cat "$APP/previous-release")" "$APP/register"
  mv -T "$APP/register" "$APP/current"
  systemctl daemon-reload
  systemctl restart txtur-pos
  wait_for "$PAGE" && echo "register is back on $(readlink -f "$APP/current")"
}

case "${1:-}" in
  preview)
    fetch
    echo "staff list after the move:"
    staff_move preview
    echo "prices after the update:"
    sudo -u "$RUN_AS" node "$new/deploy/live/price-preview.mjs" "$APP/current" "$new" "$DATA/matrix/ledger.json"
    ;;
  go)
    fetch
    ln -sfn "$DATA/pos-quotes" "$new/pos-quotes"
    bash "$HERE/../stage1/install.sh" backup
    staff_move preview  # stops here, before anything changes, if someone still needs a home showroom

    echo "existing quotes in the new version:"
    sudo -u "$RUN_AS" node "$new/deploy/live/quotes-check.cjs" "$new"

    for s in area spec matrix registry; do systemctl disable -q --now "txtur-stage-$s" || true; done
    install -d -m 700 -o "$RUN_AS" -g "$RUN_AS" "$DATA/registry" "$DATA/matrix" "$DATA/matrix/shared" "$DATA/area"
    # Services run from this release folder, so a register rollback does not stop Matrix, Area or the Sales IDs.
    vendor=$new/deploy/stage1/vendor
    unit txtur-registry "TXTUR Sales ID service" "/usr/bin/python3 $vendor/thread-beta/sales_bridge.py" "$DATA/registry" "Environment=TXTUR_SALES_PRIVATE_DIR=$DATA/registry
Environment=TXTUR_SALES_CONFIG=$DATA/registry/sales-bridge.private.js
Environment=TXTUR_SALES_BRIDGE_PORT=8014
Environment=PYTHONPATH=$vendor/thread-app"
    unit txtur-matrix "TXTUR Matrix price administration" "/usr/bin/node $new/pricing-admin/server.mjs" "$DATA/matrix" "Environment=PRICING_PORT=8015
Environment=PRICING_STATE=$DATA/matrix/ledger.json
Environment=PRICING_RELEASE_PATH=$DATA/matrix/shared/approved-release.json
Environment=PRICING_STAFF_CONFIG=$new/site/configurator
Environment=PRICING_ADMIN_ORIGIN=https://matrix.txturtools.com
Environment=MATRIX_GATE_SIGN_IN=1
Environment=TXTUR_PROJECT_SERVICE_URL=http://127.0.0.1:8014
Environment=TXTUR_PROJECT_SERVICE_TOKEN_FILE=$DATA/registry/project-service-token"
    unit txtur-area "TXTUR Area space planner" "/usr/bin/python3 $vendor/area/serve.py 8017" "$DATA/area" "$shared
Environment=TXTUR_AREA_ORIGIN=https://area.txturtools.com
Environment=TXTUR_AREA_SPEC_URL=https://pos.txturtools.com/configurator/staff-study.html
Environment=TXTUR_AREA_PROJECT_STORE=$DATA/area
Environment=TXTUR_CATALOG_SITE=$new/site
Environment=TXTUR_SPEC_CHECKOUT=$new/backend/checkout.cjs"

    old=$(readlink -f "$APP/current")
    [ "$old" = "$new" ] || echo "$old" > "$APP/previous-release"
    systemctl daemon-reload
    systemctl enable -q txtur-registry txtur-matrix txtur-area
    staff_env > "$STAFF_ENV"
    systemctl restart txtur-registry
    staff_move apply
    systemctl restart txtur-matrix
    for _ in $(seq 20); do
      [ -s "$DATA/matrix/shared/approved-release.json" ] && [ -s "$DATA/registry/project-service-token" ] && break
      sleep 1
    done
    # Live Sales IDs start at 100001, so records from Nick's Mac can be merged later without number clashes.
    sudo -u "$RUN_AS" python3 "$new/deploy/live/first-sales-id.py" "$DATA/registry/registry.sqlite"

    register_start "" "$shared
Environment=PYTHONDONTWRITEBYTECODE=1"
    ln -sfn "$new" "$APP/register"
    mv -T "$APP/register" "$APP/current"
    systemctl daemon-reload
    systemctl restart txtur-pos txtur-area
    if ! wait_for "$PAGE" || ! curl -s -m 20 http://127.0.0.1:8008/api/pricing-version | grep -q Matrix; then
      echo "The new register did not start correctly. Going back."
      rollback
      exit 1
    fi

    # Matrix and Area keep their addresses. spec.txturtools.com now opens the live register.
    cp "$CONF" "$APP/nginx-before-launch.conf"
    python3 "$HERE/spec-address.py" "$CONF"
    if nginx -t 2>/dev/null; then
      systemctl reload nginx
    else
      cp "$APP/nginx-before-launch.conf" "$CONF"
      echo "nginx refused the new address settings; the earlier ones are back."
    fi
    bash "$0" check
    ;;
  check)
    echo "release: $(readlink -f "$APP/current")"
    for s in txtur-registry txtur-matrix txtur-pos txtur-area; do echo "$s: $(systemctl is-active "$s" || true)"; done
    for p in 8008 8017; do echo "pricing on $p: $(curl -s -m 20 "http://127.0.0.1:$p/api/pricing-version")"; done
    echo "register page: $(status "$PAGE")   matrix page: $(status http://127.0.0.1:8015/)   area page: $(status http://127.0.0.1:8017/)"
    echo "shopify: $(echo '{"posLookup":"quoteShopifyStatus"}' | systemd-run --quiet --pipe --wait -p User="$RUN_AS" -p EnvironmentFile=/etc/txtur-pos/shopify.env /usr/bin/node "$APP/current/backend/checkout.cjs" "$APP/current/site/configurator")"
    ;;
  rollback) rollback ;;
  *) sed -n 2,7p "$0"; exit 1 ;;
esac
