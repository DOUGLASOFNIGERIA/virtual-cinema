"""Domain operations against the edge layer.

Everything here is short-lived or hot-read state: verification codes, token
revocation, rate windows. Nothing here is the system of record for money or
identity — that is Postgres.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import secrets
import time
import uuid
from datetime import datetime, timezone

from django.conf import settings

from .edge import EdgeClient, EdgeError

logger = logging.getLogger(__name__)

CODE_LENGTH = 6
CODE_TTL_SECONDS = 15 * 60
MAX_CODE_ATTEMPTS = 5


def now_ms() -> int:
    return int(time.time() * 1000)


def _client() -> EdgeClient:
    return EdgeClient(settings.TURSO_URL, settings.TURSO_AUTH_TOKEN)


def _pepper() -> bytes:
    return settings.SECRET_KEY.encode("utf-8")


def hash_code(user_id: str, code: str) -> str:
    """Codes are stored hashed so a leak of the edge database is not a leak of
    live verification codes. The pepper lives only with the identity service."""
    message = f"{user_id}:{code}".encode("utf-8")
    return hmac.new(_pepper(), message, hashlib.sha256).hexdigest()


# ---------------------------------------------------------------------------
# Verification codes
# ---------------------------------------------------------------------------


def issue_verification_code(user_id: str, email: str, purpose: str = "signup") -> str:
    """Replace any live code for this (user, purpose) and return the plaintext."""
    client = _client()
    code = "".join(secrets.choice("0123456789") for _ in range(CODE_LENGTH))
    timestamp = now_ms()

    # Invalidate previous live codes so a stale email cannot be used.
    client.execute(
        "UPDATE verify_codes SET consumed_at = ? WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL",
        [timestamp, user_id, purpose],
        want_rows=False,
    )
    client.execute(
        """
        INSERT INTO verify_codes (id, user_id, email, purpose, code_hash, attempts, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?)
        """,
        [
            str(uuid.uuid4()),
            user_id,
            email,
            purpose,
            hash_code(user_id, code),
            timestamp + CODE_TTL_SECONDS * 1000,
            timestamp,
        ],
        want_rows=False,
    )
    return code


def consume_verification_code(user_id: str, code: str, purpose: str = "signup") -> bool:
    """Return True exactly once for the correct code, before it expires.

    Attempts are counted and the code is burned after MAX_CODE_ATTEMPTS so the
    10^6 keyspace cannot be walked.
    """
    client = _client()
    timestamp = now_ms()

    row = client.execute_row(
        """
        SELECT id, code_hash, attempts, expires_at
          FROM verify_codes
         WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL
         ORDER BY created_at DESC
         LIMIT 1
        """,
        [user_id, purpose],
    )
    if row is None:
        return False

    if int(row["expires_at"]) < timestamp:
        return False

    attempts = int(row["attempts"]) + 1
    matches = hmac.compare_digest(hash_code(user_id, code), str(row["code_hash"]))

    if not matches:
        # Burn the code once the attempt budget is exhausted.
        burned = timestamp if attempts >= MAX_CODE_ATTEMPTS else None
        client.execute(
            "UPDATE verify_codes SET attempts = ?, consumed_at = coalesce(?, consumed_at) WHERE id = ?",
            [attempts, burned, row["id"]],
            want_rows=False,
        )
        return False

    client.execute(
        "UPDATE verify_codes SET attempts = ?, consumed_at = ? WHERE id = ?",
        [attempts, timestamp, row["id"]],
        want_rows=False,
    )
    return True


# ---------------------------------------------------------------------------
# Session denylist
# ---------------------------------------------------------------------------


def deny_token(jti: str, user_id: str, expires_at: int, reason: str = "logout") -> None:
    client = _client()
    timestamp = now_ms()
    client.execute(
        """
        INSERT INTO session_denylist (jti, user_id, reason, expires_at, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (jti) DO UPDATE SET reason = excluded.reason
        """,
        [jti, user_id, reason, expires_at, timestamp],
        want_rows=False,
    )


def is_token_denied(jti: str) -> bool:
    client = _client()
    row = client.execute_row(
        "SELECT 1 AS hit FROM session_denylist WHERE jti = ? AND expires_at > ? LIMIT 1",
        [jti, now_ms()],
    )
    return row is not None


# ---------------------------------------------------------------------------
# Fixed-window rate limiting
# ---------------------------------------------------------------------------


def hit_rate_limit(bucket: str, limit: int, window_seconds: int) -> tuple[bool, int]:
    """Increment a fixed window. Returns (allowed, remaining)."""
    scale = getattr(settings, "RATE_LIMIT_SCALE", 1)
    limit = max(1, int(limit) * int(scale))

    client = _client()
    timestamp = now_ms()
    window_ms = window_seconds * 1000
    window_start = (timestamp // window_ms) * window_ms
    expires_at = window_start + window_ms + 1000

    row = client.execute_row(
        """
        INSERT INTO rate_counters (counter_key, count, window_start, expires_at)
        VALUES (?, 1, ?, ?)
        ON CONFLICT (counter_key) DO UPDATE SET
            count = CASE WHEN rate_counters.window_start = excluded.window_start
                         THEN rate_counters.count + 1 ELSE 1 END,
            expires_at = CASE WHEN rate_counters.window_start = excluded.window_start
                              THEN rate_counters.expires_at ELSE excluded.expires_at END,
            window_start = CASE WHEN rate_counters.window_start = excluded.window_start
                                THEN rate_counters.window_start ELSE excluded.window_start END
        RETURNING count
        """,
        [bucket, window_start, expires_at],
    )
    count = int(row["count"]) if row else 1
    remaining = max(0, limit - count)
    return count <= limit, remaining


def prune_expired() -> None:
    """Housekeeping. Called by a scheduled job, not on the request path."""
    client = _client()
    timestamp = now_ms()
    client.execute_many(
        [
            ("DELETE FROM verify_codes WHERE expires_at < ?", [timestamp]),
            ("DELETE FROM invite_tokens WHERE expires_at < ?", [timestamp]),
            ("DELETE FROM session_denylist WHERE expires_at < ?", [timestamp]),
            ("DELETE FROM search_cache WHERE expires_at < ?", [timestamp]),
            ("DELETE FROM rate_counters WHERE expires_at < ?", [timestamp]),
        ]
    )
