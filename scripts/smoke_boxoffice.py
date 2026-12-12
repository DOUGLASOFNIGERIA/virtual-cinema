#!/usr/bin/env python3
"""End-to-end smoke test for the box office (PHP) service.

Signs in through the identity service to get a real RS256 token, then drives
the whole commerce surface: catalog, showtimes, wallet, tickets, concessions,
the resale market and gifts. Uses only the standard library.

    python scripts/smoke_boxoffice.py
    python scripts/smoke_boxoffice.py --identity http://127.0.0.1:8000 --boxoffice http://127.0.0.1:8081

Exit code 0 means every assertion passed.
"""

from __future__ import annotations

import argparse
import json
import secrets
import sys
import urllib.error
import urllib.request

# Windows consoles default to cp1252; the payloads contain emoji glyphs.
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except (AttributeError, ValueError):
    pass

PASS = "\033[92mPASS\033[0m"
FAIL = "\033[91mFAIL\033[0m"

results: list[tuple[str, bool, str]] = []

# Idempotency keys must be unique per run, otherwise a second run legitimately
# replays the first run's response and nothing changes.
RUN = secrets.token_hex(4)


def call(method: str, url: str, body: dict | None = None, token: str | None = None,
         headers: dict | None = None, timeout: int = 20):
    data = None
    all_headers = {"Accept": "application/json"}
    if body is not None:
        data = json.dumps(body).encode()
        all_headers["Content-Type"] = "application/json"
    if token:
        all_headers["Authorization"] = f"Bearer {token}"
    if headers:
        all_headers.update(headers)
    request = urllib.request.Request(url, data=data, headers=all_headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode() or "{}"
            return response.status, (json.loads(raw) if raw.strip() else {})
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


def login(identity: str, email: str, password: str) -> str:
    status, payload = call("POST", f"{identity}/api/v1/auth/login",
                           {"email": email, "password": password})
    if status != 200:
        raise SystemExit(f"login failed for {email}: {status} {payload}")
    return payload["accessToken"]


def wallet_balance(base: str, token: str) -> int:
    status, payload = call("GET", f"{base}/api/v1/wallet", token=token)
    if status != 200:
        raise SystemExit(f"wallet failed: {status} {payload}")
    return int(payload["wallet"]["balanceCents"])


def free_seat_pair(detail: dict) -> list[dict] | None:
    """Pick two adjacent unbooked seats from the live seat map.

    Ask the server which seats are already sold instead of guessing, so a
    rerun against an existing database never collides with an earlier run.
    """
    seat_map = (detail or {}).get("showtime", {}).get("seatMap", [])
    for line in seat_map:
        free = [seat for seat in line.get("seats", []) if not seat.get("blocked")]
        for left, right in zip(free, free[1:]):
            if right["col"] == left["col"] + 1:
                return [
                    {"row": left["row"], "col": left["col"]},
                    {"row": right["row"], "col": right["col"]},
                ]
    free = [seat for line in seat_map for seat in line.get("seats", []) if not seat.get("blocked")]
    if len(free) >= 2:
        return [{"row": free[0]["row"], "col": free[0]["col"]},
                {"row": free[1]["row"], "col": free[1]["col"]}]
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--identity", default="http://127.0.0.1:8000")
    parser.add_argument("--boxoffice", default="http://127.0.0.1:8081")
    args = parser.parse_args()

    identity = args.identity.rstrip("/")
    base = args.boxoffice.rstrip("/")
    password = "Cinema!2345"

    print(f"\nBox office smoke test against {base}\n")

    # -- health -------------------------------------------------------------
    status, health = call("GET", f"{base}/healthz")
    check("healthz returns 200", status == 200, f"got {status}: {health}")
    check("healthz reports database + edge ok",
          health.get("checks", {}).get("database") is True and health.get("checks", {}).get("edge") is True,
          str(health.get("checks")))

    # -- catalog ------------------------------------------------------------
    status, movies = call("GET", f"{base}/api/v1/movies?limit=50")
    items = movies.get("items", [])
    check("movies returns a catalog", status == 200 and len(items) >= 1, f"got {status}, {len(items)} items")
    check("movie rows carry genres", all(isinstance(m.get("genres"), list) for m in items), "a row lacks genres")

    status, search = call("GET", f"{base}/api/v1/movies?query=lantern")
    check("search narrows the catalog", status == 200 and len(search.get("items", [])) >= 1,
          f"got {status}: {search}")
    check("search marks a cache hit on repeat",
          call("GET", f"{base}/api/v1/movies?query=lantern")[1].get("cached") is True,
          "edge cache did not report a hit")

    # -- showtimes ----------------------------------------------------------
    status, showtimes = call("GET", f"{base}/api/v1/showtimes?limit=5")
    st_items = showtimes.get("items", [])
    check("showtimes returns a schedule", status == 200 and len(st_items) >= 1,
          f"got {status}: {showtimes}")
    showtime = st_items[0] if st_items else None
    check("showtime carries room and movie", bool(showtime and showtime.get("room") and showtime.get("movie")))

    status, detail = call("GET", f"{base}/api/v1/showtimes/{showtime['id']}")
    check("showtime detail returns 200", status == 200, f"got {status}: {detail}")

    # -- auth ---------------------------------------------------------------
    ada = login(identity, "ada@virtualcinema.example", password)
    tobi = login(identity, "tobi@virtualcinema.example", password)
    mira = login(identity, "mira@virtualcinema.example", password)
    check("demo users sign in through identity", bool(ada and tobi and mira))

    status, anon = call("GET", f"{base}/api/v1/wallet")
    check("wallet requires a token", status == 401, f"got {status}")

    status, forged = call("GET", f"{base}/api/v1/wallet", token="not.a.token")
    check("a forged token is rejected", status == 401, f"got {status}")

    # -- wallet -------------------------------------------------------------
    status, wallet = call("GET", f"{base}/api/v1/wallet", token=ada)
    ada_start = int(wallet.get("wallet", {}).get("balanceCents", -1))
    check("demo wallet is readable", status == 200 and ada_start >= 0 and
          wallet.get("wallet", {}).get("currency") == "USD", f"got {status}: {wallet}")

    status, topup = call("POST", f"{base}/api/v1/wallet/topup", {"amountCents": 20000}, token=ada,
                         headers={"Idempotency-Key": f"smoke-topup-{RUN}"})
    check("top-up returns 201", status == 201, f"got {status}: {topup}")
    ada_after_topup = wallet_balance(base, ada)
    check("top-up credits the wallet", ada_after_topup == ada_start + 20000,
          f"{ada_start} -> {ada_after_topup}")

    status, replay = call("POST", f"{base}/api/v1/wallet/topup", {"amountCents": 20000}, token=ada,
                          headers={"Idempotency-Key": f"smoke-topup-{RUN}"})
    check("top-up replays without double-crediting",
          wallet_balance(base, ada) == ada_after_topup, f"got {status}: {replay}")

    status, bad_amount = call("POST", f"{base}/api/v1/wallet/topup", {"amountCents": 1}, token=ada)
    check("top-up rejects an out-of-range amount", status in (400, 422), f"got {status}: {bad_amount}")

    # -- tickets ------------------------------------------------------------
    price = int(showtime["priceCents"])
    seats = free_seat_pair(detail)
    check("the seat map offers a free pair", seats is not None,
          "no two free seats remain on the demo showtime")
    if seats is None:
        raise SystemExit("cannot continue: demo showtime is sold out")

    before_tickets = wallet_balance(base, ada)

    status, order = call("POST", f"{base}/api/v1/orders/tickets",
                         {"showtimeId": showtime["id"], "seats": seats}, token=ada,
                         headers={"Idempotency-Key": f"smoke-order-{RUN}"})
    check("ticket purchase returns 201", status == 201, f"got {status}: {order}")
    after_tickets = wallet_balance(base, ada)
    check("ticket purchase debits exactly two seats",
          after_tickets == before_tickets - price * 2, f"{before_tickets} -> {after_tickets} (ticket {price})")

    status, detail_after = call("GET", f"{base}/api/v1/showtimes/{showtime['id']}")
    blocked = {
        (seat["row"], seat["col"])
        for line in detail_after.get("showtime", {}).get("seatMap", [])
        for seat in line.get("seats", [])
        if seat.get("blocked")
    }
    check("purchased seats now show as taken",
          all((seat["row"], seat["col"]) in blocked for seat in seats),
          f"taken set: {sorted(blocked)}")

    status, replay_order = call("POST", f"{base}/api/v1/orders/tickets",
                                {"showtimeId": showtime["id"], "seats": seats}, token=ada,
                                headers={"Idempotency-Key": f"smoke-order-{RUN}"})
    check("ticket replay does not charge twice",
          wallet_balance(base, ada) == after_tickets, f"got {status}: {replay_order}")

    status, conflict = call("POST", f"{base}/api/v1/orders/tickets",
                            {"showtimeId": showtime["id"], "seats": seats}, token=tobi,
                            headers={"Idempotency-Key": f"smoke-order-conflict-{RUN}"})
    check("an already-taken seat is refused", status in (409, 400), f"got {status}: {conflict}")

    status, out_of_room = call("POST", f"{base}/api/v1/orders/tickets",
                               {"showtimeId": showtime["id"], "seats": [{"row": 99, "col": 99}]},
                               token=ada, headers={"Idempotency-Key": f"smoke-order-oor-{RUN}"})
    check("a seat outside the room is refused", status in (400, 422), f"got {status}: {out_of_room}")

    status, orders = call("GET", f"{base}/api/v1/orders", token=ada)
    check("order history lists the purchase", status == 200 and len(orders.get("items", [])) >= 1,
          f"got {status}: {orders}")

    # -- concessions --------------------------------------------------------
    status, shop = call("GET", f"{base}/api/v1/shop")
    skus = {item.get("sku") for item in shop.get("items", [])}
    check("shop lists the market", status == 200 and {"pop-golden-01", "flower-rose-01"} <= skus,
          f"got {status}: {sorted(skus)[:6]}")

    before_shop = wallet_balance(base, ada)
    status, bought = call("POST", f"{base}/api/v1/shop/buy",
                          {"sku": "pop-golden-01", "quantity": 1}, token=ada,
                          headers={"Idempotency-Key": f"smoke-shop-{RUN}"})
    check("buying golden popcorn returns 201", status == 201, f"got {status}: {bought}")
    after_shop = wallet_balance(base, ada)
    check("the purchase debits the shelf price", after_shop < before_shop, f"{before_shop} -> {after_shop}")

    status, inventory = call("GET", f"{base}/api/v1/shop/inventory", token=ada)
    inv_items = inventory.get("items", [])
    golden = next((i for i in inv_items if i.get("catalog", {}).get("sku") == "pop-golden-01"), None)
    check("inventory records the purchase", status == 200 and golden is not None,
          f"got {status}: {inv_items}")

    # -- market -------------------------------------------------------------
    listing_id = None
    if golden:
        status, listed = call("POST", f"{base}/api/v1/market/listings",
                              {"inventoryItemId": golden["id"], "priceCents": 6500}, token=ada)
        check("listing an item returns 2xx", 200 <= status < 300, f"got {status}: {listed}")
        listing_id = listed.get("listingId")

    status, market = call("GET", f"{base}/api/v1/market")
    check("the market lists live offers", status == 200 and len(market.get("items", [])) >= 1,
          f"got {status}: {market}")

    if listing_id:
        if wallet_balance(base, tobi) < 6500:
            status, topup_buyer = call("POST", f"{base}/api/v1/wallet/topup", {"amountCents": 20000},
                                       token=tobi, headers={"Idempotency-Key": f"smoke-topup-tobi-{RUN}"})
            check("the buyer's wallet can be topped up", status == 201, f"got {status}: {topup_buyer}")
        seller_before = wallet_balance(base, ada)
        buyer_before = wallet_balance(base, tobi)
        status, sold = call("POST", f"{base}/api/v1/market/listings/{listing_id}/buy", None, token=tobi,
                            headers={"Idempotency-Key": f"smoke-market-buy-{RUN}"})
        check("buying a listing succeeds", 200 <= status < 300, f"got {status}: {sold}")
        seller_after = wallet_balance(base, ada)
        buyer_after = wallet_balance(base, tobi)
        check("the buyer pays the price", buyer_before - buyer_after == 6500,
              f"{buyer_before} -> {buyer_after}")
        check("the seller is credited minus a fee", 0 < seller_after - seller_before <= 6500,
              f"{seller_before} -> {seller_after}")
        check("the market takes a fee", seller_after - seller_before < 6500,
              f"seller gained {seller_after - seller_before} of 6500")

    # -- gifts --------------------------------------------------------------
    mira_before = call("GET", f"{base}/api/v1/gifts/received", token=mira)[1].get("items", [])
    status, gift = call("POST", f"{base}/api/v1/gifts",
                        {"toHandle": "mira", "sku": "flower-rose-01", "message": "For the balcony scene."},
                        token=ada, headers={"Idempotency-Key": f"smoke-gift-{RUN}"})
    check("sending a gift returns 201", status == 201, f"got {status}: {gift}")

    status, received = call("GET", f"{base}/api/v1/gifts/received", token=mira)
    mira_after = received.get("items", [])
    check("the gift shows in the recipient inbox", len(mira_after) == len(mira_before) + 1,
          f"{len(mira_before)} -> {len(mira_after)}")
    if mira_after:
        check("the gift carries the message", mira_after[0].get("message") == "For the balcony scene.",
              str(mira_after[0]))

    status, self_gift = call("POST", f"{base}/api/v1/gifts",
                             {"toHandle": "ada", "sku": "flower-rose-01"}, token=ada)
    check("a gift to yourself is refused", status in (400, 422), f"got {status}: {self_gift}")

    # -- ledger trail -------------------------------------------------------
    status, txns = call("GET", f"{base}/api/v1/wallet/transactions", token=ada)
    check("wallet history lists movements", status == 200 and len(txns.get("items", [])) >= 3,
          f"got {status}: {len(txns.get('items', []))} rows")

    # -- summary ------------------------------------------------------------
    passed = sum(1 for _, ok, _ in results if ok)
    total = len(results)
    print(f"\n{passed}/{total} checks passed\n")
    return 0 if passed == total else 1


if __name__ == "__main__":
    raise SystemExit(main())
