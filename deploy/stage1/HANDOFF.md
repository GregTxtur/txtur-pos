# Staging handoff for Nick and Nick's coding agent

**Update, December 21, 2026, 5:30 PM ET:** Greg approved going live. Spec is now the live register at https://pos.txturtools.com, and spec.txturtools.com opens it. Matrix and Area are live at their own addresses. All three use the register's real data, and Spec uses its real Shopify connection, so orders and invoices made there are real. The new prices are in effect. `deploy/live/live.sh` runs the live setup and its rollback. Live Sales IDs start at 100001.

Where the staging notes below differ, the update above is right. www.txtur.com is unchanged.

## What is running

| App | Test address | Code staged |
| --- | --- | --- |
| Spec | https://spec.txturtools.com | txtur-pos `pos-configurator-updates` at c593661, plus the fix below |
| Matrix | https://matrix.txturtools.com | same commit, `pricing-admin/` |
| Area | https://area.txturtools.com | Txtur_Apps `cad-space-planner-beta` at b939e6d, plus the fix below |
| Sales ID service | none; private to the server | -txtur-crm `crm-beta` at 982ef0d, `thread-beta/sales_bridge.py` |

- All three addresses are behind the Microsoft sign-in (Entra group Txtur-Tools-Users). Spec and Area then ask for the register PIN. Editing in Matrix needs a register administrator's PIN.
- Spec and Area use a copy of the live register's data taken December 21. Test quotes will not appear in the live register.
- No Shopify keys are configured, so checkout and invoices do not work in staging, on purpose.
- The Sales ID registry, Area plans and Matrix ledger started empty. No records from Nick's Mac were imported.

## Two fixes to merge before further work

Both are on branch `claude/project-thread-xlxacw` in the named repository. Without them the next version breaks once hosted.

1. **Spec, txtur-pos commit 95749d1.** `site/configurator/cart.js` had stopped honoring `data-staff-hosted`, so a hosted register lost staff sign-in, quote search and saved quotes. The fix restores that check, and the attribute on `staff-study.html`, `staff-sectionals.html` and `staff-console.html`.
2. **Area, Txtur_Apps commit b7568c6.** `work/txtur-space-planner/serve.py` accepted sign-ins and saves only from `127.0.0.1`, and served its own source files. The fix adds `TXTUR_AREA_ORIGIN` (an https origin), and returns 404 for `.py`, `.md`, dotfiles and folder listings.

## Rules for the next changes

- Keep addresses, ports, origins and data paths in environment variables. Do not hard-code localhost or Mac paths. `deploy/stage1/install.sh` shows every variable that staging sets.
- `backend/server.py` now imports sibling modules, so it cannot be started with `python3 -I`. The live register's service still uses `-I`; that changes at the switch.
- The server has Python 3.10 and Node 24.
- `deploy/stage1/vendor/` holds copies of Area and the Sales ID service. Do not edit them there; change the source repositories.
- Keep customer data, PINs, tokens and keys out of every repository.
- Push to the usual branches. Do not push these changes to `main`; the switch to production needs Greg's approval.

## What was tested

- 33 automated tests passed: registry 8, Drafting 7, CRM delivery 10, Spec Compare 4, Area layouts 4.
- `deploy/stage1/journey.py` passed 12 of 12 checks on the server with a made-up customer: PIN sign-in, Sales ID, lead to project, quote, comparison, Area plan, and checkout refusing to run without keys.
- Spec and Area both report Matrix version 1. Spec and the website beta use identical price files.

**Not tested:** existing register quotes opening in the new Spec, Shopify checkout and invoices, publishing a price change from Matrix on the server, `verify-integration.mjs` and `verify-sofa-system.mjs`.

## Price differences to confirm

Out of 1,633 sampled configurations, compared with txtur-pos `main`, 67 change price. All 67 are lower. Another 11 that had no price now have one. Starting prices do not change.

