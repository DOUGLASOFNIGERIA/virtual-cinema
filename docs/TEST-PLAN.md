# Test plan

## Layers

| Layer | What runs | Command |
| --- | --- | --- |
| Unit | Go realtime tests (`internal/auth`, `internal/store`, `internal/hub`), Django checks, PHP lint | `go test ./...`, `manage.py check`, `php -l` per file |
| Backend smoke (identity) | 25 checks: signup → verify → login → refresh rotation/reuse → logout denylist → duplicates → handle | `scripts/smoke_identity.py` |
| Backend smoke (boxoffice) | 41 checks: catalog/search cache, showtimes, seat map, purchase + replay + double-book + pricing, shop + inventory + market + fee split + gift, wallet history; rerunnable | `scripts/smoke_boxoffice.py` |
| Backend smoke (realtime) | 46 checks: party CRUD, join by code + invite + accept + replay rejection, presence, activity, WebSocket ready/presence/chat/reactions/playback/ping, leave, end | `scripts/smoke_realtime.py` |
| Ledger invariants | `unbalanced=0`, `global_sum=0`, `overdrawn_users=0`, `balance_drift=0` after all smoke | `scripts/smoke_all.ps1` |
| Full regression | all of the above + root typecheck + build + e2e | `scripts/smoke_all.ps1`, `npm run typecheck`, `npm run build` |
| Browser e2e | Playwright Core + local Edge (or Chromium); real backend + live dev server | `scripts/web-e2e.mjs`, `scripts/watch-party-e2e.mjs`, `scripts/box-office-e2e.mjs`, `scripts/browser-smoke.mjs`, `scripts/live-e2e.mjs` |

Local e2e expects `scripts/dev.ps1 -Action start`, `migrate.ps1`, seeded demo
accounts (`ada`, `mira`, `tobi`, `staff`, password `Cinema!2345`, verified),
and `RATE_LIMIT_SCALE` raised for repeated runs. Box-office test purchases need
sufficient wallet; smoke/e2e top up only test wallets; never test against
production with real money or real member data.

## Coverage matrix (product requirements)

