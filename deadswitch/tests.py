"""
Phase 1 tests — scheduler logic and crypto. Run from deadswitch/:
    python -m pytest tests.py -v
"""
import os

# Set env BEFORE any project imports that read it at load time
from cryptography.fernet import Fernet
os.environ["DEADSWITCH_ENCRYPTION_KEY"] = Fernet.generate_key().decode()
os.environ["SESSION_SECRET_KEY"] = "test-secret"
os.environ["DATABASE_URL"] = "sqlite:///:memory:"

from datetime import datetime, timedelta

import pytest

import scheduler as sched_module
from crypto import decrypt, encrypt
from db import Action, Base, CheckInToken, ExecutionLog, Session, User, engine, init_db


@pytest.fixture(autouse=True)
def fresh_db():
    Base.metadata.create_all(engine)
    yield
    Base.metadata.drop_all(engine)


@pytest.fixture
def db():
    s = Session()
    yield s
    s.close()


# ---------------------------------------------------------------------------
# Crypto
# ---------------------------------------------------------------------------

def test_encrypt_decrypt_roundtrip():
    payload = {"to": "test@example.com", "subject": "hi", "body": "bye"}
    assert decrypt(encrypt(payload)) == payload


def test_encrypt_produces_different_ciphertexts():
    # Fernet uses random IV, so same input → different ciphertext each time
    payload = {"x": 1}
    assert encrypt(payload) != encrypt(payload)


# ---------------------------------------------------------------------------
# Scheduler: warning
# ---------------------------------------------------------------------------

def test_warning_sent_at_80_percent(db, monkeypatch):
    warnings = []
    monkeypatch.setattr(sched_module, "send_warning_email", lambda email, days: warnings.append(email))
    monkeypatch.setattr(sched_module, "send_grace_email", lambda *a, **kw: None)

    # 86% through a 7-day interval (6 days elapsed)
    user = User(
        email="warn@example.com",
        interval_days=7,
        grace_hours=48,
        last_check_in=datetime.utcnow() - timedelta(days=6),
        status="active",
    )
    db.add(user)
    db.commit()

    sched_module.check_users()

    db.expire(user)
    user = db.query(User).filter_by(email="warn@example.com").first()
    assert user.status == "warning_sent"
    assert "warn@example.com" in warnings


def test_warning_not_sent_before_threshold(db, monkeypatch):
    warnings = []
    monkeypatch.setattr(sched_module, "send_warning_email", lambda email, days: warnings.append(email))

    user = User(
        email="early@example.com",
        interval_days=7,
        grace_hours=48,
        last_check_in=datetime.utcnow() - timedelta(days=2),
        status="active",
    )
    db.add(user)
    db.commit()

    sched_module.check_users()

    db.expire(user)
    user = db.query(User).filter_by(email="early@example.com").first()
    assert user.status == "active"
    assert warnings == []


# ---------------------------------------------------------------------------
# Scheduler: grace period
# ---------------------------------------------------------------------------

def test_grace_started_when_deadline_passed(db, monkeypatch):
    monkeypatch.setattr(sched_module, "send_grace_email", lambda *a, **kw: None)
    monkeypatch.setattr(sched_module, "send_warning_email", lambda *a, **kw: None)

    user = User(
        email="overdue@example.com",
        interval_days=7,
        grace_hours=48,
        last_check_in=datetime.utcnow() - timedelta(days=8),
        status="active",
    )
    db.add(user)
    db.commit()

    sched_module.check_users()

    db.expire(user)
    user = db.query(User).filter_by(email="overdue@example.com").first()
    assert user.status == "grace"
    assert user.grace_started_at is not None


def test_grace_not_started_prematurely(db, monkeypatch):
    monkeypatch.setattr(sched_module, "send_grace_email", lambda *a, **kw: None)

    user = User(
        email="ok@example.com",
        interval_days=7,
        grace_hours=48,
        last_check_in=datetime.utcnow() - timedelta(days=5),
        status="active",
    )
    db.add(user)
    db.commit()

    sched_module.check_users()

    db.expire(user)
    user = db.query(User).filter_by(email="ok@example.com").first()
    assert user.status in ("active", "warning_sent")  # never grace


# ---------------------------------------------------------------------------
# Execution
# ---------------------------------------------------------------------------

def test_execute_actions_success(db, monkeypatch):
    executed = []
    monkeypatch.setattr(sched_module, "run_action", lambda t, p: executed.append(t) or "success")
    monkeypatch.setattr(sched_module, "send_execution_receipt", lambda *a, **kw: None)

    user = User(email="exec@example.com", status="grace", grace_started_at=datetime.utcnow())
    db.add(user)
    db.commit()

    action = Action(
        user_id=user.id,
        action_type="send_email",
        encrypted_payload=encrypt({"to": "someone@x.com", "subject": "hi", "body": "bye"}),
        exec_order=0,
        label="Farewell",
    )
    db.add(action)
    db.commit()

    sched_module._execute_user_actions(db, user, datetime.utcnow())

    logs = db.query(ExecutionLog).filter_by(user_id=user.id).all()
    assert len(logs) == 1
    assert logs[0].result == "success"
    assert user.status == "executed"
    assert "send_email" in executed


def test_execute_actions_logs_error_and_continues(db, monkeypatch):
    monkeypatch.setattr(sched_module, "run_action", lambda t, p: (_ for _ in ()).throw(Exception("network down")))
    monkeypatch.setattr(sched_module, "send_execution_receipt", lambda *a, **kw: None)

    user = User(email="fail@example.com", status="grace", grace_started_at=datetime.utcnow())
    db.add(user)
    db.commit()

    for i in range(2):
        db.add(Action(
            user_id=user.id, action_type="webhook",
            encrypted_payload=encrypt({"url": "http://x.com"}),
            exec_order=i, label=f"hook{i}",
        ))
    db.commit()

    sched_module._execute_user_actions(db, user, datetime.utcnow())

    logs = db.query(ExecutionLog).filter_by(user_id=user.id).all()
    assert len(logs) == 2
    assert all(l.result == "error" for l in logs)
    assert user.status == "executed"  # still marks executed, doesn't get stuck


def test_execute_handles_decrypt_failure(db, monkeypatch):
    monkeypatch.setattr(sched_module, "send_execution_receipt", lambda *a, **kw: None)

    user = User(email="corrupt@example.com", status="grace", grace_started_at=datetime.utcnow())
    db.add(user)
    db.commit()

    db.add(Action(
        user_id=user.id, action_type="send_email",
        encrypted_payload="not-valid-ciphertext",
        exec_order=0, label="bad",
    ))
    db.commit()

    sched_module._execute_user_actions(db, user, datetime.utcnow())

    log = db.query(ExecutionLog).filter_by(user_id=user.id).first()
    assert log.result == "error"
    assert "decrypt" in log.detail
    assert user.status == "executed"


# ---------------------------------------------------------------------------
# Check-in token
# ---------------------------------------------------------------------------

def test_make_checkin_token_stored(db):
    user = User(email="token@example.com")
    db.add(user)
    db.commit()

    token = sched_module._make_checkin_token(db, user.id, hours=24)

    stored = db.query(CheckInToken).filter_by(token=token).first()
    assert stored is not None
    assert stored.token_type == "checkin"
    assert stored.used is False
    assert stored.expires_at > datetime.utcnow()
