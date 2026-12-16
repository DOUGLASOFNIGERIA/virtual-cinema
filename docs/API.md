# API

**`packages/contracts` is authoritative**: `src/types.ts` (wire shapes),
`src/api.ts` (typed client + every endpoint + `openPartySocket`), `openapi.yaml`
(OpenAPI sketch). Apps import `@contracts`. Do not invent endpoints.

All services speak JSON. Base URLs locally: identity `http://127.0.0.1:8000`,
boxoffice `http://127.0.0.1:8081`, realtime `http://127.0.0.1:8080`.

## Conventions

- Auth: `Authorization: Bearer <accessToken>` (RS256 JWT, 15 min) + `refreshToken`
  rotation (30 days; reuse revokes the family). Refresh: `POST /api/v1/auth/refresh`
  → new `{accessToken, refreshToken}`. Logout denylists `jti` in Turso
  (fail-open with loud logging).
- Session storage key `vc.session` (per origin). Client auto-refreshes on 401.
- Mutations require `Idempotency-Key` on commerce + `POST /api/v1/orders/*`,
  `POST /api/v1/shop/buy`, `POST /api/v1/market/listings/:id/buy`,
  `POST /api/v1/wallet/topup`, `POST /api/v1/gifts`. Replays return the original
  result, never double-charge. Keys are generated per attempt; retried identical
  requests reuse the key; retrying with a *different* body on the same key is
  rejected.
- Errors: `{ error: { code, message, requestId?, details? } }` (exact field names
  per service; `ApiError { status, code, message, details, requestId }` on the
  client). Common codes: `UNAUTHORIZED`, `FORBIDDEN`, `NOT_FOUND`, `CONFLICT`,
  `VALIDATION`, `RATE_LIMITED`, `INSUFFICIENT_FUNDS`, `INSUFFICIENT_STOCK`,
  `SEAT_TAKEN`, `SEAT_INVALID`, `SALE_CLOSED`, `NOT_MEMBER`, `NOT_HOST`,
  `PARTY_FULL`, `INVALID_INVITE`, `EMAIL_TAKEN`, `HANDLE_TAKEN`,
  `INVALID_CREDENTIALS`, `EMAIL_NOT_VERIFIED`, `CODE_INVALID`, `ACCOUNT_SUSPENDED`.
- `X-Request-Id` accepted + echoed; `X-Response-Time` on responses.
- Money: integer minor units (`amountCents`, `priceCents`, `balanceCents`,
  `subtotalCents`, `feeCents`, `totalCents`); `currency` (ledger single-currency).
- `Idempotency-Key`, `Authorization`, `Cookie`, `Set-Cookie`, secrets in logs /
  commits are forbidden; CORS `Access-Control-Allow-Origin` echoes only allowed
  origins; allowed headers `authorization,content-type,idempotency-key,x-request-id,x-client`.

## Identity (Django, `/api/v1/auth/*`, `/api/v1/me/*`)

| Method | Path | Notes |
| --- | --- | --- |
| POST | `/auth/signup` | `{email,password,displayName,handle?,timezone?}` → 201 `{userId?,message,devCode?}`. Anti-enumeration; duplicate → 201 without `devCode`. Handle regex `^[a-z0-9_]{3,24}$`; password ≥ 10. |
| POST | `/auth/verify-email` | `{userId?,email?,code}` six-digit → `Session` |
| POST | `/auth/resend-code` | `{email}` → `{message,devCode?}` |
| POST | `/auth/login` | `{email,password}` → `Session`; `EMAIL_NOT_VERIFIED.details.{email,canResend}` |
| POST | `/auth/refresh` | `{refreshToken}` → `Session` |
| POST | `/auth/logout` | `{refreshToken?}` |
| GET | `/auth/me` | `User` |
| PATCH | `/auth/me` | display name / handle / timezone |
| POST | `/auth/password/forgot`, `/auth/password/reset`, `/auth/password/change` | recovery + step-up change |
| GET | `/auth/handle-available?handle=` | `{available}` |
| GET | `/me/...` | profile, activity (realtime serves activity) |

`Session { accessToken, refreshToken, expiresIn, user }`. `User { id, email,
displayName, handle, timezone, isVerified, isStaff, createdAt }`.
Signup verification emails are SMTP six-digit codes; development
(`DEV_EXPOSE_CODES`, local only) returns `devCode`. Verification codes + rate
counters are Turso; verify-code invalidation on resend.

