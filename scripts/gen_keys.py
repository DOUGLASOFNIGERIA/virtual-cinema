#!/usr/bin/env python3
"""Generate the RS256 keypair used for access tokens.

Identity signs with the private key; the box office and realtime services verify
with the public key only. Neither key is ever committed.

    python scripts/gen_keys.py            # create if missing
    python scripts/gen_keys.py --force    # rotate (invalidates live sessions)
"""

from __future__ import annotations

import argparse
import os
import stat
import sys
from pathlib import Path

try:
    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric import rsa
except ImportError:  # pragma: no cover
    sys.exit(
        "The 'cryptography' package is required. Install it into the identity "
        "virtualenv: services/identity/.venv/Scripts/pip.exe install cryptography"
    )

ROOT = Path(__file__).resolve().parent.parent
KEY_DIR = ROOT / ".data" / "keys"
PRIVATE_PATH = KEY_DIR / "jwt_private.pem"
PUBLIC_PATH = KEY_DIR / "jwt_public.pem"


def write_private(path: Path, payload: bytes) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(payload)
    try:
        os.chmod(path, stat.S_IRUSR | stat.S_IWUSR)
    except OSError:
        pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="overwrite an existing keypair")
    parser.add_argument("--bits", type=int, default=2048, help="RSA modulus size (default 2048)")
    args = parser.parse_args()

    if PRIVATE_PATH.exists() and not args.force:
        print(f"keypair already present at {PRIVATE_PATH}")
        print("pass --force to rotate it (this signs out every live session)")
        return 0

    key = rsa.generate_private_key(public_exponent=65537, key_size=args.bits)

    private_bytes = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    public_bytes = key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )

    write_private(PRIVATE_PATH, private_bytes)
    write_private(PUBLIC_PATH, public_bytes)

    fingerprint = __import__("hashlib").sha256(public_bytes).hexdigest()[:16]
    print(f"private key -> {PRIVATE_PATH}")
    print(f"public  key -> {PUBLIC_PATH}")
    print(f"fingerprint -> {fingerprint}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
