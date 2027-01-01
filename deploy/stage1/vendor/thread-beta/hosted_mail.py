"""Sends the introductions, quotes and approved outreach staff queue, from the staff member's own mailbox.

Greg turned this on (2026-12-24). It uses the company's certificate-backed mail app, so it reads the
private key from the file systemd hands it and never logs message contents or addresses.

  hosted_mail.py check   # proves the certificate works; sends nothing
  hosted_mail.py run
"""
import os
import sys
import time
from datetime import timedelta
from pathlib import Path
from urllib.parse import quote

import drafting_work as work
import senior_living_outreach as outreach
import staff_registry
from lead_mail_worker import deliver_one
from sales_bridge import connect

STALE = timedelta(hours=12)
NOTE = "Not sent automatically. Check the sender's sent mailbox before any retry."


def hold_old_mail(db, now, restarting=False):
    """After an outage, old introductions go to review instead of reaching customers late or twice."""
    rows = db.execute("SELECT id,opportunity,kind FROM lead_mail WHERE status='Queued' AND ready_at<? OR status='Sending' AND ?",
                      ((now - STALE).isoformat(), restarting)).fetchall()
    for row in rows:
        db.execute("UPDATE lead_mail SET status='Delivery review',detail=? WHERE id=?", (NOTE, row["id"]))
        if row["kind"] == "customer":
            db.execute("UPDATE lead_intake SET introduction='Delivery review' WHERE opportunity=?", (row["opportunity"],))


def may_send(db, address):
    member = staff_registry.lookup(db, address)
    return bool(member and not member["disabled"] and address.endswith("@txtur.com"))


class Mailer:
    def __init__(self):
        import msal
        key = Path(os.environ["CREDENTIALS_DIRECTORY"], "mail-key").read_text(encoding="ascii")
        self.app = msal.ConfidentialClientApplication(
            os.environ["CRM_MAIL_CLIENT_ID"], timeout=15,
            authority="https://login.microsoftonline.com/" + os.environ["CRM_MAIL_TENANT_ID"],
            client_credential={"private_key": key, "thumbprint": os.environ["CRM_MAIL_CERT_THUMBPRINT"]})

    def token(self):
        result = self.app.acquire_token_for_client(scopes=["https://graph.microsoft.com/.default"])
        if "access_token" not in result:
            raise RuntimeError(f"Microsoft refused the mail sign-in ({result.get('error', 'unknown')}).")
        return result["access_token"]

    def send(self, job):
        import httpx
        sender = job["sender"].casefold()
        with connect() as db:
            if not may_send(db, sender):
                raise ValueError("This person is not on the active staff list.")
        if job["kind"] == "seniorLivingOutreach" and not outreach.enabled():
            raise ValueError("Senior living outreach is turned off.")
        message = {"subject": job["subject"],
                   "body": {"contentType": "HTML" if job.get("content_type") == "HTML" else "Text", "content": job["body"]},
                   "toRecipients": [{"emailAddress": {"address": job["recipient"]}}]}
        if job.get("cc"):
            message["ccRecipients"] = [{"emailAddress": {"address": job["cc"]}}]
        response = httpx.post(
            f"https://graph.microsoft.com/v1.0/users/{quote(sender, safe='')}/sendMail", timeout=15,
            headers={"Authorization": "Bearer " + self.token()},
            json={"saveToSentItems": True, "message": message})
        if response.status_code != 202:
            print(f"Microsoft did not accept {job['kind']} mail (HTTP {response.status_code}).", flush=True)
            raise RuntimeError("Not accepted.")


def main(command):
    mailer = Mailer()
    mailer.token()
    print("Microsoft accepted the mail certificate.", flush=True)
    if command == "check":
        return
    restarting = True
    while True:
        with connect() as db:
            hold_old_mail(db, work.clock(), restarting)
            outreach.hold_old(db, work.clock(), restarting)
        restarting = False
        while deliver_one(connect, mailer.send):
            pass
        outreach.deliver_one(connect, mailer.send)  # One at a time, after the emails customers are waiting for.
        time.sleep(5)


if __name__ == "__main__":
    main(sys.argv[1])
