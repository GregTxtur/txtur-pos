"""Nightly pg_dump of the CRM database to the file bucket (crm/backups/YYYY-MM-DD.dump). Keeps 30 days."""
from __future__ import annotations

import logging
import subprocess
from datetime import datetime, timedelta, timezone
from urllib.parse import urlparse, unquote

from sqlalchemy.orm import Session

from ..config import settings
from ..models import IntegrationState, utcnow
from . import files

log = logging.getLogger(__name__)
STATE_KEY = "db_backup"
KEEP_DAYS = 30


def _pg_env_and_args() -> tuple[dict, list[str]]:
    u = urlparse(settings.database_url.replace("postgresql+psycopg", "postgresql"))
    env = {"PGPASSWORD": unquote(u.password or "")}
    args = ["pg_dump", "-Fc", "--no-owner", "-h", u.hostname or "127.0.0.1", "-p", str(u.port or 5432),
            "-U", unquote(u.username or "postgres"), (u.path or "/").lstrip("/")]
    return env, args


def run_backup(db: Session) -> dict:
    st = db.get(IntegrationState, STATE_KEY) or IntegrationState(key=STATE_KEY, stats={})
    db.add(st)
    st.last_run_at = utcnow()
    if not files.configured():
        st.last_error = "S3_BUCKET not set — backups skipped"
        db.commit()
        return {"skipped": 1}
    import os
    env, args = _pg_env_and_args()
    try:
        out = subprocess.run(args, env={**os.environ, **env}, capture_output=True, timeout=600, check=True).stdout
    except FileNotFoundError:
        st.last_error = "pg_dump not installed on this server (apt install postgresql-client)"
        db.commit()
        return {"error": 1}
    except subprocess.CalledProcessError as e:
        st.last_error = (e.stderr or b"").decode(errors="ignore")[:500]
        db.commit()
        return {"error": 1}
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%d_%H%M")
    key = f"{settings.s3_prefix.strip('/')}/backups/txtur_crm_{stamp}.dump"
    files.put_bytes(key, out, "application/octet-stream")
    # prune
    pruned = 0
    try:
        c = files._client()
        cutoff = datetime.now(timezone.utc) - timedelta(days=KEEP_DAYS)
        resp = c.list_objects_v2(Bucket=settings.s3_bucket, Prefix=f"{settings.s3_prefix.strip('/')}/backups/")
        for o in resp.get("Contents", []):
            if o["LastModified"] < cutoff:
                c.delete_object(Bucket=settings.s3_bucket, Key=o["Key"])
                pruned += 1
    except Exception as e:  # noqa: BLE001
        log.warning("backup prune: %s", e)
    st.last_success_at = utcnow()
    st.last_error = None
    st.cursor = key
    st.stats = {"size_mb": round(len(out) / 1048576, 1), "pruned": pruned}
    db.commit()
    return {"size_mb": st.stats["size_mb"], "pruned": pruned}
