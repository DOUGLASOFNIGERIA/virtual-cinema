#!/usr/bin/env python3
"""End-to-end smoke test for the realtime (Go) service.

Signs in through the identity service, then exercises room creation, invites,
membership boundaries, presence, activity and the WebSocket chat path.

    python scripts/smoke_realtime.py
    python scripts/smoke_realtime.py --identity http://127.0.0.1:8000 --realtime http://127.0.0.1:8080

Exit code 0 means every assertion passed.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import secrets
import socket
import struct
import sys
import urllib.error
import urllib.request

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except (AttributeError, ValueError):
    pass

PASS = "\033[92mPASS\033[0m"
FAIL = "\033[91mFAIL\033[0m"

results: list[tuple[str, bool, str]] = []

DEMO_PASSWORD = "Cinema!2345"
DEMO_USERS = {
    "ada": "ada@virtualcinema.example",
    "mira": "mira@virtualcinema.example",
    "tobi": "tobi@virtualcinema.example",
}


def check(label: str, condition: bool, detail: str = "") -> None:
    results.append((label, bool(condition), detail if not condition else ""))
    mark = PASS if condition else FAIL
    print(f"  {mark} {label}")
    if not condition and detail:
        print(f"       {detail}")


def call(
    method: str,
    url: str,
    payload: dict | None = None,
    token: str | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict | list | None]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(url, data=data, method=method)
    request.add_header("Accept", "application/json")
    if data is not None:
        request.add_header("Content-Type", "application/json")
    if token:
        request.add_header("Authorization", f"Bearer {token}")
    for key, value in (headers or {}).items():
        request.add_header(key, value)

    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            body = response.read().decode("utf-8", errors="replace")
            return response.status, json.loads(body) if body else None
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", errors="replace")
        try:
            parsed = json.loads(body) if body else None
        except json.JSONDecodeError:
            parsed = {"raw": body}
        return error.code, parsed


def login(identity: str, email: str) -> str | None:
    status, body = call(
        "POST", f"{identity}/api/v1/auth/login", {"email": email, "password": DEMO_PASSWORD}
    )
    if status != 200 or not isinstance(body, dict):
        print(f"  login failed for {email}: {status} {body}")
        return None
    return body.get("accessToken")


# ---------------------------------------------------------------------------
# A minimal RFC 6455 client, so the smoke test needs no third-party packages.
# ---------------------------------------------------------------------------

class WebSocket:
    def __init__(self, host: str, port: int, path: str, token: str) -> None:
        self.sock = socket.create_connection((host, port), timeout=10)
        key = base64.b64encode(os.urandom(16)).decode("ascii")
        request = (
            f"GET {path} HTTP/1.1\r\n"
            f"Host: {host}:{port}\r\n"
            "Upgrade: websocket\r\n"
            "Connection: Upgrade\r\n"
            f"Sec-WebSocket-Key: {key}\r\n"
            "Sec-WebSocket-Version: 13\r\n"
            f"Origin: http://localhost:5173\r\n"
            "\r\n"
        )
        self.sock.sendall(request.encode("ascii"))
        self.buffer = b""
        header = self._read_until(b"\r\n\r\n")
        status_line = header.split(b"\r\n", 1)[0].decode("latin-1")
        if "101" not in status_line:
            raise RuntimeError(f"websocket upgrade rejected: {status_line}")
        expected = base64.b64encode(
            hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode("ascii")).digest()
        ).decode("ascii")
        if expected.lower() not in header.decode("latin-1").lower():
            raise RuntimeError("websocket accept hash mismatch")

    def _read_until(self, marker: bytes) -> bytes:
        while marker not in self.buffer:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("connection closed during handshake")
            self.buffer += chunk
        head, self.buffer = self.buffer.split(marker, 1)
        return head + marker

    def _read_exact(self, count: int) -> bytes:
        while len(self.buffer) < count:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise RuntimeError("connection closed")
            self.buffer += chunk
        data, self.buffer = self.buffer[:count], self.buffer[count:]
        return data

    def send(self, message: dict) -> None:
        payload = json.dumps(message).encode("utf-8")
        header = bytearray([0x81])
        length = len(payload)
        mask = os.urandom(4)
        if length < 126:
            header.append(0x80 | length)
        elif length < 65536:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        else:
            header.append(0x80 | 127)
            header.extend(struct.pack("!Q", length))
        header.extend(mask)
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def recv(self) -> dict:
        first, second = self._read_exact(2)
        opcode = first & 0x0F
        length = second & 0x7F
        if length == 126:
            length = struct.unpack("!H", self._read_exact(2))[0]
        elif length == 127:
            length = struct.unpack("!Q", self._read_exact(8))[0]
        masked = second & 0x80
        mask = self._read_exact(4) if masked else None
        payload = self._read_exact(length)
        if mask:
            payload = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        if opcode == 0x8:
            raise RuntimeError("server closed the socket")
        if opcode == 0x9:
            # Ping: answer with a pong and keep reading.
            self._send_frame(0xA, payload)
            return self.recv()
        return json.loads(payload.decode("utf-8"))

    def _send_frame(self, opcode: int, payload: bytes) -> None:
        header = bytearray([0x80 | opcode])
        length = len(payload)
        mask = os.urandom(4)
        if length < 126:
            header.append(0x80 | length)
        else:
            header.append(0x80 | 126)
            header.extend(struct.pack("!H", length))
        header.extend(mask)
        masked = bytes(byte ^ mask[i % 4] for i, byte in enumerate(payload))
        self.sock.sendall(bytes(header) + masked)

    def close(self) -> None:
        try:
            self._send_frame(0x8, b"")
        finally:
            self.sock.close()


def wait_for(sock: "WebSocket", wanted: str, event: str | None = None, limit: int = 8) -> dict:
    """Read frames until one of the wanted type arrives.

    A connection is greeted with ready, a presence snapshot and a transcript
    cursor, so the first frame is not always the one under test.
    """
    last: dict = {}
    for _ in range(limit):
        last = sock.recv()
        if last.get("type") != wanted:
            continue
        if event is not None and last.get("event") != event:
            continue
        return last
    return last


def main() -> int:
    parser = argparse.ArgumentParser(description="Smoke test the realtime service.")
    parser.add_argument("--identity", default="http://127.0.0.1:8000")
    parser.add_argument("--realtime", default="http://127.0.0.1:8080")
    args = parser.parse_args()

    identity = args.identity.rstrip("/")
    base = args.realtime.rstrip("/")
    print(f"\nRealtime smoke test against {base}\n")

    status, health = call("GET", f"{base}/healthz")
    check("healthz returns 200", status == 200, f"got {status}")
    checks = health.get("checks", {}) if isinstance(health, dict) else {}
    check(
        "healthz reports postgres, mongo and edge ok",
        all(checks.get(k) == "ok" for k in ("postgres", "mongo", "edge")),
        str(checks),
    )

    status, _ = call("POST", f"{base}/api/v1/parties", {"title": "No token"})
    check("creating a party requires a token", status == 401, f"got {status}")

    status, _ = call("GET", f"{base}/api/v1/parties", token="not-a-real-token")
    check("a forged token is rejected", status == 401, f"got {status}")

    ada = login(identity, DEMO_USERS["ada"])
    mira = login(identity, DEMO_USERS["mira"])
    tobi = login(identity, DEMO_USERS["tobi"])
    check("demo users sign in through identity", all([ada, mira, tobi]), "login failed")
    if not all([ada, mira, tobi]):
        return 1

    run = secrets.token_hex(3).upper()
    status, party = call(
        "POST",
        f"{base}/api/v1/parties",
        {"title": f"Smoke Night {run}", "visibility": "invite", "maxGuests": 4},
        token=ada,
    )
    check("creating a party returns 201", status == 201, f"got {status}: {party}")
    if status != 201 or not isinstance(party, dict):
        return 1

    party_id = party.get("id")
    invite_code = party.get("inviteCode", "")
    check("party has an id", bool(party_id), str(party))
    check(
        "invite code is eight unambiguous characters",
        len(invite_code) == 8 and invite_code.isalnum() and invite_code.upper() == invite_code,
        invite_code,
    )
    check("creator is the host", party.get("role") in ("host", None), str(party.get("role")))
    check("new party starts with one member", party.get("memberCount") == 1, str(party.get("memberCount")))

    status, mine = call("GET", f"{base}/api/v1/parties", token=ada)
    ids = [p.get("id") for p in (mine or {}).get("parties", [])] if isinstance(mine, dict) else []
    check("party appears in the host's list", status == 200 and party_id in ids, f"{status} {ids}")

    status, fetched = call("GET", f"{base}/api/v1/parties/{party_id}", token=ada)
    check("the host can read the party", status == 200, f"got {status}")
    check("detail reports the host role", isinstance(fetched, dict) and fetched.get("role") == "host", str(fetched))

    status, _ = call("GET", f"{base}/api/v1/parties/{party_id}", token=tobi)
    check("a non-member cannot read the party", status == 403, f"got {status}")

    status, joined = call("POST", f"{base}/api/v1/parties/join", {"code": invite_code}, token=mira)
    check("joining by invite code returns 200", status == 200, f"got {status}: {joined}")
    check(
        "the roster grew to two members",
        isinstance(joined, dict) and joined.get("memberCount") == 2,
        str(joined.get("memberCount")) if isinstance(joined, dict) else str(joined),
    )

    status, guest_view = call("GET", f"{base}/api/v1/parties/{party_id}", token=mira)
    check("a guest can read the party", status == 200, f"got {status}")
    check(
        "detail reports the guest role",
        isinstance(guest_view, dict) and guest_view.get("role") == "guest",
        str(guest_view.get("role")) if isinstance(guest_view, dict) else "",
    )

    status, _ = call("POST", f"{base}/api/v1/parties/join", {"code": "ZZZZZZZZ"}, token=tobi)
    check("an unknown invite code is refused", status in (404, 422), f"got {status}")

    status, messages = call("GET", f"{base}/api/v1/parties/{party_id}/messages", token=mira)
    check("a member can read an empty transcript", status == 200 and messages.get("messages") == [], f"{status} {messages}")

    status, invite = call(
        "POST", f"{base}/api/v1/parties/{party_id}/invites", {"email": "tobi@virtualcinema.example"}, token=ada
    )
    check("the host can create an invitation", status == 201, f"got {status}: {invite}")
    token_value = (invite or {}).get("invite", {}).get("token") if isinstance(invite, dict) else None
    check("the invitation carries a token and a link", bool(token_value) and "/join/" in (invite or {}).get("link", ""), str(invite))

    status, preview = call("GET", f"{base}/api/v1/invites/{token_value}")
    check("an invitation previews without a token", status == 200 and preview.get("valid") is True, f"got {status}: {preview}")
    check("the preview names the party", isinstance(preview, dict) and preview.get("title") == f"Smoke Night {run}", str(preview))

    status, accepted = call("POST", f"{base}/api/v1/invites/{token_value}/accept", token=tobi)
    check("accepting the invitation returns 200", status == 200, f"got {status}: {accepted}")
    check(
        "the roster grew to three members",
        isinstance(accepted, dict) and accepted.get("memberCount") == 3,
        str(accepted.get("memberCount")) if isinstance(accepted, dict) else str(accepted),
    )

    status, _ = call("POST", f"{base}/api/v1/invites/{token_value}/accept", token=mira)
    check("a used invitation cannot be replayed", status == 404, f"got {status}")

    status, _ = call("POST", f"{base}/api/v1/parties/{party_id}/leave", token=ada)
    check("the host cannot leave their own party", status == 403, f"got {status}")

    status, _ = call("POST", f"{base}/api/v1/parties/{party_id}/status", {"status": "live"}, token=mira)
    check("a guest cannot start the party", status == 403, f"got {status}")

    status, live = call("POST", f"{base}/api/v1/parties/{party_id}/status", {"status": "live"}, token=ada)
    check("the host can start the party", status == 200, f"got {status}: {live}")
    check("the party reports live", isinstance(live, dict) and live.get("status") == "live", str(live))

    status, presence = call("GET", f"{base}/api/v1/parties/{party_id}/presence", token=mira)
    check(
        "presence is readable by a member",
        status == 200 and isinstance(presence, dict) and isinstance(presence.get("members"), list),
        f"{status} {presence}",
    )

    status, activity = call("GET", f"{base}/api/v1/me/activity", token=mira)
    types = [item.get("type") for item in (activity or {}).get("activity", [])] if isinstance(activity, dict) else []
    check("joining appears in the member's activity", status == 200 and "party_joined" in types, f"{status} {types}")

    # --- WebSocket ---------------------------------------------------------
    # Realtime is proxied nowhere in dev, so derive host/port from the base URL.
    host_port = base.split("://", 1)[1]
    host, _, port_text = host_port.partition(":")
    port = int(port_text or 80)

    guest_socket = WebSocket(host, port, f"/ws/parties/{party_id}?access_token={mira}", mira)
    ready = wait_for(guest_socket, "ready")
    check("a member's socket receives a ready frame", ready.get("type") == "ready", str(ready))

    host_socket = WebSocket(host, port, f"/ws/parties/{party_id}?access_token={ada}", ada)
    host_ready = wait_for(host_socket, "ready")
    check("a second member can open a socket", host_ready.get("type") == "ready", str(host_ready))
    join_frame = wait_for(guest_socket, "presence", "join")
    check("the room announces the new connection", join_frame.get("type") == "presence" and join_frame.get("event") == "join", str(join_frame))

    host_socket.send({"type": "chat", "body": f"popcorn ready {run}"})
    delivered = wait_for(guest_socket, "chat")
    message = delivered.get("message", {}) if isinstance(delivered, dict) else {}
    check("chat reaches the other member", delivered.get("type") == "chat" and message.get("body") == f"popcorn ready {run}", str(delivered))
    check("chat is stamped with the author", message.get("authorId") == (ready.get("party", {}).get("hostId") or ""), str(message.get("authorId")))

    status, transcript = call("GET", f"{base}/api/v1/parties/{party_id}/messages", token=tobi)
    bodies = [item.get("body") for item in (transcript or {}).get("messages", [])] if isinstance(transcript, dict) else []
    check("chat persists in the transcript", status == 200 and f"popcorn ready {run}" in bodies, f"{status} {bodies}")

    host_socket.send({"type": "reaction", "emoji": "🍿"})
    reaction = wait_for(guest_socket, "reaction")
    check("reactions fan out", reaction.get("type") == "reaction" and reaction.get("emoji") == "🍿", str(reaction))

    host_socket.send({"type": "playback", "positionSeconds": 42.5, "playing": True})
    playback = wait_for(guest_socket, "playback")
    check("the host drives shared playback", playback.get("type") == "playback" and playback.get("playing") is True, str(playback))

    host_socket.send({"type": "chat", "body": ""})
    empty_error = wait_for(host_socket, "error")
    check("empty chat is refused", empty_error.get("type") == "error" and empty_error.get("code") == "empty_message", str(empty_error))

    guest_socket.send({"type": "ping"})
    pong = wait_for(guest_socket, "pong")
    check("ping is answered", pong.get("type") == "pong", str(pong))

    guest_socket.close()
    host_socket.close()

    # --- leave -------------------------------------------------------------
    status, _ = call("POST", f"{base}/api/v1/parties/{party_id}/leave", token=mira)
    check("a guest can leave", status == 204, f"got {status}")
    status, _ = call("GET", f"{base}/api/v1/parties/{party_id}", token=mira)
    check("a former guest loses access", status == 403, f"got {status}")

    status, ended = call("POST", f"{base}/api/v1/parties/{party_id}/status", {"status": "ended"}, token=ada)
    check("the host can end the party", status == 200 and ended.get("status") == "ended", f"{status} {ended}")

    # --- summary -----------------------------------------------------------
    failed = [item for item in results if not item[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    if failed:
        print("\nFailures:")
        for label, _, detail in failed:
            print(f"  - {label}: {detail}")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
