"""
Django settings for the Virtual Cinema identity service.

Identity owns exactly one domain: who a person is, whether they proved it, and
the tokens that say so. It does not know about films, tickets or parties.
"""

from __future__ import annotations

import os
from pathlib import Path
from urllib.parse import unquote, urlparse

import dotenv

# services/identity/config/settings.py -> repo root is three levels up.
BASE_DIR = Path(__file__).resolve().parent.parent
REPO_ROOT = BASE_DIR.parent.parent

dotenv.load_dotenv(REPO_ROOT / ".env")


def env(name: str, default: str = "") -> str:
    return os.environ.get(name, default).strip()


def env_bool(name: str, default: bool = False) -> bool:
    raw = env(name, "").lower()
    if raw in {"1", "true", "yes", "on"}:
        return True
    if raw in {"0", "false", "no", "off"}:
        return False
    return default


def env_int(name: str, default: int) -> int:
    try:
        return int(env(name, str(default)))
    except ValueError:
        return default


APP_ENV = env("APP_ENV", "development")
DEBUG = APP_ENV != "production"

# Multiplies every per-IP rate limit. Kept at 1 in production; local runs raise
# it so repeated smoke suites and fast manual testing do not lock an address
# out of its own development server.
RATE_LIMIT_SCALE = max(1, env_int("RATE_LIMIT_SCALE", 1))

SECRET_KEY = env("DJANGO_SECRET_KEY", "dev-only-insecure-secret-key")
if not DEBUG and SECRET_KEY.startswith("dev-only"):
    raise RuntimeError("DJANGO_SECRET_KEY must be set in production")

ALLOWED_HOSTS = [
    host.strip()
    for host in env("ALLOWED_HOSTS", "localhost,127.0.0.1,[::1],.vercel.app").split(",")
    if host.strip()
]

# --- applications ------------------------------------------------------------

INSTALLED_APPS = [
    "django.contrib.contenttypes",
    "django.contrib.auth",          # password hashers + AnonymousUser only
    "rest_framework",
    "accounts",
]

# The schema is owned by db/postgres/migrations and applied by a shared runner,
# not by Django. Keeping Django's migrations off avoids two sources of truth.
MIGRATION_MODULES = {"contenttypes": None, "auth": None, "accounts": None}

MIDDLEWARE = [
    "accounts.middleware.RequestContextMiddleware",
    "accounts.middleware.CorsMiddleware",
    "django.middleware.security.SecurityMiddleware",
    "accounts.middleware.JsonErrorMiddleware",
]

ROOT_URLCONF = "config.urls"
WSGI_APPLICATION = "config.wsgi.application"
ASGI_APPLICATION = "config.asgi.application"

TEMPLATES = [
    {
        "BACKEND": "django.template.backends.django.DjangoTemplates",
        "DIRS": [BASE_DIR / "templates"],
        "APP_DIRS": True,
        "OPTIONS": {"context_processors": []},
    }
]

# --- database ----------------------------------------------------------------


def database_config() -> dict:
    url = env("DATABASE_URL", "postgresql://vc_app:vc_app@127.0.0.1:55432/virtualcinema")
    parsed = urlparse(url)
    if parsed.scheme not in {"postgres", "postgresql"}:
        raise RuntimeError(f"unsupported DATABASE_URL scheme: {parsed.scheme}")
    return {
        "ENGINE": "django.db.backends.postgresql",
        "NAME": unquote(parsed.path.lstrip("/")) or "virtualcinema",
        "USER": unquote(parsed.username or "vc_app"),
        "PASSWORD": unquote(parsed.password or ""),
        "HOST": parsed.hostname or "127.0.0.1",
        "PORT": str(parsed.port or 5432),
        "CONN_MAX_AGE": env_int("DB_CONN_MAX_AGE", 60),
        "OPTIONS": {"connect_timeout": 5},
    }


DATABASES = {"default": database_config()}

DEFAULT_AUTO_FIELD = "django.db.models.BigAutoField"

# --- edge layer (Turso / Hrana) ---------------------------------------------

TURSO_URL = env("TURSO_URL", "http://127.0.0.1:8088").rstrip("/")
TURSO_AUTH_TOKEN = env("TURSO_AUTH_TOKEN", "")

# --- JWT ---------------------------------------------------------------------

JWT_ISSUER = env("JWT_ISSUER", "virtualcinema.identity")
JWT_AUDIENCE = env("JWT_AUDIENCE", "virtualcinema")
JWT_PRIVATE_KEY_PATH = REPO_ROOT / env("JWT_PRIVATE_KEY_PATH", ".data/keys/jwt_private.pem")
JWT_PUBLIC_KEY_PATH = REPO_ROOT / env("JWT_PUBLIC_KEY_PATH", ".data/keys/jwt_public.pem")
ACCESS_TOKEN_TTL = env_int("ACCESS_TOKEN_TTL", 900)
REFRESH_TOKEN_TTL = env_int("REFRESH_TOKEN_TTL", 2_592_000)

