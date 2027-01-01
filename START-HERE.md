# TXTUR Sales Register deployment

This December 10 release includes staff roles and showroom access, configured showroom tags, Review Sale, manual delivery, and Shopify payment-link email. The email flow was tested on the local register before packaging. Use its own staff-only HTTPS hostname on Lightsail, then add a TXTUR Tools tile linking to that hostname. The entry point is /configurator/staff-study.html. A dedicated hostname keeps the register's root-relative assets and checkout endpoint separate from the storefront and CRM.

## First install on Ubuntu

1. Install Python 3 and ensure Node 24 or newer is on the service PATH. Create a system user and group named txtur-pos.
2. Extract the release under /opt/txtur-pos/releases and point /opt/txtur-pos/current to the extracted TXTUR-Sales-Register directory. Keep release files owned by the deployment admin and readable by the service.
3. Create /var/lib/txtur-pos/pos-quotes owned by txtur-pos, mode 0700. In each extracted release, create a pos-quotes symlink beside site pointing to that directory. Keep backups of this directory. This is where staff accounts, saved quotes, and payment records persist between updates. To carry over the existing staff PINs, securely transfer only the Mac register's pos-quotes/staff.json to the new server before the first staff sign-in. The file includes PIN hashes and a signing key. Keep it on a protected channel and store it owned by txtur-pos with mode 0600. The ZIP intentionally excludes it and excludes saved sales. If you start with an empty staff directory, create the first administrator under the staff gateway.
4. Copy deploy/shopify.env.example to /etc/txtur-pos/shopify.env, mode 0600 and owned by root. Set the HTTPS origin to the dedicated hostname and configure the installed Shopify app's store and credentials there. The release contains no Shopify credentials, staff accounts, or saved sales.
5. Install deploy/txtur-pos.service in /etc/systemd/system. Run systemctl daemon-reload and systemctl enable --now txtur-pos. The process listens on loopback only.
6. Configure TLS and staff access on the new nginx host. Use the supplied location example and an existing staff gateway or provision the POS-only htpasswd file. Protect the entire host, including its API and first-admin setup. Check nginx -t before reloading nginx.
7. Sign in through the gateway and set up the first register administrator, then add the Richmond and Roanoke staff. Verify the register from another device, the showroom selector and Review Sale totals, and the Shopify connection. Use a test store for payment testing. Collect payment creates a payment-pending Shopify order before opening checkout or emailing an invoice. Verify the test recipient and itemized delivery, tax and total. Website QR codes target the public TXTUR site. Exact-configuration restore requires the matching configurator build on that destination. POS QR codes target the hosted staff register. Add the tile after those checks.

The runtime pricing matrix is site/configurator/matrix.json. The editable pricing workbook is included under pricing outside the web root.

## Future releases

Use a private GitHub repository for the POS code and release configuration. Keep the Shopify environment file, password file and quote data outside Git. Deploy an approved commit to a new release directory, link it to the same data directory, switch current and restart the service. Verify the same staff URL after deployment. To roll back, point current to the previous release and restart. The TXTUR Tools tile stays on the same URL.

Provisioning the hostname, staff gateway, credentials, service and tile requires Lightsail access. This ZIP is the release payload for that work.

## Introduction and lead allocation

Deploy this register together with the updated Thread Sales ID service and its staff eligibility profiles. Introduction uses the signed-in PIN identity; both Save and Send create one durable lead, with an inbox copy or a 30-minute queued customer email. Configure the current `TXTUR_PROJECT_SERVICE_URL` and `TXTUR_PROJECT_SERVICE_TOKEN_FILE` and the Thread introduction delivery worker as described in Thread's handoff. No mail is sent from the register browser. The dedicated HTTPS register backend must retain the authorized origin and staff sign-in controls.

## Branded quote email

Review Sale now exposes Save Sale, Save PDF, Send Quote, and Collect Payment. Send Quote opens the existing branded document for review and sends the saved, current quote revision through Thread’s staff mail queue. Select or create the linked Sales ID when prompted. The recipient is the saved customer; the optional copy is limited to authorized staff. The email contains an itemized HTML quote and signed links on the configured public HTTPS register origin (`TXTUR_POS_ORIGIN`). Proceed to Payment opens the existing signed quote payment flow and forwards to Shopify only when delivery and tax are confirmed. The complete quote link also allows reviewing configurations and drawings. Collect Payment retains its original direct Shopify invoice behavior.

Deploy Spec with the matching Thread Sales registry and restarted staff mail worker. The worker uses the already authorized sender mailboxes and Microsoft configuration documented by Thread. A queued message is not yet a delivered message. A repeated send of the same saved quote revision returns the existing delivery status; uncertain deliveries require review before retrying. Test with the team's own email and a fictional project, confirm the received HTML and live review link, and exercise Shopify only in a suitable test payment environment.

### Paid order configuration

Shopify order creation now attaches the saved quote revision to each paid line and preserves the signed quote configuration reference in the private payment record. Thread's post-payment confirmation worker reads these records to verify the paid totals and configuration. The emailed complete configuration link opens a view-only version of the saved quote, including available drawings, without a second payment button. Deploy the compatible Thread revision and follow its hosted paid-order confirmation test instructions.
