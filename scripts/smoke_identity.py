#!/usr/bin/env python3
"""End-to-end smoke test for the identity service.

Exercises the real HTTP surface against a running server, using only the
standard library so it runs with no extra installs:

    python scripts/smoke_identity.py
    python scripts/smoke_identity.py --base-url http://127.0.0.1:8000

Exit code 0 means every assertion passed.
"""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import urllib.error
import urllib.request

PASS = "\033[92mPASS\033[0m"
FAIL = "\033[91mFAIL\033[0m"

results: list[tuple[str, bool, str]] = []


def call(method: str, url: str, body: dict | None = None, token: str | None = None, timeout: int = 15):
    data = None
    headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode() or "{}"
            return response.status, json.loads(raw)
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode() or "{}"
        try:
            payload = json.loads(raw)
        except json.JSONDecodeError:
            payload = {"raw": raw}
        return exc.code, payload


def check(name: str, condition: bool, detail: str = "") -> None:
    results.append((name, condition, detail))
    mark = PASS if condition else FAIL
    line = f"  {mark} {name}"
    if detail and not condition:
        line += f"  ({detail})"
    print(line)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:8000")
    args = parser.parse_args()

    base = args.base_url.rstrip("/")
    api = f"{base}/api/v1/auth"

    print(f"\nIdentity smoke test against {base}\n")

    # -- health -------------------------------------------------------------
    status, health = call("GET", f"{base}/healthz")
    check("healthz returns 200", status == 200, f"got {status}")
    check("healthz reports database + edge ok",
          health.get("checks", {}).get("database") is True
          and health.get("checks", {}).get("edge") is True,
          str(health.get("checks")))

    # -- signup -------------------------------------------------------------
    suffix = secrets.token_hex(4)
    email = f"smoke-{suffix}@virtualcinema.example"
    handle = f"smoke{suffix}"[:24]
    password = "SmokeTest!42"

    status, signup = call("POST", f"{api}/signup", {
        "email": email,
        "password": password,
        "displayName": "Smoke Tester",
        "handle": handle,
    })
    check("signup returns 201", status == 201, f"got {status}: {signup}")
    user_id = signup.get("userId")
    dev_code = signup.get("devCode")
    check("signup issues a userId", bool(user_id), str(signup))
    check("signup exposes a dev code", bool(dev_code), "DEV_EXPOSE_CODES may be off")

    # -- signup validation --------------------------------------------------
    status, weak = call("POST", f"{api}/signup", {
        "email": f"weak-{suffix}@virtualcinema.example",
        "password": "short",
        "displayName": "Weak",
    })
    check("weak password is rejected", status == 400, f"got {status}")

    # -- login before verification -----------------------------------------
    status, pre = call("POST", f"{api}/login", {"email": email, "password": password})
    check("unverified login is blocked", status == 403, f"got {status}")

    # -- wrong code ---------------------------------------------------------
    status, bad = call("POST", f"{api}/verify-email", {"userId": user_id, "code": "000000"})
    check("wrong verification code is rejected", status == 400, f"got {status}")

    # -- verify -------------------------------------------------------------
    status, verified = call("POST", f"{api}/verify-email", {"userId": user_id, "code": dev_code})
    check("verify-email returns 200", status == 200, f"got {status}: {verified}")
    access = verified.get("accessToken")
    refresh = verified.get("refreshToken")
    check("verify issues an access token", bool(access))
    check("verify issues a refresh token", bool(refresh))

    # -- me -----------------------------------------------------------------
    status, me = call("GET", f"{api}/me", token=access)
    me_user = me.get("user", {})
    check("me returns the signed-in user", status == 200 and me_user.get("email") == email, f"got {status}: {me}")
    check("me reports the account as verified", me_user.get("emailVerified") is True, str(me_user))

    # -- login --------------------------------------------------------------
    status, login = call("POST", f"{api}/login", {"email": email, "password": password})
    check("login returns 200", status == 200, f"got {status}: {login}")
    login_access = login.get("accessToken")
    login_refresh = login.get("refreshToken")
    check("login issues tokens", bool(login_access) and bool(login_refresh))

    status, bad_login = call("POST", f"{api}/login", {"email": email, "password": "wrong-password"})
    check("wrong password is rejected", status == 401, f"got {status}")

    # -- refresh ------------------------------------------------------------
    status, rotated = call("POST", f"{api}/refresh", {"refreshToken": login_refresh})
    check("refresh returns 200", status == 200, f"got {status}: {rotated}")
    new_access = rotated.get("accessToken")
    new_refresh = rotated.get("refreshToken")
    check("refresh rotates the pair", bool(new_access) and new_refresh != login_refresh)

    # -- refresh reuse detection -------------------------------------------
    status, reused = call("POST", f"{api}/refresh", {"refreshToken": login_refresh})
    check("refresh reuse is rejected", status == 401, f"got {status}")

    # -- logout + denylist --------------------------------------------------
    status, _ = call("POST", f"{api}/logout", {"refreshToken": new_refresh}, token=new_access)
    check("logout returns 200", status == 200, f"got {status}")

    status, denied = call("GET", f"{api}/me", token=new_access)
    check("access token is denied after logout", status == 401, f"got {status}")

    # -- seeded demo user ---------------------------------------------------
    status, demo = call("POST", f"{api}/login", {
        "email": "ada@virtualcinema.example",
        "password": "Cinema!2345",
    })
    check("seeded demo login works", status == 200, f"got {status}: {demo}")

    # -- anti-enumeration on duplicate signup -------------------------------
    status, dup = call("POST", f"{api}/signup", {
        "email": "ada@virtualcinema.example",
        "password": password,
        "displayName": "Someone Else",
        "handle": f"other{suffix}"[:24],
    })
    check("duplicate signup answers without leaking state", status == 201 and "devCode" not in dup,
          f"got {status}: {dup}")
    check("duplicate signup does not reveal a handle", "handle" not in dup, str(dup))

    # -- handle availability ------------------------------------------------
    status, taken = call("GET", f"{api}/handle-available?handle=ada")
    check("handle-available reports a taken handle", status == 200 and taken.get("available") is False,
          f"got {status}: {taken}")

    # -- summary ------------------------------------------------------------
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n{passed}/{total} checks passed\n")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
