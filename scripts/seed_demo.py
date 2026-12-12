#!/usr/bin/env python3
"""Give the demo accounts a real password hash.

The seed migration cannot hash passwords (it is plain SQL and does not know the
application's hasher), so it writes a sentinel. This script replaces the sentinel
with a real PBKDF2 hash the login endpoint can verify.

    services/identity/.venv/Scripts/python.exe scripts/seed_demo.py
    services/identity/.venv/Scripts/python.exe scripts/seed_demo.py --password "Something!New1"
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IDENTITY = ROOT / "services" / "identity"
sys.path.insert(0, str(IDENTITY))

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")

import django  # noqa: E402

django.setup()

from django.contrib.auth.hashers import make_password  # noqa: E402
from django.db import connection  # noqa: E402

SENTINEL = "!seed-placeholder!"
DEFAULT_PASSWORD = "Cinema!2345"
DEMO_PREFIX = "%@virtualcinema.example"


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--password", default=DEFAULT_PASSWORD, help="password for every demo account")
    parser.add_argument(
        "--force",
        action="store_true",
        help="reset the password even if a real hash is already present",
    )
    args = parser.parse_args()

    hashed = make_password(args.password, hasher="pbkdf2_sha256")

    if args.force:
        sql = "UPDATE users SET password_hash = %s WHERE email LIKE %s"
        params: list[str] = [hashed, DEMO_PREFIX]
    else:
        sql = "UPDATE users SET password_hash = %s WHERE email LIKE %s AND password_hash = %s"
        params = [hashed, DEMO_PREFIX, SENTINEL]

    with connection.cursor() as cursor:
        cursor.execute(sql, params)
        updated = cursor.rowcount

        cursor.execute(
            "SELECT email, handle, role, (password_hash = %s) AS still_sentinel "
            "FROM users WHERE email LIKE %s ORDER BY email",
            [SENTINEL, DEMO_PREFIX],
        )
        rows = cursor.fetchall()

    print(f"hashed password for {updated} demo account(s)")
    print(f"password: {args.password}\n")
    print(f"{'email':<34} {'handle':<8} {'role':<10} hash")
    for email, handle, role, still_sentinel in rows:
        state = "STILL SENTINEL" if still_sentinel else "set"
        print(f"{email:<34} {handle:<8} {role:<10} {state}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
