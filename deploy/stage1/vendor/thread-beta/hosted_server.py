"""Thread for signed-in TXTUR staff, behind nginx and the Microsoft sign-in.

nginx sets X-Auth-Request-Email after oauth2-proxy approves the visitor. That Microsoft sign-in takes the
place of the staff PIN here. Names come from the staff list; a deactivated person cannot open Thread. Each person's Outlook session, worklists and drafts are kept apart.
"""
import gzip
import hashlib
import json
import mimetypes
import os
import re
import sqlite3
from http.server import ThreadingHTTPServer
from pathlib import Path
from threading import Lock
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlsplit
from urllib.request import Request, urlopen
from uuid import NAMESPACE_URL, uuid5

import outlook_mail_server as mail
import staff_registry
from sales_bridge import TOKEN, connect, dispatch

ORIGIN = os.environ["TXTUR_THREAD_ORIGIN"]
STAFF = Path(os.environ["TXTUR_THREAD_STAFF"])
DATA = Path(os.environ["TXTUR_THREAD_DATA"])
SPEC = os.environ.get("TXTUR_THREAD_SPEC_URL", "")
AREA = os.environ.get("TXTUR_THREAD_AREA_URL", "")
POLISH = os.environ.get("TXTUR_POLISH_PORT", "60469")
CAMPAIGNS = "http://127.0.0.1:" + os.environ.get("TXTUR_CAMPAIGNS_PORT", "60482")
CAMPAIGN_PAGE = re.compile(r"/w/[A-Za-z0-9_.-]{1,300}|/static/(?:[A-Za-z0-9_-]+/)*[A-Za-z0-9_.-]+\.(?:mjs|js|css|png|jpg|webp|svg|woff2)")
HOMEOWNER_ACTIONS = {"homeownerList", "homeownerReview", "homeownerAppointment"}
PORT = int(os.environ.get("TXTUR_THREAD_PORT", 8018))
SITE = Path(__file__).resolve().parent / "after-hours"
CALLBACK = "/auth/callback"
IMPORTS = {"/shopify-snapshot.private.js", "/sales-growth-orders.private.js"}
STATE_KEY = re.compile(r"txtur-[a-zA-Z0-9:@._-]{1,120}\Z")
MAX_VALUE, MAX_TOTAL = 2_000_000, 12_000_000
if not re.fullmatch(r"https://[a-zA-Z0-9.-]+", ORIGIN) or mail.REDIRECT != ORIGIN + CALLBACK:
    raise SystemExit("Set TXTUR_THREAD_ORIGIN and a matching TXTUR_MICROSOFT_REDIRECT_URI.")
compressed, compress_lock = {}, Lock()


def state():
    db = sqlite3.connect(DATA / "thread.sqlite", timeout=10)
    db.row_factory = sqlite3.Row
    return db


def staff():
    """Staff by email: the person's name, or None when they are deactivated."""
    if staff_registry.enabled():
        with connect() as db:
            return {person["email"]: None if person["disabled"] else person["name"]
                    for person in staff_registry.profiles(db, include_inactive=True)}
    people = {}
    for person in json.loads(STAFF.read_text())["users"] if STAFF.exists() else ():
        email = (person.get("email") or "").strip().casefold()
        if email and (not person.get("disabled") or email not in people):
            people[email] = None if person.get("disabled") else person["name"]
    return people


def script(value):
    return json.dumps(value).replace("<", "\\u003c").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


