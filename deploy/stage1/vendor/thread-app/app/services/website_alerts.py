"""Opt-in notification for website event inquiries."""
import logging
import smtplib
from email.message import EmailMessage

from ..config import settings

log = logging.getLogger(__name__)


def notify_richmond_event(contact_id: int) -> None:
    recipient = settings.richmond_events_notify_to
    sender = settings.website_alert_from
    host = settings.website_alert_smtp_host
    if not (recipient and sender and host):
        return

    message = EmailMessage()
    message["To"] = recipient
    message["From"] = sender
    message["Subject"] = "New Richmond event inquiry"
    message.set_content(
        "The TXTUR website received a new Richmond event inquiry. Review it in the CRM:\n\n"
        f"{settings.base_url.rstrip('/')}/contacts/{contact_id}\n"
    )

    try:
        with smtplib.SMTP(host, settings.website_alert_smtp_port, timeout=5) as smtp:
            if settings.website_alert_smtp_starttls:
                smtp.starttls()
            if settings.website_alert_smtp_user:
                smtp.login(settings.website_alert_smtp_user, settings.website_alert_smtp_password)
            smtp.send_message(message)
    except (OSError, smtplib.SMTPException):
        log.exception("Richmond event alert failed for contact %s; inquiry already saved", contact_id)
