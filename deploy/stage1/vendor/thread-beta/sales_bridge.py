"""Loopback-only opportunity registry for the three local TXTUR betas."""

import os
import project_registry
import senior_living
import staff_registry
import hmac
import hashlib
import json
import re
import secrets
import sqlite3
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from time import time
from uuid import uuid4

ROOT = Path(__file__).resolve().parent
PRIVATE = Path(os.environ.get("TXTUR_SALES_PRIVATE_DIR", ROOT / ".sales-bridge"))
PRIVATE.mkdir(mode=0o700, exist_ok=True)
TOKEN_FILE = PRIVATE / "token"
if not TOKEN_FILE.exists():
    with TOKEN_FILE.open("x") as file:
        TOKEN_FILE.chmod(0o600)
        file.write(secrets.token_urlsafe(32))
TOKEN = TOKEN_FILE.read_text()
PROJECT_TOKEN_FILE = Path(os.environ.get("TXTUR_PROJECT_SERVICE_TOKEN_FILE", PRIVATE / "project-service-token"))
if not PROJECT_TOKEN_FILE.exists():
    with PROJECT_TOKEN_FILE.open("x") as file:
        PROJECT_TOKEN_FILE.chmod(0o600)
        file.write(secrets.token_urlsafe(32))
PROJECT_TOKEN = PROJECT_TOKEN_FILE.read_text()
CONFIG = Path(os.environ.get("TXTUR_SALES_CONFIG", ROOT / "after-hours/sales-bridge.private.js"))
with CONFIG.open("w") as file:
    CONFIG.chmod(0o600)
    file.write("window.txturSalesBridgeToken=" + json.dumps(TOKEN) + ";\nwindow.txturCentralStaffEnabled=" + json.dumps(staff_registry.enabled()) + ";\n")
DB = PRIVATE / "registry.sqlite"
ORIGINS = {"null", "http://127.0.0.1:60445", "http://127.0.0.1:60454", "http://127.0.0.1:60455"}
ID = re.compile(r"SALE-[a-zA-Z0-9_-]{1,90}\Z")
QUOTE_KEY = re.compile(r"[a-zA-Z0-9_-]{43}\Z")