| Feature | React web | Vue party | Angular box | Backend | Browser e2e |
| --- | --- | --- | --- | --- | --- |
| **Signup** animated wizard: details → six-digit verify → welcome; handle check; password strength; timezone; resend; duplicate anti-enumeration | `Signup` | — | — | identity signup/verify/resend + SMTP; duplicate; rate limit | web e2e uses seeded account; smoke covers API |
| **Verification** six-digit, expiry, single-use, invalid attempts, rate limits; `CodeInput`; dev codes gated `DEV_EXPOSE_CODES` + `DEBUG` local | `CodeInput` | `JoinView` | — | identity verify + Turso verify codes + SMTP template; `CODE_INVALID`, `RATE_LIMITED` | smoke + e2e |
| **Login** animated; pending `EMAIL_NOT_VERIFIED` → resend + verify; error + reset links; `?next=` | `Login` | `Lounge`/`Join` inline sign-in | `LoginPage` (`returnUrl` safe) | login + `EMAIL_NOT_VERIFIED.details`, `INVALID_CREDENTIALS`, `ACCOUNT_SUSPENDED`; refresh rotation + denylist; session revoke on password change | web e2e + party e2e + box e2e |
| **Dashboard** animated stat cards, count-up wallet, parties, showtimes, gifts inbox, activity; loading/error/empty + retry; partial-failure banner | `Dashboard` | `Lounge` | `Home`, `Wallet`, `Orders` | `GET /me/*`, wallet, orders, activity, showtimes; `Promise.allSettled` tolerance | web e2e |
| **Movie list** animated grid; posters; genres; featured; pagination; skeletons; empty | `Catalog` | `Lounge` picker | `Films`, `Home`, `MovieDetail`? | `GET /movies`, genres, `hasMore`, `cached`, `isFeatured` | web e2e + box e2e |
| **Search** debounced; URL `?q=`; full-text + trigram typo; genre + sort; clear; loading + empty; `suggestions`; cache hit/miss | `Catalog`, `Landing`, `MoviePage` | picker filter | `Films` search | `MoviesController::index`, Turso cache, smoke `search marks a cache hit on repeat`, `search narrows` | web e2e `lantern`; smoke |
| **Movie page** hero animation; facts; synopsis; showtimes; host party prefilled; invite after create; related | `MoviePage` | `PartyRoom` `movieId` | `Films`, `Showtime`, `MovieDetail`? | `GET /movies/{idOrSlug}`; `movieId` forwarded | web e2e |
| **Inviting** party code + 8-char invite; shareable `${APP_LINKS.party}/join/:token`; `InvitePanel` copy; any member may create; `/join/:token` preview + accept; `joinByCode`; per-member guest; `party_joined`/`invite_accepted` activity; SMTP is verification only | `Party`, `Parties`, `MoviePage`, `Dashboard` `InvitePanel`; React `/parties`, `/movies` | `JoinView`, `PartyRoomView` invite modal; `/join/:token`; `/party/:id`; `partyShareLink` | — | realtime `POST /parties/{id}/invites`, `GET /invites/{token}`, `POST /invites/{token}/accept`, `POST /parties/join`, `createInvite`, expiry, max uses, replay rejection | party e2e; realtime smoke; web party creation + invite panel |
| **Chatting** animated composer; live chat; persisted transcript; pagination `nextBefore`; own/other/system/gift; typing; reactions (floating + emoji); presence avatars + states; presence animation; `party` events; connection state; reconnect; ready/pong; kind=gift; safe rendering (no `v-html` / `dangerouslySetInnerHTML`) | — | `PartyRoomView` | — | realtime WebSocket + Mongo `chat_messages`, `presence`, `party_events`; `kind`, `seq`, ordering; rate limit; `maxMessageLen`; CSWSH origin checks; per-connection caps | party e2e round-trip; realtime smoke; reconnection manual |
| **Ticketing** animated showtimes; live seat map; free/selected/blocked/taken; multi-select ≤ 10; totals; shortfall + top-up prompt; retry after `INSUFFICIENT_FUNDS`; `requiredCents`; `balanceCents`; sold-out; `saleClosed`; purchase; reveal animated stubs + QR token; seat holds; idempotency replay; `orders` + `order-detail`; order kind `ticket`; `tickets.qrToken`; `SEAT_TAKEN`; `seat outside room`; already-taken; insufficient stock; `replayed`; `MAX_SEATS`; `MIN_TOPUP`; `MAX_TOPUP`; wallet adoption; balance sync; sold seat refresh | — | `ShowtimePage`, `Orders`, `OrderDetail`, `Wallet`, `Home`, `Films` | `ShowtimesController`, `OrdersController`, `Seat` schema, atomic insert `FOR UPDATE`; `orders.tickets` + `ledger_postings` balanced; triggers; per-showtime `seat_row/col` unique on live tickets; `idempotency_keys` replay; seat map `blocked`; `saleClosed` `cancelled|ended`; `streamUrl`; order replayed | box e2e purchase; smoke full lifecycle + replay + refusals + ledger |
| **Golden popcorn** `pop-golden-01`, `isGolden`, `popcorn`, price, `isResellable`, `resaleFloorCents`, `isGiftable`; shop buy; inventory `held` serial; gift + market; glyph | gift inbox + party `ShopCard` | gift panel + playback `gift` | `Shop`, `Market`, `Wallet`, `Orders`; shop `filter=golden`, `kind=popcorn` | `ShopController`, catalog seed `pop-golden-01`, `pop-caramel-01`, `kind=popcorn`, `inventory_items`, balanced `shop_purchase` + sales tax | box e2e golden popcorn; smoke buying golden popcorn; Vue gift panel |
| **Drinks** `kind=drink`, `drink-sparkling-01`, `drink-ember-01`; shop buy + resell + gift + market | Vue `ShopCard` `kind=drink` | gift `isGiftable` | `Shop` `filter=drink` | catalog + shop + market + gift pipelines shared; `kind=drink` preserved | box e2e drinks presence; smoke shop |
| **Flowers** `kind=flower`, `flower-peony-01`, `flower-rose-01`, Midnight Rose; shop buy + resell + gift + market; gift glyph | Vue `🌹` fallback; web `GiftRef.glyph` | `sendGift` `🌹` reactions | `Shop` `filter=flower`, `Market` `kind=flower`, `Orders` | catalog + `kind=flower`; market/gift kind propagation | box e2e flower presence; smoke gifts; Vue gift |
| **Rings** `kind=ring`, `ring-silver-01`, `ring-eternal-01`, Eternal Ring, `resaleFloorCents`, `acquiredForCents`; shop buy + resell + gift + market | web gift `kind=ring` rendering | `sendGift` `💍` reaction | `Shop` `filter=ring`, `Market` `kind=ring`, `Orders` | catalog + `kind=ring`; fee split; `resaleFloorCents`; price validation `priceCents < floor` | box e2e ring presence; smoke shop/market |
| **Selling** list `held` resellable inventory; price input; floor hint; suggested price; `resaleFloorCents`; `acquiredForCents`; listing `active/listed`, `mine`, `serial`, `sold`, `cancelled`, `soldAt`; `expiresAt`; `createdAt`; `seller`; withdraw; buy listing; fee split `MARKET_FEE_BPS`; `market_fee`; `market_purchase`; treasury; `already listed`; `not owner`; `not resellable`; `price too low`; `listing expired`; `cannot buy own listing`; `listing not found`; `listing sold`; `listing cancelled`; insufficient funds | web invite-style shop links | `ShopCard.isResellable` inventory + gift inventory item; `sendGift` `inventoryItemId` | `Market`, `Shop`, `Wallet`, `Orders` | `MarketController` `list/buy/cancel/mine`, inventory `held→listed→held(owner=buyer)`, `market_listings` `active/sold/cancelled`, ledger `market_fee`, fee arithmetic; cancel returns `held` | box e2e sell form; smoke list→buy→seller-credit→fee→mine |
| **Buying** shop + market + tickets + gifts; `Idempotency-Key`; replay; `replayed`; `quantity`; `stock`; `orderId`; `order`; `wallet` adoption; `wallet.balanceCents` update; `INSUFFICIENT_FUNDS`; `INSUFFICIENT_STOCK`; `PAYMENT_FAILED`?; `already taken`; `sale closed`; balance checks; `CURRENCY` | web `api` auto key; party `api.gifts.send`; `money()` | `WalletService.adopt`, `refresh`; `Shop`, `Market`, `Showtime`, `Orders`; `asUiError`; `money`; `newIdempotencyKey`; `dollarsToCents` | `Ledger` insert trigger; `Idempotency` per endpoint; transaction `FOR UPDATE`; `accounts.balance` no overdraft; `market_fee`; order `kind`, `subtotalCents`, `feeCents`, `totalCents`, `currency`, `status`; `shop_purchase`, `market_purchase`, `market_fee`, `ticket_purchase`, `gift_purchase`, `topup`, `refund`, `grant` | box e2e; smoke replay + amounts + ledger invariants |
| **Animations** shared tokens + keyframes; reduced motion. React curtain, page transitions, hero, cards, wizard, count-up, modal, chat, presence; Vue curtains, page transitions, floating reactions, gift burst, `vc-animate-up`, list/modal transitions; Angular curtain, `vc-animate-up`, `vc-fade-up`, seat select, ticket reveal, coin spin, shop/market/order entrances, marquee | `@tokens`; framer-motion `@vc/*` | `@tokens`; CSS `vc-*`; transitions | `@tokens`; `CurtainComponent`, CSS | API has no animation surface; test DOM classes + reduced-motion CSS + visual screenshot (when image-capable harness) | e2e checks render + console; screenshots saved under `.data/screens/` (not committed) |