## Box office (PHP, `/api/v1/*`)

**Movies + search**
- `GET /movies` `{query?,genre?,sort?,page?,limit?}` → `{items: MovieCard[], hasMore, cached, ...}`;
  `sort` ∈ `featured,relevance,newest,rating,title,runtime`; Postgres full-text +
  trigram fallback, typo tolerance; Turso search cache.
- `GET /movies/{idOrSlug}` → `{movie, showtimes}`; `movie` `MovieDetail` + `genres`, `cast`, `credits`…
  Every movie carries `streamUrl` (HLS `.m3u8` preferred for adaptive bitrate, or MP4),
  plus `director`, `country`, `language` and `originalTitle` when known (enriched
  from Wikidata; null instead of guessed).
- `GET /movies/{idOrSlug}/...` related.

**Showtimes + ticketing**
- `GET /showtimes` `{movieId?,roomId?,from?,to?,limit?}` → `{items}`; showtime
  `startsAt` Postgres `timestamptz` string; parse `.replace(" ","T")`.
- `GET /showtimes/{id}` → `{showtime: ShowtimeDetail}` incl. `seatMap`
  (`[{row,label,seats: Seat[]}]`; `Seat {row,col,label,blocked,aisleAfter}`;
  `seatKey(row,col)`; per-seat occupancy renders as `free` / `blocked` / `taken`;
  `blocked` seats can never be sold; `aisleAfter` inserts a gap after the column),
  `seatsRemaining`, `seatsTotal`, `priceCents`, `currency`, `movie`, `room`, `streamUrl`.
- `POST /orders/tickets` `{showtimeId, seats: [{row,col}]}` + `Idempotency-Key` →
  `{order: Order, replayed}`; overbooking refused atomically; insufficient funds
  → `requiredCents`, `balanceCents`. Max seats per order 10.
- `GET /orders` `{items}`; `GET /orders/{id}` `{order}` incl. `tickets[]`
  (`id,seat,row,col,qrToken,status,movie,room,startsAt,...`).

**Wallet**
- `GET /wallet` `{wallet}` `{accountId,balanceCents,currency}`; `GET /wallet/transactions`
  `{items: Transaction[]}` `{txId,kind,memo,amountCents,balanceAfterCents,createdAt}`.
- `POST /wallet/topup` `{amountCents}` + key (range 100–50000) → `{wallet}`.
  (Top-ups in a real deployment are paid first; local dev exposes the ledger
  top-up for testing.) Every movement is balanced double-entry; `accounts.balance`
  mirrors `sum(ledger_postings.amount)` per account; users cannot overdraw;
  treasury is the only exempt account.

**Shop (concessions)** — `kind ∈ popcorn|drink|flower|ring`, `isGolden`,
`isGiftable`, `isResellable`, `resaleFloorCents`, `stock`, `glyph`, `rarity`.
Seeded shelf includes `pop-golden-01` Golden Popcorn, `pop-caramel-01`, sparkling
+ ember drinks, peony + rose flowers, silver + eternal rings.
- `GET /shop` `{items: ShopCard[]}` (no auth)
- `POST /shop/buy` `{sku,quantity?}` + key → `{orderId, wallet}`; sales tax
  (`SHOP_SALES_TAX_BPS`); inventory `held` items minted per unit with serials;
  `GET /shop/inventory` `{items: InventoryItem[]}` `{id,serial,status,catalog,...}`

**Market** — resell `held` resellable inventory; marketplace fee `MARKET_FEE_BPS`;
price ≥ `resaleFloorCents`; listing `expiresAt`.
- `GET /market` `{items: MarketListing[]}` (no auth); `GET /market/mine`
- `POST /market/listings` `{inventoryItemId,priceCents}` + key → `{listingId,message}`;
  inventory `held → listed`; `DELETE /market/listings/{id}` withdraws (`listed → held`);
- `POST /market/listings/{id}/buy` + key → `{message}`; atomic transfer
  buyer→seller→treasury with fee; item `listed → held(owner=buyer)`; seller
  notified; `mine` returns `MyListing {id,priceCents,status,serial,name,kind,glyph,createdAt,soldAt}`.