class ThreadHandler(mail.MailHandler):
    server_version = "Thread"
    sys_version = ""
    person = None
    pin_sign_in = False

    def owner(self):
        return self.person["email"]

    def browser_key(self, browser):
        return str(uuid5(NAMESPACE_URL, self.owner() + "|" + browser))

    def station_staff(self, db, data):
        member = staff_registry.lookup(db, self.owner())
        return staff_registry.principal(member) if member and not member["disabled"] else None

    def verified_address(self, entry):
        return self.owner()

    def project_actor(self, entry, address, station):
        return {**self.person, **(station or {}), "microsoftVerified": True}

    def mail_allowed(self):
        return True  # do_POST has already checked the person and the page origin.

    def identify(self):
        email = self.headers.get("X-Auth-Request-Email", "").strip().casefold()
        name = None
        if email.endswith("@txtur.com"):
            name = staff().get(email, email.split("@")[0].replace(".", " ").title())
        self.person = {"email": email, "name": name} if name else None
        return self.person

    def reply(self, code, body, kind, extra=()):
        self.send_response(code)
        for name, value in (("Content-Type", kind), ("Content-Length", str(len(body))),
                            ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer"),
                            ("X-Frame-Options", "DENY"), ("Cache-Control", "private, no-cache"), *extra):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body)

    def imported(self, path):
        """Customer history written by the nightly import, sent compressed."""
        file = DATA / "imports" / path[1:]
        if not file.exists():
            return self.reply(200, b"// Not imported yet.\n", "text/javascript; charset=utf-8")
        stamp = str(file.stat().st_mtime_ns)
        tag = '"' + stamp + '"'
        if self.headers.get("If-None-Match") == tag:
            self.send_response(304)
            self.send_header("ETag", tag)
            self.send_header("Cache-Control", "private, no-cache")
            self.end_headers()
            return None
        with compress_lock:
            if compressed.get(path, ("",))[0] != stamp:
                compressed[path] = (stamp, gzip.compress(file.read_bytes(), 6))
            body = compressed[path][1]
        return self.reply(200, body, "text/javascript; charset=utf-8", (("Content-Encoding", "gzip"), ("ETag", tag)))

    def shopify_live(self, since):
        """Shopify changes since the page's last look, from the journal that hosted_live.py writes."""
        journal = DATA / "imports/shopify-changes.json"
        changes = json.loads(journal.read_text(encoding="utf-8")) if journal.exists() else []
        body = json.dumps([entry for entry in changes if entry["at"] > since]).encode()
        return self.reply(200, body, "application/json")

    def private_script(self, path):
        if path in IMPORTS:
            return self.imported(path)
        body = "// Not used on the server.\n"
        if path == "/hosted.private.js":
            with state() as db:
                saved = {row["key"]: [row["version"], row["value"]] for row in
                         db.execute("SELECT key,version,value FROM browser_state WHERE email=?", (self.owner(),))}
            body = ("window.txturCentralStaffEnabled=" + script(staff_registry.enabled()) + ";\n" +
                    "window.threadHosted=" + script({**self.person, "spec": SPEC, "area": AREA}) + ";\n" +
                    "window.threadSavedState=" + script(saved) + ";\n" + (SITE / "hosted-state.js").read_text())
        elif path == "/sales-growth-staff.private.js":
            body = "window.threadGrowthStaff=" + script({email: name for email, name in staff().items() if name}) + ";\n"
        return self.reply(200, body.encode(), "text/javascript; charset=utf-8")

    def do_GET(self):
        url = urlsplit(self.path)
        if url.path == "/health":
            return self.reply(200, b"ok", "text/plain")
        if not self.identify():
            return self.reply(403, b"Sign in with an active TXTUR staff account to open Thread.", "text/plain; charset=utf-8")
        if url.path == CALLBACK:
            return self.finish_sign_in(url)
        if url.path == "/shopify-live":
            return self.shopify_live(parse_qs(url.query).get("since", [""])[0])
        if CAMPAIGN_PAGE.fullmatch(url.path):
            return self.campaign_page(url.path)
        path = "/index.html" if url.path == "/" else url.path
        if path.endswith(".private.js"):
            return self.private_script(path)
        if not re.fullmatch(r"/(?:icons/)?[a-z0-9-]+\.(?:html|css|js|svg)", path) or not (SITE / path[1:]).is_file():
            return self.reply(404, b"Not found", "text/plain")
        kind = "text/javascript" if path.endswith(".js") else mimetypes.guess_type(path)[0]
        body = (SITE / path[1:]).read_bytes()
        extra = ()
        if path.endswith(".html"):
            extra = (("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
                      "img-src 'self' data: blob: https:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"),)
        return self.reply(200, body, kind + "; charset=utf-8", extra)

    def do_OPTIONS(self):
        self.send_error(405)

    def body(self, limit):
        size = int(self.headers.get("Content-Length", "0"))
        if not 0 < size <= limit or self.headers.get_content_type() != "application/json":
            raise ValueError("Invalid request.")
        data = json.loads(self.rfile.read(size))
        if not isinstance(data, dict):
            raise ValueError("Invalid request.")
        return data

    def do_POST(self):
        if self.headers.get("Origin") != ORIGIN or not self.identify():
            return self.send_json(403, {"error": "Refresh Thread and sign in again."})
        if self.path == "/mail":
            return super().do_POST()
        actions = {"/state": self.save_state, "/sales": self.stage_quote, "/polish": self.polish,
                   "/thread-campaigns": self.campaigns}
        if self.path not in actions:
            return self.send_json(404, {"error": "Not found."})
        try:
            answer = actions[self.path]()
            if answer:
                self.send_json(*answer)
        except (ValueError, TypeError) as error:
            self.send_json(400, {"error": str(error)})
        except sqlite3.Error:
            self.send_json(503, {"error": "Thread could not save this. Try again."})
        return None

    def save_state(self):
        data = self.body(2 * MAX_VALUE)
        key, value, version = data.get("key"), data.get("value"), data.get("version")
        if not isinstance(key, str) or not STATE_KEY.fullmatch(key) or type(version) is not int:
            raise ValueError("Invalid setting.")
        if value is not None and (not isinstance(value, str) or len(value) > MAX_VALUE):
            raise ValueError("This is too large to save.")
        with state() as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT version,value FROM browser_state WHERE email=? AND key=?", (self.owner(), key)).fetchone()
            current = row["version"] if row else 0
            if row and row["value"] == value:
                return 200, {"version": current}
            if current != version:
                return 409, {"error": "Thread changed on another device.", "version": current}
            total = db.execute("SELECT COALESCE(SUM(LENGTH(value)),0) FROM browser_state WHERE email=? AND key<>?",
                               (self.owner(), key)).fetchone()[0]
            if total + len(value or "") > MAX_TOTAL:
                raise ValueError("Your saved Thread data is full.")
            # A cleared entry keeps its row, so an older device cannot bring it back.
            db.execute("""INSERT INTO browser_state(email,key,value,version,updated) VALUES(?,?,?,?,datetime('now'))
                ON CONFLICT(email,key) DO UPDATE SET value=excluded.value,version=excluded.version,updated=excluded.updated""",
                       (self.owner(), key, value, current + 1))
        return 200, {"version": current + 1}

    def stage_quote(self):
        data = self.body(300000)
        if data.get("action") != "quoteStage":
            raise ValueError("Unknown email quote action.")
        with connect() as db:
            db.execute("BEGIN IMMEDIATE")
            return 200, dispatch(db, data)

    def polish(self):
        payload = json.dumps(self.body(76000)).encode()
        request = Request(f"http://127.0.0.1:{POLISH}/polish", data=payload, headers={
            "Content-Type": "application/json", "Origin": "null", "X-TXTUR-Sales": TOKEN})
        try:
            with urlopen(request, timeout=30) as response:
                return 200, json.loads(response.read())
        except HTTPError as error:
            return error.code, json.loads(error.read())
        except (URLError, TimeoutError):
            return 503, {"error": "Draft Polish is unavailable."}

    def campaigns(self):
        """Pass Campaigns requests to the postcard service with the visitor's confirmed address."""
        data = self.body(10_000_000)
        if data.get("action") in HOMEOWNER_ACTIONS:  # Homeowner requests are not hosted; answer quietly.
            return 200, {"requests": [], "staff": [], "market": ""}
        data["account"] = self.owner()
        request = Request(CAMPAIGNS + "/thread-campaigns", data=json.dumps(data).encode(), headers={
            "Content-Type": "application/json", "Origin": "null", "X-TXTUR-Sales": TOKEN})
        try:
            with urlopen(request, timeout=150) as response:
                kind = response.headers.get_content_type()
                body = response.read()
                if kind == "application/json":
                    return 200, json.loads(body)
                name = response.headers.get("Content-Disposition")
                self.reply(200, body, kind, (("Content-Disposition", name),) if name else ())
                return None
        except HTTPError as error:
            detail = json.loads(error.read()).get("detail")
            return error.code, {"detail": detail if isinstance(detail, str) else "Check the Campaigns fields and try again."}
        except (URLError, TimeoutError):
            return 503, {"detail": "Campaigns is unavailable. Try again shortly."}

    def campaign_page(self, path):
        """Postcard QR code and welcome-page proofs. Only signed-in staff can reach these."""
        try:
            with urlopen(Request(CAMPAIGNS + path), timeout=20) as response:
                return self.reply(200, response.read(), response.headers["Content-Type"])
        except HTTPError as error:
            return self.reply(error.code, b"Not found", "text/plain")
        except (URLError, TimeoutError):
            return self.reply(503, b"Campaigns is unavailable.", "text/plain")


def prepare():
    DATA.mkdir(mode=0o700, parents=True, exist_ok=True)
    mail.prepare_mail_tables()
    with state() as db:
        db.execute("""CREATE TABLE IF NOT EXISTS browser_state (
            email TEXT NOT NULL, key TEXT NOT NULL, value TEXT, version INTEGER NOT NULL, updated TEXT NOT NULL,
            PRIMARY KEY(email,key))""")


if __name__ == "__main__":
    prepare()
    ThreadingHTTPServer(("127.0.0.1", PORT), ThreadHandler).serve_forever()
