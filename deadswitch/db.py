import os
from datetime import datetime
from sqlalchemy import Boolean, Column, DateTime, Integer, String, Text, create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker

DATABASE_URL = os.environ.get("DATABASE_URL", "sqlite:///./deadswitch.db")

if DATABASE_URL == "sqlite:///:memory:":
    from sqlalchemy.pool import StaticPool
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False}, poolclass=StaticPool)
elif DATABASE_URL.startswith("sqlite"):
    engine = create_engine(DATABASE_URL, connect_args={"check_same_thread": False})
else:
    engine = create_engine(DATABASE_URL)

Session = sessionmaker(bind=engine)


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"
    id = Column(Integer, primary_key=True)
    email = Column(String, unique=True, nullable=False, index=True)
    interval_days = Column(Integer, default=7)
    grace_hours = Column(Integer, default=48)
    last_check_in = Column(DateTime, default=datetime.utcnow)
    # active | warning_sent | grace | executing | executed | paused
    status = Column(String, default="active")
    grace_started_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow)
    tier = Column(String, default="free")  # free | pro


class CheckInToken(Base):
    __tablename__ = "check_in_tokens"
    id = Column(Integer, primary_key=True)
    token = Column(String, unique=True, nullable=False, index=True)
    user_id = Column(Integer, nullable=False)
    token_type = Column(String, default="checkin")  # checkin | auth
    expires_at = Column(DateTime, nullable=False)
    used = Column(Boolean, default=False)


class Action(Base):
    __tablename__ = "actions"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, nullable=False)
    action_type = Column(String, nullable=False)  # send_email | webhook
    encrypted_payload = Column(Text, nullable=False)
    exec_order = Column(Integer, default=0)
    enabled = Column(Boolean, default=True)
    label = Column(String, default="")


class ExecutionLog(Base):
    __tablename__ = "execution_log"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, nullable=False)
    action_id = Column(Integer, nullable=True)
    ran_at = Column(DateTime, default=datetime.utcnow)
    result = Column(String)  # success | error
    detail = Column(Text, default="")


def init_db():
    Base.metadata.create_all(engine)