**Gifts** — `POST /gifts` `{toHandle, sku? | inventoryItemId?, message?, partyId?}`
+ key. `sku` buys + sends a fresh `isGiftable` item; `inventoryItemId` sends a
`held` owned item (`held → gifted`, ownership transferred); recipient cannot be
self. `GET /gifts/received` `{items: ReceivedGift[]}`. Gifts also appear in
realtime party chat as `kind=gift` when `partyId` is set.

## Realtime (Go, `/api/v1/*`, WS `/ws/parties/{id}`)

**Parties**
- `POST /parties` `{title,movieId?,showtimeId?,visibility?,maxGuests?,startsAt?}`;
  `visibility` `invite|link|public` (aliases `private/friends→invite`); `maxGuests`
  2–24 default 8; `inviteCode` 8 unambiguous chars. → `Party`.
- `GET /parties`, `GET /me/parties`, `GET /me/activity?limit=`, `GET /parties/{id}`,
  `POST /parties/join` `{code}`, `POST /parties/{id}/join`, `POST /parties/{id}/leave`
  (host cannot leave), `POST /parties/{id}/status` `{status}` `scheduled→live→ended`
  (host only), `GET /parties/{id}/presence`, `GET /parties/{id}/messages?before&limit`.
- `Party { id,title,movieId?,showtimeId?,movie?,hostId,hostName,role,status,
  visibility,inviteCode,memberCount,maxGuests,startsAt?,createdAt,... }`.
- `POST /parties/{id}/invites` `{label?,ttlHours?,maxUses?}` → `{invite,link}`
  `Invite { token,partyId,inviterId,label?,maxUses,uses,expiresAt,createdAt }`;
  `GET /invites/{token}` preview (no auth) `InvitePreview`; `POST /invites/{token}/accept`
  → `Party`. Any member may create invites; tokens single/limited-use; expiry.
- Join links: `${APP_LINKS.party}/join/:token` (Vue route; `:token`, not `:code`).

**WebSocket** `GET /ws/parties/{id}?access_token=` (or `token`, or Bearer header;
`Origin` checked against `REALTIME_ALLOWED_ORIGINS`; per-user connection cap;
heartbeat ping/pong; history replay). `createApi.openPartySocket(partyId, handlers)`
returns `{send,close}`.

Client → server `ClientFrame`:
```jsonc
{"type":"chat","body":"hello"}
{"type":"gift", "gift":{...}, "body":"..."}      // client-rendered gift frames (box office `api.gifts.send` persists ledger)
{"type":"reaction","emoji":"🍿"}
{"type":"playback","action":"play|pause|seek|setSrc","positionMs":1234,"srcUrl":"..."}
{"type":"ping"}
{"type":"cursor","x":0.5,"y":0.5}                 // presence-adjacent
{"type":"presence_update", ...}
```
Server → client `ServerFrame`:
- `ready { partyId, userId, members }`
- `presence` snapshot / join / leave / update `{members?, member?, userId?, ...}`
- `chat { message }` `ChatMessage { id,partyId,seq,author:{userId,handle,displayName},
  kind,body,gift?,createdAt }` `kind ∈ text|gift|system`;
  `gift {sku?,name,glyph,rarity?,priceCents?}`. `kind=text` is ordinary chat;
  `kind=gift` carries `gift`. `body` may carry the message.
- `reaction { emoji, handle?, userId?, ... }`
- `playback { action, positionMs, srcUrl?, actorId?, ... }` host-driven shared playback
- `cursor`, `pong`, `error { message, code? }`

**Activity**: realtime Mongo `activity_feed`; `GET /me/activity` returns
`{items: ActivityItem[], activity}` `{id,userId,kind,type,data,createdAt,at}`;
`kind ∈ party_created,party_joined,invite_accepted,party_started,party_ended,...`.
**Presence**: Mongo + in-memory; `PresenceMember { userId,handle,displayName,state,lastSeenAt }`.
**Chat persistence**: Mongo `chat_messages`; `nextBefore` pagination.

## Request examples

```http
POST /api/v1/shop/buy HTTP/1.1
Authorization: Bearer <accessToken>
Content-Type: application/json
Idempotency-Key: shop-golden-popcorn-<uuid>

{ "sku": "pop-golden-01", "quantity": 1 }
```
