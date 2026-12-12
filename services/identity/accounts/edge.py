"""Minimal Turso (libSQL) client speaking the Hrana v2 HTTP protocol.

Deliberately dependency-free: urllib only. The same protocol is served by
Turso Cloud in production and by services/edge-sim locally, so this code is
identical in both environments.
"""

from __future__ import annotations

import base64
import json
import logging
import urllib.error
import urllib.request

logger = logging.getLogger(__name__)


class EdgeError(RuntimeError):
    """Raised when the edge layer rejects a statement or is unreachable."""


def _encode(value: object) -> dict:
    if value is None:
        return {"type": "null"}
    if isinstance(value, bool):
        return {"type": "integer", "value": "1" if value else "0"}
    if isinstance(value, int):
        return {"type": "integer", "value": str(value)}
    if isinstance(value, float):
        return {"type": "real", "value": value}
    if isinstance(value, (bytes, bytearray, memoryview)):
        return {"type": "blob", "value": base64.b64encode(bytes(value)).decode("ascii")}
    return {"type": "text", "value": str(value)}


def _decode(cell: dict) -> object:
    kind = cell.get("type")
    if kind == "null" or kind is None:
        return None
    value = cell.get("value")
    if kind == "integer":
        return int(value)
    if kind == "real":
        return float(value)
    if kind == "blob":
        return base64.b64decode(value)
    return value


class EdgeClient:
    def __init__(self, url: str, auth_token: str = "", timeout: float = 5.0) -> None:
        self.url = url.rstrip("/")
        self.auth_token = auth_token
        self.timeout = timeout

    # -- transport ---------------------------------------------------------

    def _post(self, payload: dict) -> dict:
        body = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(
            f"{self.url}/v2/pipeline",
            data=body,
            method="POST",
            headers={"Content-Type": "application/json", "Accept": "application/json"},
        )
        if self.auth_token:
            request.add_header("Authorization", f"Bearer {self.auth_token}")

        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except urllib.error.HTTPError as exc:  # 4xx/5xx still carry a body
            detail = exc.read().decode("utf-8", "replace")
            raise EdgeError(f"edge HTTP {exc.code}: {detail}") from exc
        except urllib.error.URLError as exc:
            raise EdgeError(f"edge unreachable at {self.url}: {exc.reason}") from exc

        try:
            return json.loads(raw)
        except json.JSONDecodeError as exc:
            raise EdgeError(f"edge returned non-JSON: {raw[:200]!r}") from exc

    # -- public API --------------------------------------------------------

    def execute(self, sql: str, args: list | tuple = (), *, want_rows: bool = True) -> list[dict]:
        """Run one statement and return rows as dicts."""
        response = self._post(
            {
                "requests": [
                    {
                        "type": "execute",
                        "stmt": {
                            "sql": sql,
                            "args": [_encode(a) for a in args],
                            "want_rows": want_rows,
                        },
                    }
                ]
            }
        )
        result = self._unwrap(response, 0)
        return self._rows_to_dicts(result)

    def execute_row(self, sql: str, args: list | tuple = ()) -> dict | None:
        rows = self.execute(sql, args)
        return rows[0] if rows else None

    def execute_scalar(self, sql: str, args: list | tuple = (), default=None):
        rows = self.execute(sql, args)
        if not rows:
            return default
        return next(iter(rows[0].values()), default)

    def execute_many(self, statements: list[tuple[str, list | tuple]]) -> list[list[dict]]:
        """Run several statements on one connection, in order."""
        steps = [
            {
                "type": "execute",
                "stmt": {"sql": sql, "args": [_encode(a) for a in args], "want_rows": True},
            }
            for sql, args in statements
        ]
        response = self._post({"requests": steps})
        results = []
        for index in range(len(steps)):
            results.append(self._rows_to_dicts(self._unwrap(response, index)))
        return results

    def ping(self) -> bool:
        try:
            self.execute("SELECT 1 AS ok")
            return True
        except EdgeError:
            return False

    # -- internals ---------------------------------------------------------

    @staticmethod
    def _unwrap(response: dict, index: int) -> dict:
        if "error" in response:
            raise EdgeError(f"edge error: {response['error']}")
        results = response.get("results") or []
        if index >= len(results):
            raise EdgeError("edge response missing result")
        entry = results[index]
        if entry.get("type") != "ok":
            error = entry.get("error") or {}
            raise EdgeError(
                f"{error.get('code', 'EDGE')}: {error.get('message', 'unknown edge error')}"
            )
        return (entry.get("response") or {}).get("result") or {}

    @staticmethod
    def _rows_to_dicts(result: dict) -> list[dict]:
        columns = [col.get("name", f"col{i}") for i, col in enumerate(result.get("cols") or [])]
        rows = []
        for raw_row in result.get("rows") or []:
            rows.append({columns[i]: _decode(cell) for i, cell in enumerate(raw_row)})
        return rows
