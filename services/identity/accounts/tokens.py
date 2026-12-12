"""JWT issuance and refresh-token rotation.

Access token: stateless RS256, 15 minutes, carries a `jti` so it can be
denylisted at the edge on logout.

Refresh token: opaque random string, stored only as SHA-256, rotated on every
use. Presenting an already-used token means it leaked, so the entire token
family is revoked immediately.
"""

from __future__ import annotations

import hashlib
import logging
import secrets
import uuid
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.db import transaction

from config.keys import keyring

from .models import RefreshToken, User

logger = logging.getLogger(__name__)


class TokenError(Exception):
    """Raised for any invalid-token condition. Message is safe to return."""


def _hash(raw: str) -> bytes:
    return hashlib.sha256(raw.encode("utf-8")).digest()


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def issue_access_token(user: User) -> dict:
    now = _utcnow()
    expires_at = now + timedelta(seconds=settings.ACCESS_TOKEN_TTL)
    jti = str(uuid.uuid4())

    claims = {
        "iss": settings.JWT_ISSUER,
        "aud": settings.JWT_AUDIENCE,
        "sub": str(user.id),
        "jti": jti,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
        "email": user.email,
        "handle": user.handle,
        "name": user.display_name,
        "role": user.role,
        "ver": user.is_verified,
    }
    return {
        "token": keyring().encode(claims),
        "jti": jti,
        "expiresAt": expires_at.isoformat(),
        "expiresIn": settings.ACCESS_TOKEN_TTL,
    }


def issue_refresh_token(
    user: User,
    *,
    family_id: uuid.UUID | None = None,
    user_agent: str | None = None,
    ip: str | None = None,
    replaced_from: RefreshToken | None = None,
) -> tuple[str, RefreshToken]:
    raw = secrets.token_urlsafe(48)
    now = _utcnow()
    record = RefreshToken.objects.create(
        id=uuid.uuid4(),
        user_id=user.id,
        family_id=family_id or uuid.uuid4(),
        token_hash=_hash(raw),
        user_agent=(user_agent or "")[:512] or None,
        ip=ip,
        issued_at=now,
        expires_at=now + timedelta(seconds=settings.REFRESH_TOKEN_TTL),
    )
    if replaced_from is not None:
        replaced_from.used_at = now
        replaced_from.replaced_by = record.id
        replaced_from.save(update_fields=["used_at", "replaced_by"])
    return raw, record


def issue_session(
    user: User, *, user_agent: str | None = None, ip: str | None = None
) -> dict:
    access = issue_access_token(user)
    refresh_raw, refresh_record = issue_refresh_token(
        user, user_agent=user_agent, ip=ip
    )
    return {
        "accessToken": access["token"],
        "accessTokenExpiresAt": access["expiresAt"],
        "accessTokenExpiresIn": access["expiresIn"],
        "refreshToken": refresh_raw,
        "refreshTokenExpiresAt": refresh_record.expires_at.isoformat(),
        "tokenType": "Bearer",
        "user": user.to_public_dict(),
    }


def _revoke_family(family_id: uuid.UUID, reason: str) -> None:
    now = _utcnow()
    updated = RefreshToken.objects.filter(family_id=family_id, revoked_at__isnull=True).update(
        revoked_at=now
    )
    logger.warning("refresh family %s revoked (%s), %s tokens", family_id, reason, updated)


@transaction.atomic
def rotate_refresh_token(
    raw_token: str, *, user_agent: str | None = None, ip: str | None = None
) -> dict:
    try:
        digest = _hash(raw_token)
    except (AttributeError, TypeError) as exc:
        raise TokenError("Malformed refresh token.") from exc

    record = (
        RefreshToken.objects.select_for_update()
        .filter(token_hash=digest)
        .select_related("user")
        .first()
    )
    if record is None:
        raise TokenError("Refresh token is not recognised.")

    if record.revoked_at is not None:
        raise TokenError("This session has been revoked. Sign in again.")

    if record.used_at is not None:
        # Replay of a rotated token: assume theft and kill the family.
        _revoke_family(record.family_id, "refresh token reuse")
        raise TokenError("This session has been revoked. Sign in again.")

    if record.expires_at <= _utcnow():
        raise TokenError("Refresh token has expired.")

    user = record.user
    if not user.is_active:
        _revoke_family(record.family_id, "user not active")
        raise TokenError("This account is not active.")

    access = issue_access_token(user)
    new_raw, new_record = issue_refresh_token(
        user,
        family_id=record.family_id,
        user_agent=user_agent,
        ip=ip,
        replaced_from=record,
    )
    return {
        "accessToken": access["token"],
        "accessTokenExpiresAt": access["expiresAt"],
        "accessTokenExpiresIn": access["expiresIn"],
        "refreshToken": new_raw,
        "refreshTokenExpiresAt": new_record.expires_at.isoformat(),
        "tokenType": "Bearer",
        "user": user.to_public_dict(),
    }


def revoke_session(raw_token: str) -> None:
    if not raw_token:
        return
    record = RefreshToken.objects.filter(token_hash=_hash(raw_token)).first()
    if record is not None and record.revoked_at is None:
        _revoke_family(record.family_id, "logout")
