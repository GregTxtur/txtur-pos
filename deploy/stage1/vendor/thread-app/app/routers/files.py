"""Files: manual upload, save-from-email, download (presigned), delete. Plus the per-user auto-log toggle."""
from __future__ import annotations

from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, RedirectResponse, Response
from sqlalchemy.orm import Session

from ..config import settings
from ..db import get_db
from ..deps import current_user, require_role
from ..models import Account, Activity, Contact, Deal, File, User
from ..services import files as filestore
from ..services.graph import GraphUnavailable
from ..templating import templates

router = APIRouter()
EDIT_ROLES = ("sales", "marketing", "ops")


def _panel(request: Request, user: User, *, contact: Contact | None = None, deal: Deal | None = None,
           account: Account | None = None) -> Response:
    if deal is not None:
        items, target = deal.files, {"deal_id": deal.id}
    elif contact is not None:
        items, target = filestore.files_for_contact(contact), {"contact_id": contact.id}
    else:
        items, target = filestore._account_files(account), {"account_id": account.id}
    return templates.TemplateResponse(request, "partials/files_panel.html",
                                      {"user": user, "files": items, "target": target,
                                       "can_edit": user.has_role(*EDIT_ROLES)})


@router.post("/files/upload", name="file_upload")
async def upload(request: Request, file: UploadFile, contact_id: int | None = Form(None),
                 deal_id: int | None = Form(None), account_id: int | None = Form(None), note: str = Form(""),
                 user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    data = await file.read()
    if not data:
        raise HTTPException(400, "That file is empty.")
    if len(data) > settings.max_upload_mb * 1048576:
        raise HTTPException(413, f"Files over {settings.max_upload_mb} MB aren't supported yet.")
    deal = db.get(Deal, deal_id) if deal_id else None
    contact = db.get(Contact, contact_id) if contact_id else (deal.contact if deal else None)
    account = db.get(Account, account_id) if account_id else None
    acct_id = account.id if account else (deal.account_id if deal and deal.account_id else (contact.account_id if contact else None))
    filestore.store_file(db, data=data, name=file.filename or "file", content_type=file.content_type, user=user,
                         contact_id=contact.id if contact else None, deal_id=deal.id if deal else None,
                         account_id=acct_id, note=note.strip()[:255] or None)
    db.commit()
    if deal:
        db.refresh(deal)
    return _panel(request, user, contact=contact if not deal and not account else None, deal=deal, account=account)


@router.get("/files/{file_id}", name="file_download")
def download(file_id: int, user: User = Depends(current_user), db: Session = Depends(get_db)):
    f = db.get(File, file_id)
    if not f:
        raise HTTPException(404)
    url = filestore.download_url(f)
    if url:
        return RedirectResponse(url, status_code=302)
    p = filestore.local_path(f)
    if not p.exists():
        raise HTTPException(404, "File is missing from storage.")
    return FileResponse(p, media_type=f.content_type or "application/octet-stream", filename=f.name)


@router.post("/files/{file_id}/delete", name="file_delete")
def delete(request: Request, file_id: int, user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    f = db.get(File, file_id)
    if not f:
        raise HTTPException(404)
    if not (user.has_role("admin") or f.uploaded_by_id == user.id):
        raise HTTPException(403, "Only the person who saved a file (or an admin) can remove it.")
    contact, deal, account = f.contact, f.deal, f.account
    filestore.delete_key(f.storage_key)
    db.delete(f)
    db.commit()
    ctx = (request.query_params.get("ctx") or "").split(":")
    if ctx[0] == "deal" and deal:
        return _panel(request, user, deal=deal)
    if ctx[0] == "account" and account:
        return _panel(request, user, account=account)
    if contact:
        db.refresh(contact)
        return _panel(request, user, contact=contact)
    return Response(status_code=204)


@router.post("/activities/{activity_id}/attachments/{attachment_id}/save", name="attachment_save")
def save_attachment(request: Request, activity_id: int, attachment_id: str,
                    user: User = Depends(require_role(*EDIT_ROLES)), db: Session = Depends(get_db)):
    a = db.get(Activity, activity_id)
    if not a or a.kind != "email":
        raise HTTPException(404)
    try:
        filestore.save_email_attachment(db, a, attachment_id, user)
        db.commit()
    except GraphUnavailable as e:
        raise HTTPException(400, str(e))
    db.refresh(a)
    hide_deal = request.query_params.get("hide_deal") == "1"
    return templates.TemplateResponse(request, "partials/timeline_item.html",
                                      {"user": user, "kind": "activity", "item": a, "hide_deal": hide_deal})


@router.post("/me/autolog", name="me_autolog")
def me_autolog(request: Request, enabled: bool = Form(False), user: User = Depends(current_user),
               db: Session = Depends(get_db)):
    user.autolog_email = enabled
    db.commit()
    nxt = request.headers.get("referer") or request.url_for("home")
    return RedirectResponse(nxt, status_code=303)
