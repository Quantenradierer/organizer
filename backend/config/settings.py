import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def env_bool(name: str, default: bool = False) -> bool:
    return os.environ.get(name, str(default)).lower() in {"1", "true", "yes"}


DEBUG = env_bool("ORGANIZER_DEBUG", default=False)
SECRET_KEY = os.environ.get("ORGANIZER_SECRET_KEY", "dev-insecure-key" if DEBUG else "")
if not SECRET_KEY:
    raise RuntimeError("ORGANIZER_SECRET_KEY must be set when ORGANIZER_DEBUG is off")

ALLOWED_HOSTS = os.environ.get("ORGANIZER_ALLOWED_HOSTS", "*" if DEBUG else "localhost").split(",")
CSRF_TRUSTED_ORIGINS = [o for o in os.environ.get("ORGANIZER_TRUSTED_ORIGINS", "").split(",") if o]

DATA_DIR = Path(os.environ.get("ORGANIZER_DATA_DIR", BASE_DIR / "data"))
DATA_DIR.mkdir(parents=True, exist_ok=True)
MEDIA_ROOT = DATA_DIR / "media"
FRONTEND_DIST = Path(os.environ.get("ORGANIZER_FRONTEND_DIST", BASE_DIR.parent / "frontend" / "dist"))

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "ninja",
    "core",
    "shopping",
    "receipts",
]

MIDDLEWARE = [
    "django.middleware.security.SecurityMiddleware",
    "django.middleware.common.CommonMiddleware",
]

ROOT_URLCONF = "config.urls"
ASGI_APPLICATION = "config.asgi.application"
TEMPLATES: list = []

DATABASES = {
    "default": {
        "ENGINE": "django.db.backends.sqlite3",
        "NAME": DATA_DIR / "db.sqlite3",
        "OPTIONS": {
            "transaction_mode": "IMMEDIATE",
            "timeout": 10,
            "init_command": ("PRAGMA journal_mode=WAL;PRAGMA synchronous=NORMAL;PRAGMA foreign_keys=ON;"),
        },
    }
}

CACHES = {"default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"}}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"
USE_TZ = True
TIME_ZONE = "UTC"
USE_I18N = False

# Uploads go through request.body (receipt files up to 10 MB).
DATA_UPLOAD_MAX_MEMORY_SIZE = 11 * 1024 * 1024

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_CONTENT_TYPE_NOSNIFF = True

NINJA_NUM_PROXIES = int(os.environ.get("ORGANIZER_NUM_PROXIES", "0"))

# Receipt extraction (docs/adr/0002-receipt-extraction.md). Off without an API key.
OPENAI_API_KEY = os.environ.get("ORGANIZER_OPENAI_API_KEY", "")
OPENAI_MODEL = os.environ.get("ORGANIZER_OPENAI_MODEL", "gpt-6-luna")

# Quotas / limits (hardening as if public).
ORGANIZER = {
    "MAX_GROUPS_CREATED_PER_DEVICE": 50,
    "MAX_MEMBERSHIPS_PER_DEVICE": 50,
    "MAX_MEMBERS_PER_GROUP": 100,
    "MAX_OPEN_ITEMS_PER_GROUP": 500,
    "MAX_RECEIPT_FILES_PER_GROUP": 5000,
    "MAX_FILE_SIZE": 10 * 1024 * 1024,
    "MAX_THUMB_SIZE": 200 * 1024,
    "MAX_LINES_PER_RECEIPT": 300,
    "MAX_EXTRACTIONS_PER_GROUP_PER_DAY": 100,
    "MAX_CATEGORIES_PER_GROUP": 50,
    "MAX_SHOPPING_CATEGORIES_PER_GROUP": 50,
    "MAX_LABELS_PER_GROUP": 5000,
    "MAX_OPS_PER_PUSH": 500,
    "MAX_CHANGES_PER_PULL": 2000,
    "REGISTER_RATE": "10/h",
    "JOIN_RATE": "5/m",
}

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "handlers": {"console": {"class": "logging.StreamHandler"}},
    "root": {"handlers": ["console"], "level": "INFO"},
}
