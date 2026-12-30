import os
import smtplib
from email.message import EmailMessage

SMTP_HOST = os.environ.get("SMTP_HOST", "localhost")
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587"))
SMTP_USER = os.environ.get("SMTP_USER", "")
SMTP_PASS = os.environ.get("SMTP_PASS", "")
SMTP_FROM = os.environ.get("SMTP_FROM", "noreply@deadswitch.app")
BASE_URL = os.environ.get("BASE_URL", "http://localhost:8000")


def send_email(to: str, subject: str, body: str) -> None:
    msg = EmailMessage()
    msg["From"] = SMTP_FROM
    msg["To"] = to
    msg["Subject"] = subject
    msg.set_content(body)
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT) as s:
        if SMTP_USER:
            s.starttls()
            s.login(SMTP_USER, SMTP_PASS)
        s.send_message(msg)


def send_magic_link(email: str, token: str) -> None:
    url = f"{BASE_URL}/verify/{token}"
    send_email(
        to=email,
        subject="Sign in to Dead Man's Switch",
        body=f"Click to sign in (expires in 15 minutes):\n\n{url}",
    )


def send_warning_email(email: str, days_remaining: int) -> None:
    send_email(
        to=email,
        subject=f"Check in soon — {days_remaining} days remaining",
        body=(
            f"Your dead man's switch will activate in {days_remaining} days.\n\n"
            f"Sign in to check in: {BASE_URL}\n\n"
            "If you didn't set this up, ignore this email."
        ),
    )


def send_grace_email(email: str, token: str, grace_hours: int) -> None:
    url = f"{BASE_URL}/checkin/{token}"
    send_email(
        to=email,
        subject="FINAL WARNING — Actions execute in 48 hours",
        body=(
            f"Your check-in deadline has passed.\n\n"
            f"Your pre-configured actions will execute in {grace_hours} hours.\n\n"
            f"Click to cancel and check in:\n\n{url}"
        ),
    )


def send_execution_receipt(email: str, results: list) -> None:
    lines = ["Your dead man's switch has executed.", "", "Actions run:"]
    for r in results:
        lines.append(f"  {r['label']}: {r['result']}")
    send_email(
        to=email,
        subject="Your dead man's switch has executed",
        body="\n".join(lines),
    )
