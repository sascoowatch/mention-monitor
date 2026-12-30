import os
import secrets
from contextlib import asynccontextmanager
from datetime import datetime, timedelta

from apscheduler.schedulers.background import BackgroundScheduler
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.templating import Jinja2Templates
from jose import JWTError, jwt

from db import Action, CheckInToken, ExecutionLog, Session, User, init_db
from crypto import encrypt, decrypt
from email_utils import BASE_URL, send_email
from scheduler import check_users

SECRET_KEY = os.environ.get("SESSION_SECRET_KEY", secrets.token_hex(32))
ALGORITHM = "HS256"
TEMPLATES_DIR = os.path.join(os.path.dirname(__file__), "templates")

_scheduler = BackgroundScheduler()
templates = Jinja2Templates(directory=TEMPLATES_DIR)


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    _scheduler.add_job(check_users, "interval", hours=1, id="check_users")
    _scheduler.start()
    yield
    _scheduler.shutdown()


app = FastAPI(lifespan=lifespan)


# ---------------------------------------------------------------------------
# Auth helpers
# ---------------------------------------------------------------------------

def _make_session(user_id: int) -> str:
    return jwt.encode(
        {"user_id": user_id, "exp": datetime.utcnow() + timedelta(days=30)},
        SECRET_KEY, algorithm=ALGORITHM,
    )


def _current_user(request: Request):
    token = request.cookies.get("session")
    if not token:
        return None
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except JWTError:
        return None
    db = Session()
    try:
        return db.query(User).filter_by(id=payload["user_id"]).first()
    finally:
        db.close()


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------

@app.get("/", response_class=HTMLResponse)
def index(request: Request):
    if _current_user(request):
        return RedirectResponse("/dashboard")
    return templates.TemplateResponse("index.html", {"request": request})


@app.post("/signup")
async def signup(request: Request):
    form = await request.form()
    email = str(form.get("email", "")).lower().strip()
    if not email:
        return HTMLResponse("<p>Email required. <a href='/'>Back</a></p>", status_code=400)

    db = Session()
    try:
        user = db.query(User).filter_by(email=email).first()
        if not user:
            user = User(email=email)
            db.add(user)
            db.commit()
            db.refresh(user)

        token = secrets.token_urlsafe(32)
        db.add(CheckInToken(
            token=token,
            user_id=user.id,
            token_type="auth",
            expires_at=datetime.utcnow() + timedelta(minutes=15),
        ))
        db.commit()

        link = f"{BASE_URL}/verify/{token}"
        try:
            send_email(to=email, subject="Sign in to Dead Man's Switch", body=f"Sign-in link (15 min):\n\n{link}")
        except Exception:
            # Dev fallback: print link so the app is usable without SMTP configured
            print(f"\n[dev] magic link: {link}\n", flush=True)

        return HTMLResponse(
            "<p>Check your email for a sign-in link.</p>"
            "<p><small>(No SMTP configured? The link is in the server console.)</small></p>"
            "<p><a href='/'>Back</a></p>"
        )
    finally:
        db.close()


@app.get("/verify/{token}")
def verify(token: str):
    db = Session()
    try:
        tok = db.query(CheckInToken).filter_by(token=token, token_type="auth", used=False).first()
        if not tok or tok.expires_at < datetime.utcnow():
            return HTMLResponse("<p>Link expired or invalid. <a href='/'>Try again</a></p>", status_code=400)
        tok.used = True
        db.commit()
        resp = RedirectResponse("/dashboard", status_code=302)
        resp.set_cookie("session", _make_session(tok.user_id), httponly=True, samesite="lax", max_age=30 * 86400)
        return resp
    finally:
        db.close()


@app.get("/checkin/{token}")
def checkin_via_link(token: str):
    db = Session()
    try:
        tok = db.query(CheckInToken).filter_by(token=token, token_type="checkin", used=False).first()
        if not tok or tok.expires_at < datetime.utcnow():
            return HTMLResponse("<p>Link expired. <a href='/'>Sign in to check in manually</a></p>", status_code=400)

        user = db.query(User).filter_by(id=tok.user_id).first()
        if not user:
            return HTMLResponse("<p>Account not found.</p>", status_code=404)

        tok.used = True
        user.last_check_in = datetime.utcnow()
        user.grace_started_at = None
        if user.status in ("warning_sent", "grace"):
            user.status = "active"
        db.commit()

        resp = HTMLResponse("<p>Checked in. <a href='/dashboard'>Dashboard</a></p>")
        resp.set_cookie("session", _make_session(user.id), httponly=True, samesite="lax", max_age=30 * 86400)
        return resp
    finally:
        db.close()