def connect():
    connection = sqlite3.connect(DB, timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys=ON")
    return connection


with connect() as db:
    db.executescript("""
        CREATE TABLE IF NOT EXISTS opportunity (
            id TEXT PRIMARY KEY, title TEXT NOT NULL, email TEXT NOT NULL, customer TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS opportunity_email ON opportunity(email);
        CREATE TABLE IF NOT EXISTS artifact (
            app TEXT NOT NULL, record TEXT NOT NULL, opportunity TEXT NOT NULL,
            title TEXT NOT NULL, PRIMARY KEY (app, record),
            FOREIGN KEY (opportunity) REFERENCES opportunity(id)
        );
        CREATE TABLE IF NOT EXISTS quote_handoff (
            digest TEXT PRIMARY KEY, expires INTEGER NOT NULL, draft TEXT NOT NULL
        );
    """)
    project_registry.initialize(db)
DB.chmod(0o600)


def text(data, key, limit=200):
    value = data.get(key, "")
    if not isinstance(value, str) or len(value) > limit:
        raise ValueError("Invalid " + key)
    return value.strip()


def dispatch(db, data):
    action = data.get("action")
    opportunity = text(data, "id")
    if opportunity and not ID.fullmatch(opportunity):
        raise ValueError("Invalid Sales ID")
    if action in {"quoteStage", "quoteRead"}:
        now = int(time())
        db.execute("DELETE FROM quote_handoff WHERE expires<=?", (now,))
        if action == "quoteRead":
            key = text(data, "key")
            if not QUOTE_KEY.fullmatch(key):
                raise ValueError("Invalid email quote link.")
            digest = hashlib.sha256(key.encode()).hexdigest()
            row = db.execute("SELECT draft FROM quote_handoff WHERE digest=?", (digest,)).fetchone()
            if not row:
                raise ValueError("This email quote link expired. Prepare it again in Thread.")
            return {"draft": json.loads(row["draft"])}
        if not db.execute("SELECT 1 FROM opportunity WHERE id=?", (opportunity,)).fetchone():
            raise ValueError("Choose a Sales project before preparing the quote.")
        messages = data.get("messages")
        if not isinstance(messages, list) or not 1 <= len(messages) <= 12:
            raise ValueError("Choose at least one source email.")
        sources = []
        for message in messages:
            if not isinstance(message, dict) or type(message.get("number")) is not int or not 1 <= message["number"] <= 12:
                raise ValueError("Invalid source email.")
            body = text(message, "text", 6000)
            if not body:
                raise ValueError("A source email is missing its text.")
            sources.append(dict(number=message["number"], text=body, sender=text(message, "sender", 160),
                                at=text(message, "at", 80)))
        draft = dict(opportunity=opportunity, title=text(data, "title"), url=text(data, "url", 2048), messages=sources)
        key = secrets.token_urlsafe(32)
        digest = hashlib.sha256(key.encode()).hexdigest()
        db.execute("INSERT INTO quote_handoff VALUES (?,?,?)", (digest, now + 1800, json.dumps(draft)))
        return {"key": key}
    raise ValueError("Unknown email quote action.")


class Handler(BaseHTTPRequestHandler):
    quote_only = False

    def send_json(self, code, data):
        payload = json.dumps(data).encode()
        self.send_response(code)
        origin = self.headers.get("Origin")
        if origin in ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-TXTUR-Sales")
        self.send_header("Access-Control-Allow-Methods", "POST, OPTIONS")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_OPTIONS(self):
        self.send_json(200 if self.headers.get("Origin") in ORIGINS else 403, {})

    def senior_living(self):
        origins = {x.strip() for x in os.environ.get('TXTUR_SENIOR_LIVING_ORIGINS','https://www.txtur.com').split(',') if x.strip()}
        if self.quote_only or os.environ.get('TXTUR_SENIOR_LIVING_ENABLED')!='1' or self.headers.get('Origin') not in origins:
            self.send_json(403, {'error':'The request service is unavailable.'}); return
        try:
            length = int(self.headers.get('Content-Length','0'))
            if not 0 < length <= 8192 or self.headers.get_content_type()!='application/json':
                raise ValueError('Invalid request.')
            data = json.loads(self.rfile.read(length))
            if not isinstance(data,dict) or data.get('action') not in {'event','submit'}:
                raise ValueError('Invalid request.')
            action=data['action']
            # The Website reverse proxy overwrites X-Real-IP; limit via a salted digest, not a stored address.
            ip=self.headers.get('X-Real-IP',self.client_address[0]) if self.client_address[0] in {'127.0.0.1','::1'} else self.client_address[0]
            key=hmac.new(PROJECT_TOKEN.encode(),ip[:100].encode(),hashlib.sha256).hexdigest()
            with connect() as db:
                db.execute('BEGIN IMMEDIATE'); senior_living.garbage_collect(db)
                allowed=senior_living.rate_limit(db,key,action)
            if not allowed:
                self.send_json(429,{'error':'Too many requests. Please try again later.'}); return
            purpose=' '.join(self.headers.get(k,'') for k in ('Purpose','Sec-Purpose','X-Purpose')).lower()
            agent=self.headers.get('User-Agent','').lower()
            scanner=any(x in purpose for x in ('prefetch','prerender','preview')) or any(x in agent for x in ('bot','scanner','spider','linkpreview','headlesschrome'))
            with connect() as db:
                db.execute('BEGIN IMMEDIATE')
                result=senior_living.record_event(db,data,scanner) if action=='event' else senior_living.submit(db,data)
            self.send_json(200,result)
        except (ValueError,TypeError,KeyError) as error:
            self.send_json(400,{'error':str(error)})
        except sqlite3.Error:
            self.send_json(503,{'error':'Your request could not be saved. Please try again.'})

    def do_POST(self):
        origin = self.headers.get("Origin")
        if self.path == '/senior-living':
            self.senior_living(); return
        if self.path == "/staff":
            if self.quote_only or not staff_registry.enabled() or not hmac.compare_digest(self.headers.get("X-TXTUR-Project-Service", ""), PROJECT_TOKEN):
                self.send_json(403, {"error":"Open an authorized staff application."});return
            try:
                length=int(self.headers.get("Content-Length","0"))
                if not 0<length<=8192 or self.headers.get_content_type()!="application/json":raise ValueError("Invalid staff request.")
                data=json.loads(self.rfile.read(length));action=data.get("action")
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    if action=="signIn":result=staff_registry.sign_in(db,data.get("pin"),"register")
                    elif action=="status":result={"staff":staff_registry.session(db,data.get("session")),"managed":True,"setup":False}
                    elif action=="signOut":staff_registry.sign_out(db,data.get("session"));result={"signedOut":True}
                    elif action=="administrator":
                        # Matrix asks this for the Microsoft address its sign-in page has already confirmed.
                        email=str(data.get("email") or "").strip().casefold()
                        member=staff_registry.lookup(db,email)
                        allowed=bool(email) and staff_registry.microsoft_admin(db,{"email":email,"microsoftVerified":True})
                        result={"admin":{"id":(member or {}).get("id") or email,"name":(member or {}).get("name") or email} if allowed else None}
                    elif action=="recipients":
                        staff=staff_registry.session(db,data.get("session"))
                        if not staff:raise ValueError("Sign in to the register.")
                        result={"recipients":[{"name":p["name"],"email":p["email"]} for p in staff_registry.profiles(db) if p["email"]!=staff["email"]]}
                    else:raise ValueError("Unsupported staff request.")
                self.send_json(401 if result.get("error") else 200,result)
            except (ValueError,TypeError,KeyError) as error:self.send_json(400,{"error":str(error)})
            except sqlite3.Error:self.send_json(503,{"error":"The shared staff registry is unavailable."})
            return

        if self.path == "/projects":
            if self.quote_only or not hmac.compare_digest(self.headers.get("X-TXTUR-Project-Service", ""), PROJECT_TOKEN):
                self.send_json(403, {"error": "Open an authenticated TXTUR application."})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 300000 or self.headers.get_content_type() != "application/json":
                    raise ValueError("Invalid project request.")
                payload = json.loads(self.rfile.read(length))
                if not isinstance(payload, dict) or payload.get("app") not in {"Spec", "Area", "Website"}:
                    raise ValueError("Invalid application.")
                with connect() as db:
                    db.execute("BEGIN IMMEDIATE")
                    if payload["app"] == "Website" and payload["request"].get("action") not in {"consultationSubmit", "consultationStatus"}:
                        raise ValueError("Unsupported Website action.")
                    actor=payload["actor"]
                    if staff_registry.enabled() and payload["app"] in {"Spec","Area"}:
                        if not (payload["app"]=="Spec" and payload["request"].get("action")=="attachOrder" and actor.get("email")=="checkout@txtur.invalid"):
                            actor=staff_registry.lookup(db,actor.get("email"))
                            if not actor or actor["disabled"]:raise ValueError("An active central staff identity is required.")
                    result = project_registry.dispatch(db, payload["request"], actor, payload["app"])
                self.send_json(200, result)
            except (ValueError, TypeError, KeyError) as error:
                self.send_json(400, {"error": str(error)})
            except sqlite3.Error:
                self.send_json(503, {"error": "The shared project registry is unavailable."})
            return

        if (self.path != "/sales" or origin not in ORIGINS or
                (origin == "null" and not hmac.compare_digest(self.headers.get("X-TXTUR-Sales", ""), TOKEN))):
            self.send_json(403, {"error": "Open an authorized local TXTUR beta."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 300000 or self.headers.get_content_type() != "application/json":
                raise ValueError("Invalid request.")
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError("Invalid request.")
            action = data.get("action")
            if action not in {"quoteStage", "quoteRead"}:
                self.send_json(404, {"error": "This service only handles email quotes."})
                return
            if length > 8192 and action != "quoteStage":
                raise ValueError("Invalid request.")
            if ((action == "quoteStage" and origin != "null") or
                    (action == "quoteRead" and (origin != "http://127.0.0.1:60445" or
                     not hmac.compare_digest(self.headers.get("X-TXTUR-Sales", ""), TOKEN)))):
                self.send_json(403, {"error": "Open the email quote from the authorized beta."})
                return
            with connect() as db:
                db.execute("BEGIN IMMEDIATE")
                result = dispatch(db, data)
            self.send_json(200, result)
        except ValueError as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.Error:
            self.send_json(503, {"error": "The local Sales registry is unavailable."})


if __name__ == "__main__":
    Handler.quote_only = "--email-quotes" in sys.argv[1:]
    ThreadingHTTPServer(("127.0.0.1", int(os.environ.get("TXTUR_EMAIL_QUOTE_PORT", 60472)) if Handler.quote_only else int(os.environ.get("TXTUR_SALES_BRIDGE_PORT", 60459))), Handler).serve_forever()
