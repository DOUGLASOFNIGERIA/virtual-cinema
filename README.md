# Virtual Cinema

Watch films with the people you love. Virtual Cinema is one product across three
runtimes, three front ends, and three kinds of persistence:

| Layer | Technology | What it owns |
| --- | --- | --- |
| `apps/web` | React + Framer Motion | Member lobby: signup, verification, login, dashboard, movie list, search, parties, invites, wallet gifts inbox |
| `apps/watch-party` | Vue 3 + Vue Router | Live room: presence, chat, reactions, gifts, shared playback, invites |
| `apps/box-office` | Angular 22 | Ticketing: showtimes, live seat maps, orders, concessions (golden popcorn, drinks, flowers, rings), resell market, wallet |
| `services/identity` | Django + DRF | Accounts, SMTP email verification, RS256 JWT access + refresh rotation, handles, sessions |
| `services/realtime` | Go | Watch parties, invites, presence, WebSocket chat/reactions/playback, activity feed |
| `services/boxoffice` | PHP 8.4 (no framework) | Movies + full-text search, showtimes, ticket sales, double-entry wallet ledger, shop, market, gifts |
| `db/postgres` | PostgreSQL 17 | Relational core, ledger invariants, raw SQL migrations (source of truth) |
| `db/mongo` | MongoDB | Chat, presence, party events, activity (JSON documents) |
| `db/turso` | Turso / libSQL (local Hrana `edge-sim`) | Verification codes, invite tokens, session denylist, search cache, rate counters |
| `packages/contracts` | TypeScript | Shared wire types + typed API client + OpenAPI |
| `packages/design-system` | CSS | Shared design tokens + keyframes |

See `docs/ARCHITECTURE.md`, `docs/API.md`, `docs/OPERATIONS.md`, `docs/TEST-PLAN.md`.

## Quick start (Windows)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\setup-toolchain.ps1   # once: portable PHP/Postgres/Mongo
Copy-Item .env.example .env                                            # once; fill secrets when available
powershell -ExecutionPolicy Bypass -File scripts\migrate.ps1 -Reset    # once: schema + seed

# full stack (Postgres + Mongo + edge-sim + identity + boxoffice + realtime)
powershell -ExecutionPolicy Bypass -File scripts\dev.ps1 -Action start

# front ends (three terminals, or run in background)
npm.cmd install
npm.cmd run dev:web        # http://127.0.0.1:5173  React member app
npm.cmd run dev:party      # http://127.0.0.1:5174  Vue party room
npm.cmd run dev:boxoffice  # http://127.0.0.1:5175  Angular box office
```

Demo accounts (all verified, password `Cinema!2345`, timezone `Africa/Lagos`):
`ada`, `mira`, `tobi`, `staff` at `<handle>@virtualcinema.example`.

## Live site

**One URL for everything: https://virtual-cinema-web-zeta.vercel.app**

- `/` member lobby (React) · `/party/` watch party room (Vue) · `/boxoffice/` box office (Angular)
- All three apps share one origin, so the `vc.session` sign-in carries across them.

The back end runs on the development machine and is published through
ephemeral Cloudflare quick tunnels by `scripts/live-tunnel.ps1` (re-run it after
a machine restart). Durable hosting still needs hosted PostgreSQL, MongoDB and
Turso plus long-lived hosts for Django, Go and PHP; see `docs/OPERATIONS.md`.

## Tests

```powershell
powershell -ExecutionPolicy Bypass -File scripts\smoke_all.ps1   # identity 25 + boxoffice 41 + realtime 46 + Go + ledger
npm.cmd run typecheck
npm.cmd run build

# browser end-to-end (local Edge, Playwright Core; dev servers + backend running)
node scripts\web-e2e.mjs
node scripts\watch-party-e2e.mjs
node scripts\box-office-e2e.mjs
node scripts\browser-smoke.mjs
```

## Layout

```
apps/                 web (React) · watch-party (Vue) · box-office (Angular)
services/             identity (Django) · realtime (Go) · boxoffice (PHP) · edge-sim (Go)
packages/             contracts · design-system
db/postgres/migrations  raw SQL, numbered, forward-only
db/mongo/             documented collections + validators
db/turso/             edge schema
scripts/              toolchain, db, migrate, dev, smoke, e2e
docs/                 architecture · API · operations · test plan
```

## Deployment

Vercel hosts the three front ends; PHP, Django, and Go need long-lived hosts.
See `docs/OPERATIONS.md`. **Secrets are read from environment variables; nothing
sensitive belongs in this repository.** Gmail app passwords, `GITHUB_TOKEN`, and
Vercel tokens are supplied at deploy time only.