# --- email -------------------------------------------------------------------


def email_config() -> dict:
    host_user = env("EMAIL_HOST_USER")
    host_password = env("EMAIL_HOST_PASSWORD")
    use_smtp = bool(host_user and host_password)

    if not use_smtp:
        # Development without credentials: print messages to the console so the
        # signup -> verify flow still works end to end.
        return {"EMAIL_BACKEND": "django.core.mail.backends.console.EmailBackend"}

    return {
        "EMAIL_BACKEND": "django.core.mail.backends.smtp.EmailBackend",
        "EMAIL_HOST": env("EMAIL_HOST", "smtp.gmail.com"),
        "EMAIL_PORT": env_int("EMAIL_PORT", 587),
        "EMAIL_USE_TLS": env_bool("EMAIL_USE_TLS", True),
        "EMAIL_USE_SSL": env_bool("EMAIL_USE_SSL", False),
        "EMAIL_HOST_USER": host_user,
        "EMAIL_HOST_PASSWORD": host_password,
        "EMAIL_TIMEOUT": env_int("EMAIL_TIMEOUT", 15),
    }


globals().update(email_config())

DEFAULT_FROM_EMAIL = env("DEFAULT_FROM_EMAIL", "Virtual Cinema <no-reply@virtualcinema.app>")
SERVER_EMAIL = DEFAULT_FROM_EMAIL

# --- product urls ------------------------------------------------------------

FRONTEND_URL = env("FRONTEND_URL", "http://localhost:5173").rstrip("/")
WATCH_PARTY_URL = env("WATCH_PARTY_URL", "http://localhost:5174").rstrip("/")

# Development affordance: return verification codes in the API response so the
# flow is driveable without a mailbox. Hard-disabled in production.
# Codes are only echoed in API responses when explicitly allowed: a DEBUG
# convenience, or a demo deployment without SMTP (ALLOW_DEV_CODES=true).
# Never enable it on a real deployment.
DEV_EXPOSE_CODES = env_bool("ALLOW_DEV_CODES", False) or (env_bool("DEV_EXPOSE_CODES", DEBUG) and DEBUG)

# --- cors --------------------------------------------------------------------

CORS_ALLOWED_ORIGINS = [
    origin.strip()
    for origin in env(
        "CORS_ALLOWED_ORIGINS",
        "http://localhost:5173,http://localhost:5174,http://localhost:5175",
    ).split(",")
    if origin.strip()
]
CORS_ALLOW_CREDENTIALS = False
CORS_ALLOWED_HEADERS = "authorization,content-type,idempotency-key,x-request-id,x-client"
CORS_MAX_AGE = 600

# --- security ----------------------------------------------------------------

SECURE_CONTENT_TYPE_NOSNIFF = True
SECURE_REFERRER_POLICY = "strict-origin-when-cross-origin"
X_FRAME_OPTIONS = "DENY"
SESSION_COOKIE_SECURE = not DEBUG
CSRF_COOKIE_SECURE = not DEBUG
SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
if not DEBUG:
    SECURE_SSL_REDIRECT = env_bool("SECURE_SSL_REDIRECT", True)
    SECURE_HSTS_SECONDS = env_int("SECURE_HSTS_SECONDS", 31_536_000)
    SECURE_HSTS_INCLUDE_SUBDOMAINS = True
    SECURE_HSTS_PRELOAD = True
else:
    SECURE_SSL_REDIRECT = False
    SECURE_HSTS_SECONDS = 0

# --- rest framework ----------------------------------------------------------

REST_FRAMEWORK = {
    "DEFAULT_AUTHENTICATION_CLASSES": ["accounts.authentication.JwtAuthentication"],
    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.AllowAny"],
    "DEFAULT_RENDERER_CLASSES": ["rest_framework.renderers.JSONRenderer"],
    "EXCEPTION_HANDLER": "accounts.exceptions.api_exception_handler",
    "UNAUTHENTICATED_USER": None,
    "DEFAULT_THROTTLE_CLASSES": [],
    "TEST_REQUEST_DEFAULT_FORMAT": "json",
}

# --- logging -----------------------------------------------------------------

LOG_LEVEL = env("LOG_LEVEL", "INFO").upper()

LOGGING = {
    "version": 1,
    "disable_existing_loggers": False,
    "formatters": {
        "plain": {"format": "%(asctime)s %(levelname)-7s %(name)s :: %(message)s"},
    },
    "handlers": {
        "console": {"class": "logging.StreamHandler", "formatter": "plain"},
    },
    "root": {"handlers": ["console"], "level": LOG_LEVEL},
    "loggers": {
        "django.request": {"handlers": ["console"], "level": "WARNING", "propagate": False},
        "accounts": {"handlers": ["console"], "level": LOG_LEVEL, "propagate": False},
    },
}

# --- testing -----------------------------------------------------------------

TEST_RUNNER = "django.test.runner.DiscoverRunner"
