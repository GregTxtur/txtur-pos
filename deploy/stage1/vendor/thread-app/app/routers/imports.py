from __future__ import annotations

import json
import secrets
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import RedirectResponse
from sqlalchemy.orm import Session, joinedload

from ..db import get_db
from ..deps import require_role
from ..models import ImportRun, Pitch, User
from ..services.importers import FIELDS, SYSTEMS, auto_map, read_csv, run_import
from ..services.shopify_csv import looks_like_shopify, run_shopify_csv
from ..services.pitches import run_pitch
from ..templating import templates

router = APIRouter(prefix="/imports")
STAGING = Path("/tmp/txtur-crm-imports")
STAGING.mkdir(parents=True, exist_ok=True)
ROLES = ("sales", "marketing", "ops")


@router.get("", name="imports")
def imports_home(request: Request, user: User = Depends(require_role(*ROLES)), db: Session = Depends(get_db)):
    runs = db.query(ImportRun).options(joinedload(ImportRun.run_by)).order_by(ImportRun.id.desc()).limit(30).all()
    return templates.TemplateResponse(request, "imports.html", {"user": user, "runs": runs, "systems": SYSTEMS})


@router.post("/upload", name="import_upload")
async def import_upload(request: Request, system: str = Form(...), location: str = Form(""),
                        file: UploadFile = File(...), user: User = Depends(require_role(*ROLES)),
                        db: Session = Depends(get_db)):
    if system not in SYSTEMS and system != "shopify":
        raise HTTPException(400)
    content = await file.read()
    if len(content) > 25 * 1024 * 1024:
        raise HTTPException(413, "File too large")
    headers, rows = read_csv(content)
    if not headers:
        raise HTTPException(400, "Couldn't read any columns from that file. Is it a CSV export?")
    if system == "shopify":
        if not looks_like_shopify(headers):
            raise HTTPException(400, "That doesn't look like a Shopify order export (needs 'Name' and 'Lineitem name' columns). "
                                     "In Shopify: Orders → Export → 'Plain CSV file'.")
        run = run_shopify_csv(db, rows=rows, filename=file.filename, user=user)
        return RedirectResponse(request.url_for("import_result", run_id=run.id), status_code=303)
    token = secrets.token_urlsafe(12)
    (STAGING / f"{token}.json").write_text(json.dumps({"system": system, "filename": file.filename, "location": location,
                                                       "headers": headers, "rows": rows, "user_id": user.id}))
    mapping = auto_map(headers)
    return templates.TemplateResponse(request, "import_preview.html", {
        "user": user, "token": token, "system": system, "spec": SYSTEMS[system], "filename": file.filename,
        "headers": headers, "rows": rows[:8], "count": len(rows), "mapping": mapping, "fields": FIELDS})


@router.post("/{token}/run", name="import_run")
async def import_run(request: Request, token: str, user: User = Depends(require_role(*ROLES)), db: Session = Depends(get_db)):
    path = STAGING / f"{token}.json"
    if not path.exists():
        raise HTTPException(404, "That upload expired — please upload the file again.")
    staged = json.loads(path.read_text())
    form = await request.form()
    mapping = {f: form.get(f"map_{f}") for f in FIELDS if form.get(f"map_{f}")}
    run = run_import(db, system=staged["system"], headers=staged["headers"], rows=staged["rows"], mapping=mapping,
                     filename=staged["filename"], user=user, location=staged.get("location") or None)
    path.unlink(missing_ok=True)
    created = 0
    for p in db.query(Pitch).filter(Pitch.active.is_(True)).all():
        created += run_pitch(db, p, user)
    return RedirectResponse(request.url_for("import_result", run_id=run.id).include_query_params(pitch=created), status_code=303)


@router.get("/{run_id}", name="import_result")
def import_result(request: Request, run_id: int, pitch: int = 0, user: User = Depends(require_role(*ROLES)),
                  db: Session = Depends(get_db)):
    run = db.get(ImportRun, run_id)
    if not run:
        raise HTTPException(404)
    return templates.TemplateResponse(request, "import_result.html", {"user": user, "run": run, "pitch_created": pitch,
                                                                      "systems": SYSTEMS, "is_orders": run.system == "shopify"})
