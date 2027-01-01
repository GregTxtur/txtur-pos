from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from .config import settings
from .deps import BistroHome, LoginRequired, login_redirect
from .routers import accounts, admin, auth, bistro, boards, chat, contacts, deals, files, home, homeowners, imports, orders, pitches, postcards, tasks, webhooks, purchase_confirmation, paid_orders, purchase_web_form
from .scheduler import start_scheduler, stop_scheduler
from .templating import templates

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
BASE = Path(__file__).parent


@asynccontextmanager
async def lifespan(app: FastAPI):
    start_scheduler()
    yield
    stop_scheduler()


app = FastAPI(title=settings.app_name, root_path=settings.root_path, lifespan=lifespan, docs_url=None, redoc_url=None)
app.add_middleware(SessionMiddleware, secret_key=settings.secret_key, https_only=settings.base_url.startswith("https"),
                   same_site="lax", max_age=60 * 60 * 24 * 14)
app.mount("/static", StaticFiles(directory=BASE / "static"), name="static")

for r in (auth, home, bistro, contacts, accounts, boards, deals, tasks, imports, orders, pitches, files, admin, chat, webhooks, postcards, homeowners, purchase_confirmation, paid_orders, purchase_web_form):
    app.include_router(r.router)


@app.exception_handler(BistroHome)
async def _bistro_home(request: Request, exc: BistroHome):
    return RedirectResponse(request.url_for("bistro"), status_code=303)


@app.exception_handler(LoginRequired)
async def _login_required(request: Request, exc: LoginRequired):
    if request.headers.get("HX-Request"):
        resp = HTMLResponse("", status_code=401)
        resp.headers["HX-Redirect"] = str(request.url_for("login"))
        return resp
    return login_redirect(request)


@app.exception_handler(404)
async def _not_found(request: Request, exc):
    return templates.TemplateResponse(request, "error.html", {"code": 404, "message": "That page doesn't exist."}, status_code=404)


@app.exception_handler(403)
async def _forbidden(request: Request, exc):
    return templates.TemplateResponse(request, "error.html", {"code": 403, "message": "You don't have access to that."}, status_code=403)
