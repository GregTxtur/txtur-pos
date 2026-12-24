import http from "node:http";
import { execFileSync } from "node:child_process";
import { administrator, signIn, signOut, verifyPin, microsoftRequired, gateSignIn, beginMicrosoft, completeMicrosoft } from "./auth.mjs";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  existsSync,
} from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { baseline, clone, validate, difference, equal, inspectProduct, rateDependencies } from "./model.mjs";
import { exportSharedRelease } from "./shared-release.mjs";
import { migrateSofaSystemLedger, migrateFlatDeepPricingLedger, migrateRoundedDeepPricingLedger, migrateUpholsteryLedger, restorePricingDraft } from "./sofa-system-migration.mjs";

const host = "127.0.0.1"; // Review service is deliberately local until hosting/auth integration is approved.
const port = Number(process.env.PRICING_PORT || 60489);
const hostedOrigin = process.env.PRICING_ADMIN_ORIGIN;
if (hostedOrigin && !/^https:\/\/[a-zA-Z0-9.-]+$/.test(hostedOrigin))
  throw Error("Set the Matrix staff HTTPS origin.");
const statePath = resolve(
  process.env.PRICING_STATE ||
    fileURLToPath(new URL("./.runtime/ledger.json", import.meta.url)),
);
const digest = (value) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
const date = () => new Date().toISOString();
const initial = {
  version: 1,
  created: date(),
  note: "Imported existing published pricing",
  digest: digest(baseline),
  data: baseline,
};
const freshInstallation = !existsSync(statePath);
let state = freshInstallation
  ? { edit: 1, draft: clone(baseline), releases: [initial] }
  : JSON.parse(readFileSync(statePath, "utf8"));
import { migrateDeepSeatLedger, migrateStandardFrameLedger, migrateCatalogReconciliationLedger } from "./deep-seat-catalog-migration.mjs";
import { migrateTabletopLedger } from "./tabletop-catalog-migration.mjs";

const options = {fresh: freshInstallation, validate};
const fixedDepth = migrateFlatDeepPricingLedger(migrateSofaSystemLedger(state), options);
const rounded = migrateRoundedDeepPricingLedger(fixedDepth, options);
const migrated = [migrateUpholsteryLedger, migrateTabletopLedger, migrateDeepSeatLedger,
  migrateStandardFrameLedger, migrateCatalogReconciliationLedger].reduce((ledger, migrate) => migrate(ledger, options), rounded);
validate(migrated.draft);
function persist(next) {
  mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  const temp = statePath + ".tmp";
  writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  renameSync(temp, statePath);
  state = next;
}
if (!existsSync(statePath) || migrated !== state) persist(migrated);
const approved = () => state.releases.at(-1);
const releasePath = resolve(
  process.env.PRICING_RELEASE_PATH ||
    dirname(statePath) + "/approved-release.json",
);
exportSharedRelease(approved(), releasePath);
const distributionStatus = () => {
  try {
    const release = JSON.parse(readFileSync(releasePath, "utf8"));
    return {
      version: release.version,
      current:
        release.version === approved().version &&
        digest(JSON.parse(release.payload)) === approved().digest &&
        createHash("sha256").update(release.payload).digest("hex") ===
          release.sha256,
    };
  } catch {
    return { version: null, current: false };
  }
};
const info = (admin = null) => microsoftRequired&&!admin?{locked:true,microsoft:true,gate:gateSignIn}:({
  gate:gateSignIn,
  microsoft:microsoftRequired,
  distribution: distributionStatus(),
  admin: admin ? { id: admin.id, name: admin.name } : null,
  edit: state.edit,
  draft: state.draft,
  approved: approved().data,
  history: state.releases.map(({ data, ...meta }) => meta).reverse(),
});
const publicFiles = {
  "/": "index.html",
  "/style.css": "style.css",
  "/app.js": "app.js",
  "/matrix-wordmark.svg": "matrix-wordmark.svg",
  "/matrix-wordmark-light.svg": "matrix-wordmark-light.svg",
};
const mime = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
  "matrix-wordmark.svg": "image/svg+xml",
  "matrix-wordmark-light.svg": "image/svg+xml",
};
function respond(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(value));
}
async function body(req) {
  let size = 0;
  const parts = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw Error("Request too large.");
    parts.push(chunk);
  }
  return JSON.parse(Buffer.concat(parts).toString());
}
const validHost = (req) =>
  [
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    ...(hostedOrigin ? [new URL(hostedOrigin).host] : []),
  ].includes(req.headers.host);
