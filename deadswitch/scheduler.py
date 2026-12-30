import secrets
from datetime import datetime, timedelta

from actions import run_action
from crypto import decrypt
from db import Action, CheckInToken, ExecutionLog, Session, User
from email_utils import send_execution_receipt, send_grace_email, send_warning_email


def _make_checkin_token(db, user_id: int, hours: int = 72) -> str:
    token = secrets.token_urlsafe(32)
    db.add(CheckInToken(
        token=token,
        user_id=user_id,
        token_type="checkin",
        expires_at=datetime.utcnow() + timedelta(hours=hours),
    ))
    db.commit()
    return token


def check_users() -> None:
    """Runs hourly. Sends warnings, starts grace periods, and triggers execution."""
    db = Session()
    try:
        now = datetime.utcnow()
        users = db.query(User).filter(User.status.in_(["active", "warning_sent", "grace"])).all()

        for user in users:
            if user.status == "grace":
                grace_expires = user.grace_started_at + timedelta(hours=user.grace_hours)
                if now >= grace_expires:
                    _execute_user_actions(db, user, now)
                continue

            deadline = user.last_check_in + timedelta(days=user.interval_days)
            warning_at = user.last_check_in + timedelta(days=int(user.interval_days * 0.8))

            if now >= deadline:
                token = _make_checkin_token(db, user.id, hours=user.grace_hours + 24)
                try:
                    send_grace_email(user.email, token, user.grace_hours)
                except Exception:
                    pass
                user.status = "grace"
                user.grace_started_at = now
                db.commit()

            elif now >= warning_at and user.status == "active":
                days_left = max(1, (deadline - now).days)
                try:
                    send_warning_email(user.email, days_left)
                except Exception:
                    pass
                user.status = "warning_sent"
                db.commit()
    finally:
        db.close()


def _execute_user_actions(db, user: User, now: datetime) -> None:
    user.status = "executing"
    db.commit()

    actions = (
        db.query(Action)
        .filter_by(user_id=user.id, enabled=True)
        .order_by(Action.exec_order)
        .all()
    )

    results = []
    for action in actions:
        try:
            payload = decrypt(action.encrypted_payload)
        except Exception as exc:
            db.add(ExecutionLog(
                user_id=user.id, action_id=action.id,
                result="error", detail=f"decrypt failed: {exc}",
            ))
            results.append({"label": action.label or action.action_type, "result": "error: decrypt failed"})
            db.commit()
            continue

        try:
            run_action(action.action_type, payload)
            db.add(ExecutionLog(user_id=user.id, action_id=action.id, result="success", detail=""))
            results.append({"label": action.label or action.action_type, "result": "success"})
        except Exception as exc:
            db.add(ExecutionLog(user_id=user.id, action_id=action.id, result="error", detail=str(exc)))
            results.append({"label": action.label or action.action_type, "result": f"error: {exc}"})
        db.commit()

    user.status = "executed"
    db.commit()

    try:
        send_execution_receipt(user.email, results)
    except Exception:
        pass
