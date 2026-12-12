"""RSA keyring for RS256 JWTs.

Identity is the only service that holds the private key. The Go and PHP
services verify with the public key only, so a compromise of either does not
let an attacker mint tokens.

Key resolution order:
  1. JWT_PRIVATE_KEY_PEM / JWT_PUBLIC_KEY_PEM environment variables (production)
  2. key files on disk
  3. generated once and written to disk (development convenience only)
"""

from __future__ import annotations

import logging
import os
import stat
from functools import lru_cache
from pathlib import Path

import jwt
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from django.conf import settings

logger = logging.getLogger(__name__)


def _normalise_pem(raw: str) -> str:
    # Environment variables often carry literal \n sequences.
    return raw.replace("\\n", "\n").strip() + "\n"


def _generate_pair() -> tuple[bytes, bytes]:
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_bytes = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_bytes = key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return private_bytes, public_bytes


def _write_private(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    try:
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)  # 0600
    except OSError:  # Windows ACLs; best effort
        pass


class KeyRing:
    def __init__(self, private_pem: str, public_pem: str) -> None:
        self.private_pem = private_pem
        self.public_pem = public_pem

    @classmethod
    def load(cls) -> "KeyRing":
        env_private = settings.__dict__.get("JWT_PRIVATE_KEY_PEM") or os.environ.get(
            "JWT_PRIVATE_KEY_PEM", ""
        )
        env_public = settings.__dict__.get("JWT_PUBLIC_KEY_PEM") or os.environ.get(
            "JWT_PUBLIC_KEY_PEM", ""
        )

        if env_private and env_public:
            logger.info("jwt: using keypair from environment")
            return cls(_normalise_pem(env_private), _normalise_pem(env_public))

        private_path: Path = settings.JWT_PRIVATE_KEY_PATH
        public_path: Path = settings.JWT_PUBLIC_KEY_PATH

        if private_path.exists() and public_path.exists():
            logger.info("jwt: using keypair from %s", private_path)
            return cls(private_path.read_text("utf-8"), public_path.read_text("utf-8"))

        if not settings.DEBUG:
            raise RuntimeError(
                "No JWT keypair found. Set JWT_PRIVATE_KEY_PEM and JWT_PUBLIC_KEY_PEM, "
                "or run python scripts/gen_keys.py."
            )

        logger.warning("jwt: no keypair found, generating a development keypair at %s", private_path)
        private_bytes, public_bytes = _generate_pair()
        _write_private(private_path, private_bytes)
        _write_private(public_path, public_bytes)
        return cls(private_bytes.decode("utf-8"), public_bytes.decode("utf-8"))

    def encode(self, claims: dict) -> str:
        return jwt.encode(claims, self.private_pem, algorithm="RS256")

    def decode(self, token: str, *, audience: str | None = None) -> dict:
        return jwt.decode(
            token,
            self.public_pem,
            algorithms=["RS256"],
            audience=audience or settings.JWT_AUDIENCE,
            issuer=settings.JWT_ISSUER,
            options={"require": ["exp", "iat", "iss", "sub", "jti"]},
        )


@lru_cache(maxsize=1)
def keyring() -> KeyRing:
    return KeyRing.load()