http
  .createServer(async (req, res) => {
    try {
      if (!validHost(req))
        return respond(res, 403, {
          error: "Open the local pricing dashboard.",
        });
      const url = new URL(req.url, `http://${host}:${port}`);
      if (req.method === "GET" && publicFiles[url.pathname]) {
        const file = publicFiles[url.pathname];
        res.writeHead(200, {
          "Content-Type": mime[file],
          "Cache-Control": "no-store",
          "Content-Security-Policy":
            "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
          "X-Content-Type-Options": "nosniff",
        });
        return res.end(
          readFileSync(new URL("./public/" + file, import.meta.url)),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/state")
        return respond(res, 200, info(await administrator(req)));
      if (req.method === "GET" && url.pathname === "/api/workbook") {
        if(microsoftRequired&&!await administrator(req))return respond(res,403,{error:"Microsoft administrator required."});
        const args = ["sheet", "row", "column"].map((key, index) =>
          String(
            Math.max(
              index === 0 ? 0 : 1,
              Math.min(
                1000000,
                Number.parseInt(
                  url.searchParams.get(key) || (index === 0 ? "0" : "1"),
                  10,
                ) || 0,
              ),
            ),
          ),
        );
        const result = execFileSync(
          "python3",
          [fileURLToPath(new URL("./workbook.py", import.meta.url)), ...args],
          { encoding: "utf8", maxBuffer: 4_000_000 },
        );
        return respond(res, 200, JSON.parse(result));
      }
      if (req.method === "GET" && url.pathname === "/api/workbook-download") {
        if(microsoftRequired&&!await administrator(req))return respond(res,403,{error:"Microsoft administrator required."});
        res.writeHead(200, {
          "Content-Type":
            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "Content-Disposition":
            'attachment; filename="TXTUR Full Catalog Pricing.xlsx"',
          "Cache-Control": "no-store",
        });
        return res.end(
          readFileSync(
            new URL(
              "../pricing/TXTUR Full Catalog Pricing - Roll Catalog.xlsx",
              import.meta.url,
            ),
          ),
        );
      }
      if (req.method === "GET" && url.pathname === "/api/release") {
        if(microsoftRequired&&!await administrator(req))return respond(res,403,{error:"Microsoft administrator required."});
        const release = approved();
        return respond(res, 200, {
          ...release,
          engineDigest: createHash("sha256")
            .update(
              readFileSync(
                new URL("../site/configurator/pricing.js", import.meta.url),
              ),
            )
            .digest("hex"),
        });
      }
      if (
        req.method !== "POST" ||
        ![
          "/api/save",
          "/api/review",
          "/api/inspect-product",
          "/api/rate-dependencies",
          "/api/publish",
          "/api/restore",
          "/api/sign-in",
          "/api/sign-in-status",
          "/api/sign-out",
          "/api/distribute",
        ].includes(url.pathname)
      )
        return respond(res, 404, { error: "Page unavailable." });
      if (
        ![`http://${req.headers.host}`, hostedOrigin]
          .filter(Boolean)
          .includes(req.headers.origin) ||
        !req.headers["content-type"]?.startsWith("application/json")
      )
        return respond(res, 403, { error: "Open the dashboard directly." });
      const input = await body(req);
      if (gateSignIn && url.pathname.startsWith("/api/sign-"))
        return respond(res,404,{error:"Matrix uses your TXTUR Tools sign-in."});
      if (url.pathname === "/api/sign-in")
        return respond(res,200,microsoftRequired?await beginMicrosoft(res):info(await signIn(res,input.pin)));
      if(url.pathname==="/api/sign-in-status"){
        if(!microsoftRequired)return respond(res,404,{error:"Microsoft sign-in is not enabled."});
        const result=await completeMicrosoft(req,res);
        return respond(res,200,result.pending?result:info(result.staff));
      }
      if (url.pathname === "/api/sign-out") {
        signOut(req, res);
        return respond(res, 200, info());
      }
      const admin = await administrator(req);
      if (!["/api/review", "/api/inspect-product", "/api/rate-dependencies"].includes(url.pathname) && !admin)
        return respond(res, 403, {
          error: microsoftRequired?"Microsoft administrator required.":"Sign in as a Spec administrator to make changes.",
        });
      if (input.edit !== state.edit)
        return respond(res, 409, {
          error: "A newer draft exists. Reload before continuing.",
        });
      if (url.pathname === "/api/inspect-product")
        return respond(res, 200, inspectProduct(validate(input.draft), input.id, input.index, input.options));
      if (url.pathname === "/api/rate-dependencies")
        return respond(res, 200, rateDependencies(validate(input.draft), input.key));
      if (url.pathname === "/api/review")
        return respond(
          res,
          200,
          difference(approved().data, validate(input.draft)),
        );
      if (url.pathname === "/api/distribute") {
        if (input.confirmed !== true)
          throw Error("Confirm distribution of the approved version.");
        exportSharedRelease(approved(), releasePath);
        return respond(res, 200, info(admin));
      }
      if (url.pathname === "/api/save") {
        if (input.confirmed !== true)
          throw Error("Confirm the draft change first.");
        persist({
          ...state,
          lastEditor: admin.name,
          edit: state.edit + 1,
          draft: validate(input.draft),
        });
        return respond(res, 200, info(admin));
      }
      if (url.pathname === "/api/restore") {
        if (input.confirmed !== true)
          throw Error("Confirm the restoration first.");
        const release = state.releases.find(
          (row) => row.version === input.version,
        );
        if (!release) throw Error("Version unavailable.");
        persist({
          ...state,
          edit: state.edit + 1,
          draft: restorePricingDraft(state, release),
          lastEditor: admin.name,
        });
        return respond(res, 200, info(admin));
      }
      if (url.pathname === "/api/publish") {
        if (input.confirmation !== "PUBLISH")
          throw Error("Type PUBLISH to confirm the pricing release.");
        if(microsoftRequired){
          const renewed=await administrator(req);
          if(!renewed||renewed.id!==admin.id)throw Error("Confirm using your verified Microsoft account.");
        }else{
          const renewed=await verifyPin(input.pin);
          if(renewed.staff.id!==admin.id)throw Error("Confirm using your own administrator PIN.");
        }
        if (input.edit !== state.edit)
          return respond(res, 409, {
            error: "A newer draft exists. Reload before continuing.",
          });
        if (!equal(input.draft, state.draft))
          throw Error("Save the draft before approving.");
        if (equal(state.draft, approved().data))
          throw Error("There are no changes to approve.");
        const impact = difference(approved().data, state.draft);
        if (impact.unavailable)
          throw Error(
            "Resolve configurations that lost a price before approving.",
          );
        const note = String(input.note || "").trim();
        if (!note || note.length > 500)
          throw Error("Enter a short revision note.");
        const release = {
          version: approved().version + 1,
          created: date(),
          note,
          approvedBy: admin.name,
          digest: digest(state.draft),
          data: clone(state.draft),
        };
        persist({
          ...state,
          edit: state.edit + 1,
          releases: [...state.releases, release],
        });
        try {
          exportSharedRelease(approved(), releasePath);
        } catch (error) {
          console.error("Matrix distribution pending:", error.message);
        }
        return respond(res, 200, info(admin));
      }
    } catch (error) {
      respond(res, 400, { error: error.message });
    }
  })
  .listen(port, host, () =>
    console.log(`Pricing review · http://${host}:${port}/`),
  );
