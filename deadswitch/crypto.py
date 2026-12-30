import json
import os

from cryptography.fernet import Fernet

_key = os.environ.get("DEADSWITCH_ENCRYPTION_KEY", "")
if not _key:
    raise RuntimeError(
        "DEADSWITCH_ENCRYPTION_KEY not set. "
        "Generate one with: python -c \"from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())\""
    )

_fernet = Fernet(_key.encode() if isinstance(_key, str) else _key)


def encrypt(data: dict) -> str:
    return _fernet.encrypt(json.dumps(data).encode()).decode()


def decrypt(token: str) -> dict:
    return json.loads(_fernet.decrypt(token.encode()))