Legend: `?` marks a page that exists in route table or contract but was not part
of the smoke matrix verified in this checkpoint; check routes before claiming.

## Known environment limits

- No image-capable viewer in this harness; rendering checks are DOM + console,
  not visual pixel diffs. Screenshots are still captured by `scripts/browser-smoke.mjs`.
- `GITHUB_TOKEN`, Vercel token, SMTP Gmail app password, Turso cloud credentials,
  production Postgres/Mongo, real payment provider keys are **not** present;
  SMTP verification runs against `DEV_EXPOSE_CODES` locally; payments are
  internal ledger top-ups (`wallet.topup`) rather than an external processor;
  deploy + repo-publish + real-mail tests are pending user-supplied secrets.
- Windows PowerShell 5.1 (not PowerShell 7): use `npm.cmd` / `npx.cmd`, avoid
  `&&` / `||`, remember `$pid` is reserved; run ps1 with
  `powershell -ExecutionPolicy Bypass -File ...`. Bare `npm` can hit
  `UnauthorizedAccess`. Network is flaky: retry npm `--fetch-retries`,
  pip `--retries`, `curl --retry`, Go `GOPROXY=https://goproxy.io,direct`.

## Regression policy

Any change to shared contracts requires `npm run typecheck`, `npm run build`,
all backend smoke, all three browser e2e, and ledger invariants. Any change to
ledger postings adds an invariant check. Never lower a test to make it pass; if a
check itself is wrong, fix it openly. Secrets in tests must use generated
values; no real member data; no test against production.
