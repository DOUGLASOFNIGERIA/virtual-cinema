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

**Vercel** hosts `apps/web`, `apps/watch-party`, `apps/box-office` (three
projects, one per app; root `npm run build:web|party|boxoffice`, output
`apps/*/dist`, SPA rewrites to `/index.html`). Point `VITE_*` / `public/config.js`
at the public service URLs; add those origins to `CORS_ALLOWED_ORIGINS`,
`REALTIME_ALLOWED_ORIGINS`, `ALLOWED_HOSTS`, and identity `CORS_ALLOWED_ORIGINS`.

**PHP boxoffice** is written to run on a long-lived PHP 8.4 process and can be
adapted to Vercel serverless (`api/index.php` adapter, `vercel.json`); native
extensions needed: `pdo_pgsql`, `openssl`. Public key in `JWT_PUBLIC_KEY_PATH`.
No Composer packages required.

**Django identity** needs a long-lived WSGI/ASGI host (Gunicorn/Uvicorn +
reverse proxy, TLS); `DATABASE_URL`, `TURSO_URL`, SMTP, JWT private key; run
`manage.py check`, collect static assets; `DEBUG=false`, `ALLOWED_HOSTS` set.
Migrations are raw SQL applied separately. No domain `migrate`.

**Go realtime** needs a long-lived host (or any platform that runs the
`bin/realtime` binary); Postgres + Mongo + Turso reachable; `JWT_PUBLIC_KEY_PATH`;
WebSocket-capable proxy (do not buffer `/ws/...`; forward `Upgrade`/`Connection`,
`X-Forwarded-*`, and disable response buffering; honour `Hijack`).

**PostgreSQL** managed 17; **MongoDB** managed 8+; **Turso** cloud libSQL
(`TURSO_URL`, `TURSO_AUTH_TOKEN`) replacing `edge-sim`.

### GitHub + Vercel commands (credentials supplied at deploy time only)

```powershell
git remote add origin https://github.com/<org>/<repo>.git
git add .
git commit -m "Virtual Cinema"
git push -u origin main                     # requires GITHUB_TOKEN / gh auth login

npx.cmd vercel@latest login                 # or VERCEL_TOKEN
npx.cmd vercel@latest link
npx.cmd vercel@latest --prod                # apps/web
# repeat for apps/watch-party + apps/box-office with matching root directories
```

No tokens, app passwords, keys or `.env` files are committed; `.gitignore`
excludes `.env*`, `*.pem`, `.data/`, `tools/`.
