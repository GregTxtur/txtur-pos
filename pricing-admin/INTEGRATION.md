# Matrix integration and server handoff

## Shared source

Matrix publishes a single JSON snapshot containing the exact operational matrix, sectional components, console ladders, price engine file hashes and release version. The existing engines are unchanged. The snapshot is replaced atomically after an administrator approves a revision. All three consumers use the same file; they verify the data checksum and the pricing-engine hashes against their installed software. If a configured release is missing or incompatible, the pricing endpoint fails closed. A deferred distribution can be retried in Matrix. Restoring an earlier revision and approving it creates a fresh release containing the earlier data.

## Set up on Greg's server

1. Deploy tested revisions of the Spec, Website beta and Area repositories. Keep their existing runtime storage and all credentials. The Matrix code initially resides in the company's existing Spec repository under `pricing-admin/`.
2. Set up a persistent directory `/var/lib/txtur-matrix`, owned by the Matrix service account, with a private admin ledger and a shared approved-release directory. Use an appropriate common read-only group for the three app services; set group ownership, traversal permissions and restrictive file permissions. Only Matrix can write the release. Keep the staff registry and ledger out of public web roots and version control.
3. Run Node 18 or later with `PRICING_PORT=60489`, `PRICING_STATE=/var/lib/txtur-matrix/ledger.json`, `PRICING_RELEASE_PATH=/var/lib/txtur-matrix/shared/approved-release.json`, and `PRICING_STAFF_CONFIG` pointing to the existing Spec `site/configurator` directory. Run `node pricing-admin/server.mjs` from the Spec release. Supply Python 3 for workbook inspection. Matrix exports the currently approved version at startup. If transferring an existing review ledger, verify it contains the agreed baseline first.
4. Protect the Matrix HTTPS hostname with the existing company staff gateway and forward it to loopback port 60489, retaining the hostname and request Origin. Set `PRICING_ADMIN_ORIGIN` to that HTTPS origin. The application uses the existing Spec administrator registry, with 30-minute authenticated editing sessions, explicit draft confirmation, final impact review and PIN reconfirmation. The gateway protects all workbook and pricing endpoints. Do not share the four-digit staff PIN publicly.
5. Set `TXTUR_MATRIX_RELEASE=/var/lib/txtur-matrix/shared/approved-release.json` for Website's checkout service, Spec's backend and Area's server. Area also needs `TXTUR_CATALOG_SITE` and `TXTUR_SPEC_CHECKOUT` pointing to the deployed Spec site and checkout module. If the Website beta uses a static nginx frontend, route `/configurator/matrix.json`, `/configurator/sectional-components.json`, `/configurator/console-prices.json`, `/api/pricing-version` and the public `/collections/` and individual `/collections/<slug>/` HTML paths through the integrated Website service. Preserve the preview site's authentication, redirects and caching behavior. The shared data requests use no-store. Staff and public frontends continue to use their existing same-origin paths.
6. Confirm `GET /api/pricing-version` on each application reports Matrix and the same approved version. Run the supplied local `verify-integration.mjs` checkout comparison and manually check the actual hosted product page, quote register, sectional, console, planner and checkout before enabling production traffic. A quote carrying an outdated amount is rejected by the existing checkout price validation. Existing saved quotes retain their snapshots. Test a fictional rate change and rollback only in a separate test release path.

The integration is inactive on a deployed service until `TXTUR_MATRIX_RELEASE` is configured. The bundled prices remain its initial fallback in that unconfigured state. All enabled services require a valid shared snapshot, so a missing or corrupted release cannot silently introduce price changes.

## Local baseline verification

- All pricing engine files and the three original datasets match exactly between the Website and Spec checkouts.
- 3,240 representative formula scenarios matched the baseline, with zero price changes.
- Each app's actual checkout input function matched 2,339 accepted payloads and 283 previously held configurations (2,622 probes each). No Shopify API requests were made.
- Area's 226 catalog records matched prices, dimensions and remaining catalog fields exactly.
- A fictional isolated release changed a product price, the shared Burch rate and the console ladder. The two checkout previews and Area reported the same release and displayed the changes. Restoring the baseline returned all three to their starting values. Matrix's admin test confirmed draft saves do not distribute and approval does.
- The initial catalog HTML and configured product prices remained identical. A subsequent label cleanup corrected stale source search metadata without changing the configured prices.

## Known pricing exceptions to reconcile separately

- 58 of 60 Sofa System modules use the existing estimated leather area (13.75 square feet per fabric yard, derived from an eight-yard, 110-square-foot reference). All 24 Block modules have recorded areas. Replace these approximations with confirmed factory dimensions when available.
- The 51 legacy search-metadata prices were corrected to the matrix starting prices. Search results use the current catalog values, including results sourced from the older compiled search index. The three custom coffee table initial prices are legitimate default configuration prices; the advertised starting prices represent less expensive configurations. Retain that distinction.
- The earlier factory SKU audit found 235 of 590 materialized records lacking a SKU, many for custom table or deep configurations, and four ambiguous factory matches. These require production mapping review.
- The quoted price scenario comparison retains all pre-existing pricing holds. It is representative and does not exhaust every possible customization. Custom paid-cost markup and Block-specific options remain code-defined.

No live Shopify transactions, Airtable changes or hosted deployment actions were needed for this baseline test. Hosted enablement is a separate server configuration step.


## Sofa System correction release

Back up the private Matrix ledger and approved release before the coordinated deployment. Install the updated Spec (including Matrix), Website and Area code together. The pricing engine checksums must agree before a shared release is accepted. Restart Matrix first with its existing PRICING_STATE; it migrates the ledger, retaining the earlier approved versions, and writes the corrected shared release. If a correction conflicts with an existing manual edit, startup stops before changing the ledger. Resolve that field against the preserved draft and approval history before retrying. Then restart the three consumer services and refresh their configurator assets. Confirm that /api/pricing-version and Area's catalog read the current release. No Shopify or Airtable write is required for this release.

The material estimates preserve current modeled pricing. The duplicate factory reference for the two Roll chair configurations remains a review hold. Unconfirmed but priceable Sofa System builds carry their complete configuration and a factory-review attribute when there is no verified SKU.

### Fixed Deep-seat premium release

The current Deep pricing policy is an engine update. Matrix records this as an additional approved version when opening an existing ledger; the saved catalog quantities, fixed premiums and earlier versions are retained. Coordinate the Spec and Website engine deployments with this Matrix restart. Area uses the same approved pricing source and does not need a separate calculation.

The final-price rounding policy adds each fixed premium to the configured amount before the existing rounding cap and preferred endings are applied. Matrix records this engine update as a further approval version, retaining prior data and history.

## Independent upholstery rates and Matrix inspection release

Deploy the updated Spec (including Matrix), Website and Area branches together. The new shared release adds the Crypton rate and reference fabric quantities, and includes the catalog presentation helper in its engine checksum manifest. Back up the Matrix ledger and release before restarting Matrix; it adds a new approved version while retaining past approvals and draft data. Keep the four shared release paths configured as described above. Restart Spec, Website and Area against the same newly exported release. Verify that the pricing-version endpoints report the same approved version and that catalog prices, configured prices and checkout prices agree.

The initial conversion preserves the imported prices, including established exceptions. A fictional $5/yd Crypton adjustment in an isolated ledger was verified in product and Shop displays, both checkout engines and Area's catalog. Draft changes remain private, stale priced checkout payloads are rejected, and restoration returned all consumer prices and Area records to baseline. The read-only pricing simulator, comparison table, dependencies and operational CSV do not modify the approved release.
