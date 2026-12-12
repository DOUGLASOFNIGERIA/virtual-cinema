# Virtual Cinema — Architecture

Virtual Cinema is a shared viewing product: you pick a film, book seats, open a
party, invite the people you love, and send them popcorn, drinks, flowers and
rings while the film runs.

It is built as **one product across three runtimes**. Each runtime owns a
distinct concern and talks to the others over a single HTTP contract, so no
runtime is decorative.

```
                        ┌──────────────────────────────┐
   React (member app)   │  apps/web         :5173      │
   Vue   (party widget) │  apps/watch-party :5174      │
   Angular (box office) │  apps/box-office  :5175      │
                        └──────────────┬───────────────┘
                                       │  JSON / WebSocket over HTTPS
        ┌──────────────────────────────┼──────────────────────────────┐
        │                              │                              │
┌───────▼────────┐            ┌────────▼────────┐            ┌────────▼─────────┐
│ identity       │            │ realtime        │            │ boxoffice        │
│ Django 6.1.4 + DRF │            │ Go 1.27         │            │ PHP 8.4          │
│ :8000          │            │ :8080           │            │ :8081            │
│                │            │                 │            │                  │
│ signup         │            │ parties         │            │ movies + search  │
│ SMTP verify    │            │ invites         │            │ showtimes        │
│ login / JWT    │            │ presence        │            │ tickets          │
│ profile        │            │ chat fan-out    │            │ wallet + ledger  │
│                │            │ WebSocket hub   │            │ market + gifts   │
└───────┬────────┘            └────────┬────────┘            └────────┬─────────┘
        │                              │                              │
        │  ┌───────────────────────────┼───────────────────────────┐  │
        │  │                           │                           │  │
   ┌────▼──────┐              ┌─────────▼────────┐          ┌───────▼──▼───────┐
   │PostgreSQL │              │ MongoDB          │          │ Turso (libSQL)   │
   │17         │              │ 9.0              │          │ edge persistence │
   │           │              │                  │          │                  │
   │ users     │              │ chat_messages    │          │ verify_codes     │
   │ movies    │              │ party_events     │          │ invite_tokens    │
   │ showtimes │              │ presence         │          │ session_denylist │
   │ tickets   │              │ activity_feed    │          │ search_cache     │
   │ ledger    │              │                  │          │ object_meta      │
   │ inventory │              │                  │          │ rate_counters    │
   └───────────┘              └──────────────────┘          └──────────────────┘
```

## Why three runtimes

| Concern | Runtime | Reason it is the right tool |
| --- | --- | --- |
| Identity, email verification, credential lifecycle | **Django** | Batteries-included email, password hashing, migrations, and the most mature transactional-email story of the three. |
| Party rooms, presence, chat fan-out | **Go** | Long-lived WebSockets with thousands of concurrent connections and a goroutine-per-connection fan-out hub. A request/response runtime is the wrong shape here. |
| Catalog, ticketing, wallet, market | **PHP** | The money and inventory surface. Plain PDO + explicit SQL keeps the double-entry ledger auditable line by line, with no ORM magic between the code and the balance. |

## Data ownership

One rule: **a service writes only the tables it owns.** Cross-domain reads go
through the owning service's HTTP API.

| Store | Owner | Tables / collections |
| --- | --- | --- |
| PostgreSQL `public.users`, `refresh_tokens` | identity | identity |
| PostgreSQL `parties`, `party_members` | realtime | parties |
| PostgreSQL `movies`, `genres`, `rooms`, `showtimes`, `tickets`, `orders`, `catalog_items`, `inventory_items`, `market_listings`, `gifts`, `accounts`, `ledger_*` | boxoffice | commerce |
| MongoDB `chat_messages`, `party_events`, `presence`, `activity` | realtime | ephemeral + conversational |
| Turso | shared edge layer | low-latency, short-TTL, globally-read keys |

Foreign keys across domains exist for referential integrity, but the writing
service is still singular. This is documented per table in the migrations.

## Money model (the part that must not be wrong)

The wallet is a **double-entry ledger**. There is no `UPDATE balance` anywhere
in application code.

- Every movement is a `ledger_transaction` with two or more `ledger_postings`
  that must sum to exactly zero (enforced by a deferred constraint trigger).
- `accounts.balance` is a rollup maintained by an insert trigger on postings.
- `balance >= 0` is a table `CHECK`, so an overdraft is a database error, not a
  business-logic guess.
- All amounts are **integer minor units** (`bigint`). No floats touch money.
- Every mutating commerce endpoint takes an `Idempotency-Key`; a replay returns
  the original result instead of double-charging.

Business flows:

| Flow | Postings |
| --- | --- |
| Top up | `treasury -amount`, `user +amount` |
| Buy ticket / item | `user -price`, `house +price` |
| Resale | `buyer -price`, `house +fee`, `seller +(price - fee)`, ownership moves |
| Gift | no postings — ownership transfer only |

## Edge layer (Turso)

Turso holds data whose access pattern is *fast, short-lived, and globally read*:

- `verify_codes` — hashed 6-digit email codes with TTL
- `invite_tokens` — party invite slugs resolvable at the edge before hitting a service
- `session_denylist` — revoked `jti`s checked on every request
- `search_cache` — movie search results, TTL-bound
- `object_meta` — uploaded artwork metadata (the storage record of record)
- `rate_counters` — fixed-window counters

### Local Turso on Windows

Turso publishes no Windows server binary. Rather than fake the layer, the
clients speak the **real Hrana `/v2/pipeline` HTTP protocol** that Turso Cloud
uses, and `services/edge-sim` serves that exact protocol locally on top of
SQLite. Development therefore exercises the production wire format and the
production client code; only the storage engine underneath differs (SQLite vs
libSQL). Point `TURSO_URL` at a cloud database and nothing in the service
changes.

## Auth

- RS256 JWTs. **identity** holds the private key and signs; **realtime** and
  **boxoffice** verify with the public key only. No shared secret is copied
  across runtimes.
- Access token: 15 minutes. Refresh token: 30 days, rotated on every use, with
  reuse detection that revokes the whole family.
- Access tokens carry `jti`; revocation writes to the Turso denylist so a
  logout is effective immediately across all three services.
- Roles: `member`, `host`, `boxoffice`, `admin`.

## Repository layout

```
apps/web              React 19 + Vite + TypeScript member app
apps/watch-party      Vue 3 party widget (chat, invites, gifting)
apps/box-office       Angular 20 operations console
packages/contracts    generated types + OpenAPI document (single API contract)
services/identity     Django 6.1.4 + DRF  (port 8000)
services/realtime     Go 1.27         (port 8080)
services/boxoffice    PHP 8.4         (port 8081)
services/edge-sim     Go, local Hrana-protocol Turso stand-in (port 8088)
db/postgres           numbered SQL migrations + seed
db/mongo              collection validators + indexes
db/turso              edge schema
scripts               toolchain bootstrap, dev runner, migrate, test, deploy
docs                  architecture, API, operations, test plan
```

## Runtime topology (production)

Vercel hosts the three frontends plus the PHP service (serverless function
adapter). Django and Go run as containers on any long-lived host, because
WebSockets and Django's email worker both need persistent processes.
`docs/OPERATIONS.md` covers the deployment matrix.
