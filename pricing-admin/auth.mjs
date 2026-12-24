import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { servePosQuotes } = require("../backend/pos-quotes.cjs");
const configPath = resolve(
  process.env.PRICING_STAFF_CONFIG ||
    fileURLToPath(new URL("../../Spec/site/configurator/", import.meta.url)),
);
const sessions = new Map();
const challenges = new Map();
export const microsoftRequired = process.env.TXTUR_CENTRAL_STAFF_ENABLED === "1" || process.env.MATRIX_MICROSOFT_AUTH === "1";
// On the server, Matrix sits behind the company's Microsoft sign-in, which passes along the confirmed address.
export const gateSignIn = process.env.MATRIX_GATE_SIGN_IN === "1";
if(gateSignIn&&!microsoftRequired)throw Error("MATRIX_GATE_SIGN_IN needs TXTUR_CENTRAL_STAFF_ENABLED=1.");
const { requestStaff } = require("../backend/staff-link.cjs");
const cookieValue = (req,name) => (req.headers.cookie || "").split(/;\s*/).find(part=>part.startsWith(name+"="))?.split("=")[1];
const cookieHeader=(name,token,maxAge)=>`${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${process.env.PRICING_ADMIN_ORIGIN ? "; Secure" : ""}`;
async function threadIdentity(action,browser){
  const url=process.env.MATRIX_THREAD_AUTH_URL;
  const path=process.env.MATRIX_THREAD_TOKEN_FILE;
  if(!url||!path)throw Error("Connect Matrix to the verified Thread Microsoft identity service.");
  const response=await fetch(new URL('/mail',url),{method:'POST',
    headers:{'Content-Type':'application/json','Origin':'null','X-TXTUR-Sales':readFileSync(path,'utf8').trim()},
    body:JSON.stringify({action,browser}),signal:AbortSignal.timeout(5000)});
  const result=await response.json();
  if(!response.ok)throw Error(result.error||'Microsoft authentication is unavailable.');
  return result;
}
export async function beginMicrosoft(res){
  const browser=randomUUID(),token=randomBytes(32).toString('hex');
  const result=await threadIdentity('connectIdentity',browser);
  for(const [id,record] of challenges)if(record.expires<=Date.now())challenges.delete(id);
  challenges.set(token,{browser,expires:Date.now()+600000});
  res.setHeader('Set-Cookie',cookieHeader('matrix_login',token,600));
  return {microsoft:true,url:result.url};
}
export async function completeMicrosoft(req,res){
  const token=cookieValue(req,'matrix_login'),record=challenges.get(token);
  if(!record||record.expires<=Date.now())throw Error('Start Microsoft sign-in again.');
  const status=await threadIdentity('status',record.browser);
  if(status.error)throw Error(status.error);
  if(!status.address)return {pending:true,microsoft:true};
  if(!status.centralAdmin||!status.managed){challenges.delete(token);throw Error('A verified Microsoft administrator is required.');}
  const session=randomBytes(32).toString('hex');
  sessions.set(session,{browser:record.browser,expires:Date.now()+1800000,microsoft:true});
  challenges.delete(token);res.setHeader('Set-Cookie',[cookieHeader('matrix_login','',0),cookieHeader('matrix_session',session,1800)]);
  return {staff:{id:status.staff?.id||status.address,name:status.staff?.name||status.address,admin:true}};
}
let failed = [];
const registryExists = () =>
  existsSync(resolve(configPath, "../../pos-quotes/staff.json"));

export async function verifyPin(pin) {
  if(microsoftRequired)throw Error("Matrix requires verified Microsoft administrator sign-in.");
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
  if(gateSignIn){
    const email=String(req.headers["x-auth-request-email"]||"").trim().toLowerCase();
    if(!email)return null;
    try{
      const {admin}=await requestStaff("administrator",{email});
      return admin?{...admin,admin:true}:null;
    }catch{return null;}
  }
  const token = cookie(req);
  const record = sessions.get(token);
  if(microsoftRequired){
    if(!record?.microsoft||record.expires<=Date.now()){sessions.delete(token);return null;}
    try{
      const status=await threadIdentity('status',record.browser);
      if(!status.address||!status.managed||!status.centralAdmin){sessions.delete(token);return null;}
      return {id:status.staff?.id||status.address,name:status.staff?.name||status.address,admin:true};
    }catch{return null;}
  }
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
