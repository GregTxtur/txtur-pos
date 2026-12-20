import http from "node:http";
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
import { baseline, clone, validate, difference, equal } from "./model.mjs";

const host = "127.0.0.1"; // Review service is deliberately local until hosting/auth integration is approved.
const port = Number(process.env.PRICING_PORT || 60489);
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
let state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : { edit: 1, draft: clone(baseline), releases: [initial] };
validate(state.draft);
function persist(next) {
  mkdirSync(dirname(statePath), { recursive: true, mode: 0o700 });
  const temp = statePath + ".tmp";
  writeFileSync(temp, JSON.stringify(next), { mode: 0o600 });
  renameSync(temp, statePath);
  state = next;
}
if (!existsSync(statePath)) persist(state);
const approved = () => state.releases.at(-1);
const info = () => ({
  edit: state.edit,
  draft: state.draft,
  approved: approved().data,
  history: state.releases.map(({ data, ...meta }) => meta).reverse(),
});
const publicFiles = {
  "/": "index.html",
  "/style.css": "style.css",
  "/app.js": "app.js",
};
const mime = {
  "index.html": "text/html; charset=utf-8",
  "style.css": "text/css; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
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
  [`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host);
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
        return respond(res, 200, info());
      if (req.method === "GET" && url.pathname === "/api/release") {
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
        !["/api/save", "/api/review", "/api/publish", "/api/restore"].includes(
          url.pathname,
        )
      )
        return respond(res, 404, { error: "Page unavailable." });
      if (
        req.headers.origin !== `http://${req.headers.host}` ||
        !req.headers["content-type"]?.startsWith("application/json")
      )
        return respond(res, 403, { error: "Open the dashboard directly." });
      const input = await body(req);
      if (input.edit !== state.edit)
        return respond(res, 409, {
          error: "A newer draft exists. Reload before continuing.",
        });
      if (url.pathname === "/api/review")
        return respond(
          res,
          200,
          difference(approved().data, validate(input.draft)),
        );
      if (url.pathname === "/api/save") {
        persist({
          ...state,
          edit: state.edit + 1,
          draft: validate(input.draft),
        });
        return respond(res, 200, info());
      }
      if (url.pathname === "/api/restore") {
        const release = state.releases.find(
          (row) => row.version === input.version,
        );
        if (!release) throw Error("Version unavailable.");
        persist({ ...state, edit: state.edit + 1, draft: clone(release.data) });
        return respond(res, 200, info());
      }
      if (url.pathname === "/api/publish") {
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
          digest: digest(state.draft),
          data: clone(state.draft),
        };
        persist({
          ...state,
          edit: state.edit + 1,
          releases: [...state.releases, release],
        });
        return respond(res, 200, info());
      }
    } catch (error) {
      respond(res, 400, { error: error.message });
    }
  })
  .listen(port, host, () =>
    console.log(`Pricing review · http://${host}:${port}/`),
  );
