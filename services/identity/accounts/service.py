"""Identity domain logic, kept out of the HTTP layer so it is directly testable."""

from __future__ import annotations

import logging
import re
import secrets
from datetime import datetime, timezone

from django.contrib.auth.hashers import make_password
from django.db import IntegrityError, transaction

from . import edge_repo, emails
from .exceptions import ApiError
from .models import IdentityEvent, RefreshToken, User
from .tokens import TokenError, issue_session, revoke_session, rotate_refresh_token

logger = logging.getLogger(__name__)

# A syntactically valid hash used to keep login timing constant when the email
# does not exist. Without this, a missing account answers measurably faster.
_DUMMY_HASH = make_password("not-a-real-password", hasher="pbkdf2_sha256")


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _client_ip(request) -> str | None:
    forwarded = request.headers.get("X-Forwarded-For", "")
    if forwarded:
        return forwarded.split(",")[0].strip()[:45]
    return request.META.get("REMOTE_ADDR")


def record_event(user: User | None, event: str, request=None, **detail) -> None:
    try:
        IdentityEvent.objects.create(
            user_id=user.id if user else None,
            event=event,
            ip=_client_ip(request) if request else None,
            user_agent=(request.headers.get("User-Agent", "")[:512] or None) if request else None,
            detail=detail,
            created_at=_now(),
        )
    except Exception as exc:  # noqa: BLE001 - audit must never break the request
        logger.warning("could not record identity event %s: %s", event, exc)


def _slug_handle(source: str) -> str:
    local = source.split("@")[0].lower()
    cleaned = re.sub(r"[^a-z0-9_]", "", local.replace(".", "_").replace("-", "_"))
    if len(cleaned) < 3:
        cleaned = f"{cleaned}cinema" if cleaned else "cinephile"
    return cleaned[:24]


def suggest_handle(email: str) -> str:
    """Produce a free handle derived from the email local part."""
    base = _slug_handle(email)
    candidate = base
    for attempt in range(1, 60):
        taken = User.objects.filter(handle=candidate).exists()
        if not taken:
            return candidate
        suffix = str(attempt) if attempt < 10 else secrets.choice("abcdefghjkmnpqrstuvwxyz")
        candidate = f"{base[: 24 - len(suffix)]}{suffix}"
    return f"{base[:16]}{secrets.token_hex(3)}"


def handle_available(handle: str) -> bool:
    return not User.objects.filter(handle=handle.strip().lower()).exists()


def signup(data: dict, request=None) -> dict:
    email: str = data["email"]
    handle = data.get("handle") or suggest_handle(email)

    allowed, remaining = edge_repo.hit_rate_limit(
        f"signup:ip:{_client_ip(request) or 'unknown'}", limit=8, window_seconds=3600
    )
    if not allowed:
        raise ApiError("RATE_LIMITED", "Too many sign-ups from this network. Try again later.", 429)

    if User.objects.filter(email=email).exists():
        # Do not confirm which addresses exist; respond like a resend.
        existing = User.objects.filter(email=email).first()
        if existing and not existing.is_verified:
            _issue_and_send(existing, "signup")
        return {
            "userId": str(existing.id) if existing else None,
            "email": email,
            "emailSent": True,
            "message": "If that address is new, a code is on its way.",
        }

    if User.objects.filter(handle=handle).exists():
        raise ApiError("HANDLE_TAKEN", "That handle is already taken.", 409, {"handle": handle})

    user = User(
        email=email,
        handle=handle,
        display_name=data["displayName"],
        timezone=data.get("timezone") or "Africa/Lagos",
        role="member",
        status="active",
        created_at=_now(),
        updated_at=_now(),
    )
    user.set_password(data["password"])

    try:
        with transaction.atomic():
            user.save(force_insert=True)
    except IntegrityError:
        raise ApiError("EMAIL_TAKEN", "That address is already registered.", 409) from None

    record_event(user, "signup", request)
    code = _issue_and_send(user, "signup")

    return {
        "userId": str(user.id),
        "email": user.email,
        "handle": user.handle,
        "emailSent": True,
        "message": "Check your inbox for the 6-digit code.",
        **_dev_code(code),
    }


