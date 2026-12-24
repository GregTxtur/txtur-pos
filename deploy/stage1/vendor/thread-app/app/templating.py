from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi.templating import Jinja2Templates
from markupsafe import Markup, escape

from .config import settings
from .models import LOB, LOB_LABELS, RELATIONSHIP_DISPLAY, RELATIONSHIP_INVERSE
from .services.contacts import fmt_phone

templates = Jinja2Templates(directory=str(Path(__file__).parent / "templates"))
TZ = ZoneInfo(settings.timezone)


def local(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(TZ)


def fmt_dt(dt: datetime | None, fmt: str = "%b %-d, %-I:%M %p") -> str:
    dt = local(dt)
    return dt.strftime(fmt) if dt else ""


def fmt_date(dt: datetime | None) -> str:
    return fmt_dt(dt, "%b %-d, %Y")


def fmt_day(dt: datetime | None) -> str:
    return fmt_dt(dt, "%a %b %-d")


def ago(dt: datetime | None) -> str:
    if dt is None:
        return ""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    delta = datetime.now(timezone.utc) - dt
    s = int(delta.total_seconds())
    if s < 0:
        s = -s
        fut = True
    else:
        fut = False
    if s < 60:
        out = "just now"
        return out
    if s < 3600:
        out = f"{s // 60}m"
    elif s < 86400:
        out = f"{s // 3600}h"
    elif s < 86400 * 14:
        out = f"{s // 86400}d"
    else:
        return fmt_date(dt)
    return f"in {out}" if fut else f"{out} ago"


def money(v) -> str:
    if v is None:
        return ""
    return f"${float(v):,.0f}"


def nl2br(s: str | None) -> Markup:
    return Markup("<br>".join(escape(line) for line in (s or "").splitlines()))


def lob_label(v) -> str:
    try:
        return LOB_LABELS[LOB(v)]
    except Exception:  # noqa: BLE001
        return str(v or "")


templates.env.filters.update(dt=fmt_dt, date=fmt_date, day=fmt_day, ago=ago, money=money, nl2br=nl2br,
                             phone=fmt_phone, lob=lob_label)
templates.env.globals.update(pos_quotes_enabled=lambda: bool(os.environ.get("TXTUR_POS_QUOTES_DIR")),
                             postcards_preview_enabled=lambda: settings.postcards_preview_enabled,
                             app_name=settings.app_name, LOB=LOB, LOB_LABELS=LOB_LABELS,
                             RELATIONSHIP_DISPLAY=RELATIONSHIP_DISPLAY, RELATIONSHIP_INVERSE=RELATIONSHIP_INVERSE)
