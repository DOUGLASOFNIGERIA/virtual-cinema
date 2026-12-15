# Operations

## Local environment

Required environment (`.env`, never committed; `.env.example` is the template):

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL DSN. Local: `postgresql://vc_app:vc_app@127.0.0.1:55432/virtualcinema` |
| `POSTGRES_*` / `PG*` | Local cluster provisioning for `scripts/db-up.ps1` |
| `MONGO_URL`, `MONGO_DB` | Mongo connection. Local: `mongodb://127.0.0.1:27017`, `virtualcinema` |
| `TURSO_URL`, `TURSO_AUTH_TOKEN` | Production Turso/libSQL. Locally `EDGE_SIM_URL=http://127.0.0.1:8088` serves Hrana `/v2/pipeline` backed by SQLite |
| `JWT_PRIVATE_KEY_PATH`, `JWT_PUBLIC_KEY_PATH`, `JWT_KEY_ID` | RS256 key material. Identity holds the private key; realtime + boxoffice verify with the public key only. Local keys are auto-provisioned under `.data/keys/`. |
| `EMAIL_HOST`, `EMAIL_PORT`, `EMAIL_HOST_USER`, `EMAIL_HOST_PASSWORD`, `EMAIL_USE_TLS`, `EMAIL_USE_SSL`, `DEFAULT_FROM_EMAIL` | SMTP. See *SMTP with a Gmail app password*. Locally `DEV_EXPOSE_CODES=true` returns codes in the API. |
| `SECRET_KEY`, `DEBUG`, `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS` | Django hardening. `CORS_ALLOWED_ORIGINS` lists every browser origin allowed to call all services. |
| `REALTIME_ALLOWED_ORIGINS` | Origins allowed to open WebSockets. Keep in sync with `CORS_ALLOWED_ORIGINS`. |
| `LEDGER_CURRENCY` | Single-currency ledger (default `USD`). |
| `MARKET_FEE_BPS`, `SHOP_SALES_TAX_BPS` | Marketplace fee + shop tax in basis points. |
| `RATE_LIMIT_SCALE` | Multiplies per-IP rate limits. `1` in production; higher locally. |
| `APP_LINKS_*`, `VITE_*`, `VC_*`, `window.__VC_CONFIG__` | Front-end service URLs per app. |

Front-end URLs

- React `apps/web`: `VITE_IDENTITY_URL`, `VITE_BOXOFFICE_URL`, `VITE_REALTIME_URL`, `VITE_APP_LINKS_*`
- Vue `apps/watch-party`: `VITE_IDENTITY_URL`, `VITE_BOXOFFICE_URL`, `VITE_REALTIME_URL`, `VITE_WEB_URL`, `VITE_BOXOFFICE_APP_URL`
- Angular `apps/box-office`: `public/config.js` (`window.__VC_CONFIG__`) or compiled `environment`; keys `identityUrl`, `boxofficeUrl`, `realtimeUrl`, `watchPartyUrl`, `webUrl`

## SMTP with a Gmail app password

Virtual Cinema sends one six-digit verification code per signup/resend; no other mail.

1. Enable 2-Step Verification on the Google account.
2. Create an **app password** (Google Account → Security → App passwords), named `Virtual Cinema`.
   Do not use the account login password. The app password is a secret; supply it
   only through the environment / secret store. It is never written to this repo
   and never shared in conversation or logs.
3. Configure:

```ini
EMAIL_BACKEND=django.core.mail.backends.smtp.EmailBackend
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=587
EMAIL_USE_TLS=true
EMAIL_USE_SSL=false
EMAIL_HOST_USER=you@gmail.com
EMAIL_HOST_PASSWORD=<gmail app password, 16 chars, spaces removed>
DEFAULT_FROM_EMAIL=Virtual Cinema <you@gmail.com>
DEV_EXPOSE_CODES=false
```

4. Revoke the app password in Google after rotating or decommissioning.

## Database

- Single source of truth: `db/postgres/migrations/0001_*.sql …`, forward-only, numbered. Apply with
  `scripts/migrate.ps1` (`-Reset` drops/recreates — **destructive, local only**). Django runs with
  `MIGRATION_MODULES` disabled; `managed = False` on domain tables.
- Postgres listens on **55432** locally; provisioned cluster `tools/pgsql`, superuser `postgres` /
  app `vc_app`. Binaries are not on PATH.
- Ledger invariants (checked by `scripts/smoke_all.ps1`):

```sql
SELECT count(*) FROM (SELECT tx_id FROM ledger_postings GROUP BY tx_id HAVING sum(amount) <> 0) unbalanced;                                  -- = 0
SELECT coalesce(sum(amount), 0) FROM ledger_postings;                                                                                       -- = 0
SELECT count(*) FROM accounts WHERE owner_type = 'user' AND balance < 0;                                                                     -- = 0
SELECT count(*) FROM accounts a
       LEFT JOIN ledger_postings p ON p.account_id = a.id
       GROUP BY a.id, a.balance
       HAVING a.balance <> coalesce(sum(p.amount), 0);                                                                                       -- = 0 rows
```