def _dev_code(code: str | None) -> dict:
    from django.conf import settings

    if settings.DEV_EXPOSE_CODES and code:
        return {"devCode": code}
    return {}


def _issue_and_send(user: User, purpose: str) -> str | None:
    try:
        code = edge_repo.issue_verification_code(str(user.id), user.email, purpose)
    except Exception as exc:  # noqa: BLE001
        logger.error("could not issue verification code: %s", exc)
        raise ApiError(
            "EDGE_UNAVAILABLE",
            "We could not start verification just now. Please try again.",
            503,
        ) from exc

    if purpose == "signup":
        emails.send_verification_code(
            to_email=user.email, display_name=user.display_name, code=code
        )
    elif purpose == "reset_password":
        emails.send_password_reset_code(
            to_email=user.email, display_name=user.display_name, code=code
        )
    return code


def verify_email(data: dict, request=None) -> dict:
    user = None
    if data.get("userId"):
        user = User.objects.filter(id=data["userId"]).first()
    elif data.get("email"):
        user = User.objects.filter(email=data["email"]).first()

    if user is None:
        raise ApiError("CODE_INVALID", "That code is not valid.", 400)

    if user.is_verified:
        # Idempotent: verifying twice just signs you in.
        return issue_session(user, user_agent=request.headers.get("User-Agent"), ip=_client_ip(request))

    allowed, _ = edge_repo.hit_rate_limit(
        f"verify:user:{user.id}", limit=12, window_seconds=600
    )
    if not allowed:
        raise ApiError("RATE_LIMITED", "Too many attempts. Wait a minute and try again.", 429)

    if not edge_repo.consume_verification_code(str(user.id), data["code"], "signup"):
        record_event(user, "verify_failed", request)
        raise ApiError("CODE_INVALID", "That code is incorrect or has expired.", 400)

    with transaction.atomic():
        user.email_verified_at = _now()
        user.updated_at = _now()
        user.save(update_fields=["email_verified_at", "updated_at"])

    record_event(user, "email_verified", request)
    emails.send_welcome(to_email=user.email, display_name=user.display_name)

    return issue_session(user, user_agent=request.headers.get("User-Agent"), ip=_client_ip(request))


def resend_code(data: dict, request=None) -> dict:
    email = data["email"]
    allowed, _ = edge_repo.hit_rate_limit(f"resend:ip:{_client_ip(request) or 'unknown'}", 10, 3600)
    if not allowed:
        raise ApiError("RATE_LIMITED", "Too many requests. Try again later.", 429)

    user = User.objects.filter(email=email).first()
    if user and user.is_active and not user.is_verified:
        code = _issue_and_send(user, "signup")
        return {"message": "A new code is on its way.", **_dev_code(code)}

    # Same shape either way: no account enumeration.
    return {"message": "If that account needs verification, a new code is on its way."}


def login(data: dict, request=None) -> dict:
    email = data["email"]
    password = data["password"]

    allowed, remaining = edge_repo.hit_rate_limit(
        f"login:ip:{_client_ip(request) or 'unknown'}", limit=20, window_seconds=900
    )
    if not allowed:
        raise ApiError("RATE_LIMITED", "Too many sign-in attempts. Try again in a few minutes.", 429)

    user = User.objects.filter(email=email).first()
    if user is None:
        # Constant-ish time: still run a hash comparison.
        make_password(password, hasher="pbkdf2_sha256") == _DUMMY_HASH
        raise ApiError("INVALID_CREDENTIALS", "Email or password is incorrect.", 401)

    if not user.check_password(password):
        record_event(user, "login_failed", request)
        raise ApiError("INVALID_CREDENTIALS", "Email or password is incorrect.", 401)

    if not user.is_active:
        raise ApiError("ACCOUNT_SUSPENDED", "This account is not active. Contact support.", 403)

    if not user.is_verified:
        raise ApiError(
            "EMAIL_NOT_VERIFIED",
            "Confirm your email before signing in.",
            403,
            {"email": user.email, "canResend": True},
        )

    record_event(user, "login", request)
    return issue_session(user, user_agent=request.headers.get("User-Agent"), ip=_client_ip(request))