| Deep-seat piece | `main` | New |
| --- | --- | --- |
| Large sectional, leather | $11,859 | $11,385 |
| Long sectional, leather | $10,619 | $10,145 |
| Sectional, leather | $9,375 | $8,905 |
| Sway Lounge Chair and a Half, leather | $3,849 | $3,399 |
| Sway Lounge Chair, leather | $2,935 | $2,715 |
| Sectionals, fabric | $5,885 to $7,185 | $5,859 to $7,159 |

The cause is that deep seating now adds a flat premium instead of scaling with the material.

## Thread is hosted

Live at https://thread.txturtools.com since 2026-12-21. Source: -txtur-crm branch `claude/project-thread-xlxacw` (built on `crm-beta` 982ef0d). Start the next Thread version from that branch.

- `thread-beta/hosted_server.py` serves the page and every service on one address. It takes the person from the Microsoft sign-in, so there is no shared browser token.
- In browser code, check `window.threadHosted` before calling `127.0.0.1` or adding sample records. Local use on the Mac still works as before.
- `after-hours/hosted-state.js` saves every `txtur-` browser storage key per person on the server. Keep that prefix for new keys.
- `thread-beta/hosted_import.py` loads Shopify and the synced Airtable orders nightly.
- `thread-beta/hosted_live.py` (service `txtur-thread-live`) brings in Shopify changes within seconds; open pages ask `/shopify-live` for them.
- Not hosted: postcard campaigns, the homeowner calendar, Apple headline summaries. Outlook tracking of projects is off.
- Tests: `python3 -m unittest tests.test_hosted_server` in `thread-beta/`.
- Install and update: `deploy/live/thread.sh` in this repository.

## Website beta

It stays a private preview at beta.txturtools.com with checkout off. Before any public launch, the staff register pages must come out of it, and Greg must decide whether the site sells online.

## Questions for Nick

Greg confirmed that the Mac registry holds only test records and copies of Shopify and Airtable data. Nothing needs to be moved.

1. Are the lower deep-seat prices intended?
2. For Thread, who should be campaign administrators?

## December 23 update: one staff list

- `TXTUR_CENTRAL_STAFF_ENABLED=1` everywhere. Settings shared by every service are in `/etc/txtur-pos/staff.env`, written by `deploy/live/live.sh go`.
- Staff are managed in Thread, Admin. `deploy/live/staff-move.py` moves the register's list once, keeping IDs and four-digit PINs, after backing up the registry.
- On the server, Thread and Matrix use the company Microsoft sign-in in front of them (`X-Auth-Request-Email`) as the verified identity: `hosted_server.py` and `MATRIX_GATE_SIGN_IN=1`. Neither opens a second Microsoft sign-in. Keep both when merging later branches.
- Introduction emails: Greg turned them on (2026-12-24). `thread.sh mail` proves the company mail certificate, starts `txtur-thread-mail` (`hosted_mail.py`) and removes `TXTUR_INTRO_MAIL_HOLD`; `thread.sh mail-off` holds them again. While held, Spec offers Save only and nothing is queued. Nick's `lead_mail_worker.py` is used only for its queue function.
- Not running on the server: postcard campaigns, Outlook tracking (`TXTUR_DRAFTING_MAIL_SYNC`), the homeowner calendar.
- `deploy/live/live.sh preview` shows the staff move and every price change without changing anything.

## December 24 update: calendar, Campaigns, purchasing test

- Calendar reads the live Airtable delivery view (read only) from the Thread service. The delivery read happens before the registry is locked; keep that when merging.
- Campaigns runs as `txtur-thread-campaigns` (port 8022, data in `/var/lib/txtur-pos/campaigns`) and is reached only through Thread. No Lob key is installed. Homeowner requests are not hosted.
- Purchasing in Thread is settings and an empty queue. The two test endpoints live in `app/purchasing_app.py` and are not running or public until Greg approves them.
