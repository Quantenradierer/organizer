import hashlib
import hmac
import secrets

# Crockford Base32: no I, L, O, U.
ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
CODE_LENGTH = 10
_ALIASES = str.maketrans({"O": "0", "I": "1", "L": "1"})


def generate_join_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(CODE_LENGTH))


def normalize_join_code(raw: str) -> str | None:
    code = "".join(ch for ch in raw.upper() if ch.isalnum()).translate(_ALIASES)
    if len(code) != CODE_LENGTH or any(ch not in ALPHABET for ch in code):
        return None
    return code


def format_join_code(code: str) -> str:
    return f"{code[:4]}-{code[4:8]}-{code[8:]}"


def hash_secret(secret: str) -> str:
    return hashlib.sha256(secret.encode()).hexdigest()


def secret_matches(secret: str, token_hash: str) -> bool:
    return hmac.compare_digest(hash_secret(secret), token_hash)
