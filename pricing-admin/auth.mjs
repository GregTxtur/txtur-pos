import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { servePosQuotes } = require("../backend/pos-quotes.cjs");
const configPath = resolve(
  process.env.PRICING_STAFF_CONFIG ||
    fileURLToPath(new URL("../../Spec/site/configurator/", import.meta.url)),
);
const sessions = new Map();
let failed = [];
const registryExists = () =>
  existsSync(resolve(configPath, "../../pos-quotes/staff.json"));

export async function verifyPin(pin) {
  const now = Date.now();
  failed = failed.filter((time) => now - time < 60000);
  if (failed.length >= 5)
    throw Error("Too many attempts. Try again in one minute.");
  if (!registryExists())
    throw Error("Connect the existing Spec staff registry before editing.");
  try {
    const result = await servePosQuotes(configPath, {
      posLookup: "quoteStaffSignIn",
      pin,
    });
    if (!result.staff?.admin) throw Error("Administrator required.");
    return result;
  } catch {
    failed.push(now);
    throw Error("Enter a valid Spec administrator PIN.");
  }
}

export async function signIn(res, pin) {
  const result = await verifyPin(pin);
  const token = randomBytes(32).toString("hex");
  sessions.set(token, {
    session: result.session,
    expires: Date.now() + 1800000,
  });
  res.setHeader(
    "Set-Cookie",
    `matrix_session=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=1800${process.env.PRICING_ADMIN_ORIGIN ? "; Secure" : ""}`,
  );
  return result.staff;
}

const cookie = (req) =>
  (req.headers.cookie || "").match(
    /(?:^|;\s*)matrix_session=([a-f0-9]{64})(?:;|$)/,
  )?.[1];
export async function administrator(req) {
  const token = cookie(req);
  const record = sessions.get(token);
  if (!record || record.expires <= Date.now() || !registryExists()) {
    sessions.delete(token);
    return null;
  }
  const { staff } = await servePosQuotes(configPath, {
    posLookup: "quoteStaffStatus",
    session: record.session,
  });
  if (!staff?.admin) {
    sessions.delete(token);
    return null;
  }
  return staff;
}

export function signOut(req, res) {
  sessions.delete(cookie(req));
  res.setHeader(
    "Set-Cookie",
    "matrix_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0",
  );
}