- Ledger: append-only `ledger_transactions` + `ledger_postings` (`amount` integer
  minor units; positive = credit, negative = debit; every `tx_id` sums to zero;
  a deferred constraint trigger checks it; insert trigger maintains
  `accounts.balance`; user accounts cannot overdraw). Money is integer minor
  units; never store floats.

- Mongo collections + validators: `db/mongo/init.js`; created programmatically at realtime startup.
- Turso schema: `db/turso/schema.sql`. Local `edge-sim` persists SQLite at `.data/edge.db`.

## Backups

```powershell
tools\pgsql\bin\pg_dump.exe -h 127.0.0.1 -p 55432 -U postgres -w virtualcinema > backup.sql
```

Mongo: `mongodump`. Turso: provider snapshot. Ledger restore must preserve
`ledger_postings` immutability; never edit balances directly — always post
balanced `ledger_postings` (with a `ledger_transactions` row) and let the
insert trigger recompute `accounts.balance`.

## Release checklist

1. `npm.cmd run typecheck`, `npm.cmd run build`
2. `scripts/smoke_all.ps1` against a restarted stack
3. Browser e2e: `scripts/web-e2e.mjs`, `scripts/watch-party-e2e.mjs`, `scripts/box-office-e2e.mjs`
4. Apply new `db/postgres/migrations/*.sql` **before** rolling services; keep
   migrations backward-compatible for one release or roll back code first.
5. Rotate `JWT_PRIVATE_KEY_PATH` keys (publish new `JWT_KEY_ID`, keep previous
   public key accepted until tokens expire) only with care.

## Deployment

One Vercel project (**virtual-cinema-web**) serves the whole product at
**https://virtual-cinema-web-zeta.vercel.app**:

| Path | What | Runtime |
| --- | --- | --- |
| `/` | React member app | static |
| `/party/` | Vue watch-party room | static |
| `/boxoffice/` | Angular box office | static |
| `/identity-api/*` | Django identity | `@vercel/python` function |
| `/boxoffice-api/*` | PHP box office | `vercel-php@0.9.0` function |

- **PostgreSQL**: Neon, provisioned through the Vercel Marketplace
  (`vercel install neon`) and connected to the project. Schema and demo data
  come from `db/postgres/migrations`; `scripts/seed_demo.py` sets the demo
  password hashes (`DATABASE_URL=<neon>` when run against the cloud copy).
- **Turso**: `vercel install tursocloud/database`. Vercel requires the
  marketplace terms to be accepted in a browser once; after that the install
  is non-interactive. Until Turso Cloud is provisioned, `TURSO_URL` points at the
  project's own `/edge-api` - a Hrana v2 endpoint (`services/edge-pg`) backed by
  the `edge` schema of the PostgreSQL database (migration `0008_edge_schema.sql`).
  The three services speak the same protocol either way.
- **MongoDB** is not offered on the Vercel Marketplace; the Go realtime
  service keeps its document store.

### Realtime (WebSocket) limit

Vercel Functions **cannot host the Go WebSocket hub**: the Go runtime exposes
no `http.Hijacker` (verified: an upgrade request returns 501), while Node.js
functions can switch protocols. The Go realtime service therefore runs on a
long-lived host (this machine in development, behind a Cloudflare quick
tunnel) while identity and the box office run on Vercel. Porting the hub to a
Node function is the only fully-Vercel path.

### Environment variables on the Vercel project

`DATABASE_URL` (Neon), `TURSO_URL` (+ `TURSO_AUTH_TOKEN`), `APP_ENV=production`,
`DJANGO_SECRET_KEY`, `JWT_PRIVATE_KEY_PEM` (identity only),
`JWT_PUBLIC_KEY_PEM` (identity + box office), `ALLOWED_HOSTS`,
`IDENTITY_URL_PREFIX=/identity-api`, `BOXOFFICE_URL_PREFIX=/boxoffice-api`,
`DEV_EXPOSE_CODES=true` while SMTP is not configured, and
`EMAIL_HOST*` / `DEFAULT_FROM_EMAIL` once the Gmail app password exists.

### Republishing

```powershell
# one command: builds all three front ends, assembles the functions, deploys,
# and re-points the public alias
powershell -ExecutionPolicy Bypass -File scripts/deploy-vercel.ps1 `
    -RealtimeUrl https://<current-realtime-tunnel>.trycloudflare.com
```

`scripts/live-e2e.mjs` then checks the live origin end to end (sign-in,
catalogue, party chat over the WebSocket, box-office purchase, shared session).

### Git

The repository is public: **https://github.com/DOUGLASOFNIGERIA/virtual-cinema**
(`main`). Deployment is from the working tree through the Vercel CLI, not from
Git pushes.

No tokens, app passwords, keys or `.env` files are committed; `.gitignore`
excludes `.env*`, `*.pem`, `.data/`, `tools/`.