@app.get("/dashboard", response_class=HTMLResponse)
def dashboard(request: Request):
    user = _current_user(request)
    if not user:
        return RedirectResponse("/")

    db = Session()
    try:
        user = db.query(User).filter_by(id=user.id).first()
        actions = db.query(Action).filter_by(user_id=user.id).order_by(Action.exec_order).all()
        logs = (
            db.query(ExecutionLog)
            .filter_by(user_id=user.id)
            .order_by(ExecutionLog.ran_at.desc())
            .limit(20)
            .all()
        )
        deadline = user.last_check_in + timedelta(days=user.interval_days)
        days_until = max(0, (deadline - datetime.utcnow()).days)
        return templates.TemplateResponse("dashboard.html", {
            "request": request,
            "user": user,
            "actions": actions,
            "logs": logs,
            "deadline": deadline,
            "days_until": days_until,
            "action_limit_reached": user.tier == "free" and len(actions) >= 1,
        })
    finally:
        db.close()


@app.post("/checkin")
def checkin_from_dashboard(request: Request):
    user = _current_user(request)
    if not user:
        return RedirectResponse("/")
    db = Session()
    try:
        user = db.query(User).filter_by(id=user.id).first()
        user.last_check_in = datetime.utcnow()
        user.grace_started_at = None
        if user.status in ("warning_sent", "grace"):
            user.status = "active"
        db.commit()
        return RedirectResponse("/dashboard", status_code=302)
    finally:
        db.close()


@app.post("/actions")
async def create_action(request: Request):
    user = _current_user(request)
    if not user:
        return RedirectResponse("/")

    db = Session()
    try:
        user = db.query(User).filter_by(id=user.id).first()
        if user.tier == "free" and db.query(Action).filter_by(user_id=user.id).count() >= 1:
            return HTMLResponse(
                "<p>Free tier: 1 action max. <a href='/dashboard'>Back</a></p>", status_code=403
            )

        form = await request.form()
        label = str(form.get("label", "")).strip()
        action_type = str(form.get("action_type", ""))

        if action_type == "send_email":
            to_email = str(form.get("to_email", "")).strip()
            if not to_email:
                return HTMLResponse("<p>Recipient email required. <a href='/dashboard'>Back</a></p>", status_code=400)
            payload = {
                "to": to_email,
                "subject": str(form.get("subject", "A message for you")).strip(),
                "body": str(form.get("body", "")),
            }
        elif action_type == "webhook":
            url = str(form.get("webhook_url", "")).strip()
            if not url.startswith(("http://", "https://")):
                return HTMLResponse("<p>Valid URL required. <a href='/dashboard'>Back</a></p>", status_code=400)
            payload = {"url": url}
        else:
            return HTMLResponse("<p>Unknown action type. <a href='/dashboard'>Back</a></p>", status_code=400)

        exec_order = db.query(Action).filter_by(user_id=user.id).count()
        db.add(Action(
            user_id=user.id,
            action_type=action_type,
            encrypted_payload=encrypt(payload),
            exec_order=exec_order,
            label=label or action_type,
        ))
        db.commit()
        return RedirectResponse("/dashboard", status_code=302)
    finally:
        db.close()


@app.post("/actions/{action_id}/delete")
def delete_action(action_id: int, request: Request):
    user = _current_user(request)
    if not user:
        return RedirectResponse("/")
    db = Session()
    try:
        action = db.query(Action).filter_by(id=action_id, user_id=user.id).first()
        if action:
            db.delete(action)
            db.commit()
        return RedirectResponse("/dashboard", status_code=302)
    finally:
        db.close()


@app.post("/settings")
async def update_settings(request: Request):
    user = _current_user(request)
    if not user:
        return RedirectResponse("/")
    form = await request.form()
    db = Session()
    try:
        user = db.query(User).filter_by(id=user.id).first()
        try:
            days = int(form.get("interval_days", 7))
        except (TypeError, ValueError):
            days = 7
        user.interval_days = max(1, min(365, days))
        db.commit()
        return RedirectResponse("/dashboard", status_code=302)
    finally:
        db.close()


@app.get("/signout")
def signout():
    resp = RedirectResponse("/")
    resp.delete_cookie("session")
    return resp
