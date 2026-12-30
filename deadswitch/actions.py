import httpx

from email_utils import send_email


def run_action(action_type: str, payload: dict) -> str:
    """Execute one action. Returns 'success' or raises on failure."""
    if action_type == "send_email":
        send_email(
            to=payload["to"],
            subject=payload.get("subject", "A message for you"),
            body=payload.get("body", ""),
        )
        return "success"

    elif action_type == "webhook":
        # shortcut: no SSRF protection; restrict to public hosts before exposing to untrusted users
        resp = httpx.post(
            payload["url"],
            json=payload.get("data", {"triggered": True}),
            headers=payload.get("headers", {}),
            timeout=30,
        )
        resp.raise_for_status()
        return "success"

    else:
        raise ValueError(f"Unknown action type: {action_type!r}")