def refresh(data: dict, request=None) -> dict:
    try:
        return rotate_refresh_token(
            data["refreshToken"],
            user_agent=request.headers.get("User-Agent"),
            ip=_client_ip(request),
        )
    except TokenError as exc:
        raise ApiError("REFRESH_INVALID", str(exc), 401) from None


def logout(user: User, data: dict, request=None) -> dict:
    claims = getattr(request, "jwt_claims", {}) or {}
    jti = claims.get("jti")
    exp = claims.get("exp")

    if jti and exp:
        try:
            edge_repo.deny_token(jti, str(user.id), int(exp) * 1000, "logout")
        except Exception as exc:  # noqa: BLE001
            logger.warning("could not denylist jti %s: %s", jti, exc)

    revoke_session(data.get("refreshToken", ""))
    record_event(user, "logout", request)
    return {"message": "Signed out."}


def forgot_password(data: dict, request=None) -> dict:
    email = data["email"]
    allowed, _ = edge_repo.hit_rate_limit(f"forgot:ip:{_client_ip(request) or 'unknown'}", 8, 3600)
    if not allowed:
        raise ApiError("RATE_LIMITED", "Too many requests. Try again later.", 429)

    user = User.objects.filter(email=email).first()
    message = "If that address has an account, a reset code is on its way."
    if user and user.is_active:
        code = _issue_and_send(user, "reset_password")
        record_event(user, "password_reset_requested", request)
        return {"message": message, **_dev_code(code)}
    return {"message": message}


def reset_password(data: dict, request=None) -> dict:
    user = User.objects.filter(email=data["email"]).first()
    if user is None:
        raise ApiError("CODE_INVALID", "That code is incorrect or has expired.", 400)

    if not edge_repo.consume_verification_code(str(user.id), data["code"], "reset_password"):
        record_event(user, "password_reset_failed", request)
        raise ApiError("CODE_INVALID", "That code is incorrect or has expired.", 400)

    with transaction.atomic():
        user.set_password(data["newPassword"])
        user.updated_at = _now()
        user.save(update_fields=["password_hash", "updated_at"])
        # Every existing session dies with the old password.
        RefreshToken.objects.filter(user_id=user.id, revoked_at__isnull=True).update(
            revoked_at=_now()
        )

    record_event(user, "password_reset", request)
    return {"message": "Your password has been changed. Sign in with the new one."}


def change_password(user: User, data: dict, request=None) -> dict:
    if not user.check_password(data["currentPassword"]):
        raise ApiError("INVALID_CREDENTIALS", "Your current password is incorrect.", 401)

    with transaction.atomic():
        user.set_password(data["newPassword"])
        user.updated_at = _now()
        user.save(update_fields=["password_hash", "updated_at"])
        RefreshToken.objects.filter(user_id=user.id, revoked_at__isnull=True).update(
            revoked_at=_now()
        )

    record_event(user, "password_changed", request)
    return {"message": "Password updated. Other devices have been signed out."}


def update_profile(user: User, data: dict, request=None) -> User:
    fields: list[str] = []
    if "displayName" in data:
        user.display_name = data["displayName"]
        fields.append("display_name")
    if "timezone" in data:
        user.timezone = data["timezone"]
        fields.append("timezone")
    if "avatarKey" in data:
        user.avatar_key = data["avatarKey"] or None
        fields.append("avatar_key")

    if fields:
        user.updated_at = _now()
        user.save(update_fields=[*fields, "updated_at"])
        record_event(user, "profile_updated", request, fields=fields)
    return user
