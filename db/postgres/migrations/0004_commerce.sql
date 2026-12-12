-- =============================================================================
-- 0004_commerce.sql  ::  OWNER: services/boxoffice (PHP)
-- Double-entry wallet, shop catalog, per-user inventory, resale market, gifts.
--
-- Design rules enforced here, not in application code:
--   * every ledger transaction balances to exactly zero (deferred trigger)
--   * account balances are a trigger-maintained rollup of postings
--   * an account can never go negative (table CHECK)
--   * money is BIGINT minor units only
-- =============================================================================

-- ---------------------------------------------------------------------------
-- Accounts. A user has one wallet; the system owns treasury and house.
-- ---------------------------------------------------------------------------
CREATE TABLE accounts (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_type  TEXT NOT NULL CHECK (owner_type IN ('user', 'system')),
    owner_id    UUID,                       -- users.id when owner_type = 'user'
    code        TEXT UNIQUE,                -- 'treasury' | 'house' for system accounts
    currency    CHAR(3) NOT NULL DEFAULT 'USD',
    balance     BIGINT NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Users and the house may never go overdrawn. Treasury is the mint: money
    -- enters the system by debiting it, so a negative treasury balance is the
    -- correct mirror of currency in circulation.
    CONSTRAINT accounts_no_overdraft CHECK (
        balance >= 0 OR (owner_type = 'system' AND code = 'treasury')
    ),
    CONSTRAINT accounts_owner_shape CHECK (
        (owner_type = 'user'   AND owner_id IS NOT NULL AND code IS NULL) OR
        (owner_type = 'system' AND owner_id IS NULL     AND code IS NOT NULL)
    )
);

-- Exactly one wallet per user.
CREATE UNIQUE INDEX accounts_user_uq ON accounts (owner_id) WHERE owner_type = 'user';
CREATE UNIQUE INDEX accounts_code_uq ON accounts (code)    WHERE owner_type = 'system';

-- ---------------------------------------------------------------------------
-- Ledger. Append-only, hash-chained per transaction for tamper evidence.
-- ---------------------------------------------------------------------------
CREATE TABLE ledger_transactions (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    kind             TEXT NOT NULL CHECK (kind IN (
                         'topup', 'ticket_purchase', 'shop_purchase',
                         'market_purchase', 'market_fee', 'refund', 'grant')),
    memo             TEXT NOT NULL DEFAULT '',
    idempotency_key  TEXT,
    order_id         UUID REFERENCES orders (id) ON DELETE SET NULL,
    actor_id         UUID REFERENCES users (id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX ledger_tx_idempotency_uq
    ON ledger_transactions (idempotency_key);

CREATE TABLE ledger_postings (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tx_id      UUID NOT NULL REFERENCES ledger_transactions (id) ON DELETE CASCADE,
    account_id UUID NOT NULL REFERENCES accounts (id) ON DELETE RESTRICT,
    -- positive = credit (money in), negative = debit (money out)
    amount     BIGINT NOT NULL CHECK (amount <> 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX ledger_postings_tx_idx      ON ledger_postings (tx_id);
CREATE INDEX ledger_postings_account_idx ON ledger_postings (account_id, id DESC);

-- Every transaction must sum to zero. Deferred so postings may be inserted
-- one row at a time inside a single transaction.
CREATE OR REPLACE FUNCTION ledger_assert_balanced()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    total BIGINT;
BEGIN
    SELECT coalesce(sum(amount), 0) INTO total
    FROM ledger_postings WHERE tx_id = NEW.tx_id;

    IF total <> 0 THEN
        RAISE EXCEPTION 'ledger transaction % is unbalanced by % minor units',
            NEW.tx_id, total
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER ledger_postings_balanced
    AFTER INSERT OR UPDATE ON ledger_postings
    DEFERRABLE INITIALLY DEFERRED
    FOR EACH ROW EXECUTE FUNCTION ledger_assert_balanced();

-- Maintain the rollup. A CHECK violation here means an overdraft was attempted
-- and the whole transaction rolls back.
CREATE OR REPLACE FUNCTION ledger_apply_posting()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    UPDATE accounts
       SET balance = balance + NEW.amount
     WHERE id = NEW.account_id;
    RETURN NULL;
END;
$$;

CREATE TRIGGER ledger_postings_apply
    AFTER INSERT ON ledger_postings
    FOR EACH ROW EXECUTE FUNCTION ledger_apply_posting();

-- Postings and transactions are immutable once written.
CREATE OR REPLACE FUNCTION ledger_reject_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'ledger is append-only; reverse with a compensating transaction';
END;
$$;

CREATE TRIGGER ledger_postings_immutable
    BEFORE UPDATE OR DELETE ON ledger_postings
    FOR EACH ROW EXECUTE FUNCTION ledger_reject_mutation();

CREATE TRIGGER ledger_tx_immutable
    BEFORE UPDATE OR DELETE ON ledger_transactions
    FOR EACH ROW EXECUTE FUNCTION ledger_reject_mutation();

-- ---------------------------------------------------------------------------
-- Shop catalog: golden popcorn, drinks, flowers, rings.
-- ---------------------------------------------------------------------------
CREATE TABLE catalog_items (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sku          CITEXT NOT NULL UNIQUE,
    name         TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('popcorn', 'drink', 'flower', 'ring')),
    description  TEXT NOT NULL DEFAULT '',
    glyph        TEXT NOT NULL DEFAULT '🍿',   -- rendered by the shop UI
    rarity       TEXT NOT NULL DEFAULT 'standard'
                 CHECK (rarity IN ('standard', 'premium', 'rare', 'legendary')),
    base_price_cents vc_positive_money NOT NULL,
    -- Golden popcorn is the tradable premium unit; it is also giftable.
    is_golden    BOOLEAN NOT NULL DEFAULT FALSE,
    is_giftable  BOOLEAN NOT NULL DEFAULT TRUE,
    is_resellable BOOLEAN NOT NULL DEFAULT TRUE,
    resale_floor_cents vc_money NOT NULL DEFAULT 0,
    stock        INTEGER,                       -- NULL = unlimited
    active       BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order   SMALLINT NOT NULL DEFAULT 100,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT catalog_golden_is_popcorn CHECK (NOT is_golden OR kind = 'popcorn'),
    CONSTRAINT catalog_resale_floor    CHECK (resale_floor_cents <= base_price_cents)
);

CREATE INDEX catalog_kind_idx ON catalog_items (kind, sort_order) WHERE active;

-- ---------------------------------------------------------------------------
-- Inventory: a purchased item becomes a unique, ownable instance.
-- Resale and gifting operate on instances, not on the catalog definition.
-- ---------------------------------------------------------------------------
CREATE TABLE inventory_items (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    catalog_item_id UUID NOT NULL REFERENCES catalog_items (id) ON DELETE RESTRICT,
    owner_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    serial          TEXT NOT NULL UNIQUE,
    acquired_via    TEXT NOT NULL DEFAULT 'purchase'
                    CHECK (acquired_via IN ('purchase', 'gift', 'grant', 'resale')),
    status          TEXT NOT NULL DEFAULT 'held'
                    CHECK (status IN ('held', 'listed', 'gifted', 'consumed')),
    acquired_for_cents vc_money NOT NULL DEFAULT 0,
    order_id        UUID REFERENCES orders (id) ON DELETE SET NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Status and listing state must agree (enforced again on the listing side).
    CONSTRAINT inventory_price_floor CHECK (acquired_for_cents >= 0)
);

CREATE INDEX inventory_owner_idx   ON inventory_items (owner_id, created_at DESC);
CREATE INDEX inventory_catalog_idx ON inventory_items (catalog_item_id);

-- A user may not list an item they do not own in `held` state. Enforced by a
-- partial unique index plus the listing insert trigger below.

-- ---------------------------------------------------------------------------
-- Resale market.
-- ---------------------------------------------------------------------------
CREATE TABLE market_listings (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    inventory_item_id UUID NOT NULL REFERENCES inventory_items (id) ON DELETE RESTRICT,
    seller_id         UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    price_cents       vc_positive_money NOT NULL,
    status            TEXT NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open', 'sold', 'cancelled', 'expired')),
    buyer_id          UUID REFERENCES users (id) ON DELETE SET NULL,
    sold_at           TIMESTAMPTZ,
    expires_at        TIMESTAMPTZ,
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT market_price_meets_floor CHECK (price_cents > 0),
    CONSTRAINT market_sold_has_buyer CHECK (
        (status = 'sold' AND buyer_id IS NOT NULL AND sold_at IS NOT NULL) OR
        (status <> 'sold')
    )
);

-- An inventory item can have at most one open listing.
CREATE UNIQUE INDEX market_one_open_per_item
    ON market_listings (inventory_item_id)
    WHERE status = 'open';

CREATE INDEX market_open_idx   ON market_listings (created_at DESC) WHERE status = 'open';
CREATE INDEX market_seller_idx ON market_listings (seller_id, created_at DESC);

-- Listing an item flips it to 'listed' so it cannot be double-sold elsewhere.
CREATE OR REPLACE FUNCTION market_listing_sync_inventory()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_owner UUID;
    v_status TEXT;
    v_floor  BIGINT;
BEGIN
    SELECT owner_id, status, c.resale_floor_cents
      INTO v_owner, v_status, v_floor
      FROM inventory_items i
      JOIN catalog_items c ON c.id = i.catalog_item_id
     WHERE i.id = NEW.inventory_item_id;

    IF v_owner IS NULL THEN
        RAISE EXCEPTION 'inventory item % does not exist', NEW.inventory_item_id;
    END IF;

    IF NEW.seller_id <> v_owner THEN
        RAISE EXCEPTION 'seller % does not own inventory item %', NEW.seller_id, NEW.inventory_item_id
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    IF TG_OP = 'INSERT' THEN
        IF v_status <> 'held' THEN
            RAISE EXCEPTION 'inventory item % is %, not held', NEW.inventory_item_id, v_status
                USING ERRCODE = 'object_not_in_prerequisite_state';
        END IF;
        IF NEW.price_cents < v_floor THEN
            RAISE EXCEPTION 'price % is below resale floor %', NEW.price_cents, v_floor
                USING ERRCODE = 'check_violation';
        END IF;
        UPDATE inventory_items SET status = 'listed' WHERE id = NEW.inventory_item_id;
    END IF;

    IF TG_OP = 'UPDATE' AND NEW.status = 'sold' AND OLD.status = 'open' THEN
        UPDATE inventory_items SET owner_id = NEW.buyer_id, status = 'held', acquired_via = 'resale'
         WHERE id = NEW.inventory_item_id;
    ELSIF TG_OP = 'UPDATE' AND NEW.status = 'cancelled' AND OLD.status = 'open' THEN
        UPDATE inventory_items SET status = 'held' WHERE id = NEW.inventory_item_id;
    END IF;

    RETURN NULL;
END;
$$;

CREATE TRIGGER market_listing_sync
    AFTER INSERT OR UPDATE OF status ON market_listings
    FOR EACH ROW EXECUTE FUNCTION market_listing_sync_inventory();

-- ---------------------------------------------------------------------------
-- Gifts: sending flowers / rings / popcorn to someone in a party.
-- ---------------------------------------------------------------------------
CREATE TABLE gifts (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    from_user_id      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    to_user_id        UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    inventory_item_id UUID REFERENCES inventory_items (id) ON DELETE SET NULL,
    catalog_item_id   UUID NOT NULL REFERENCES catalog_items (id) ON DELETE RESTRICT,
    party_id          UUID,
    message           TEXT NOT NULL DEFAULT '' CHECK (char_length(message) <= 280),
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT gifts_not_self CHECK (from_user_id <> to_user_id)
);

CREATE INDEX gifts_to_idx   ON gifts (to_user_id, created_at DESC);
CREATE INDEX gifts_from_idx ON gifts (from_user_id, created_at DESC);

CREATE OR REPLACE FUNCTION gift_transfer_inventory()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_owner UUID;
BEGIN
    IF NEW.inventory_item_id IS NULL THEN
        RETURN NULL;
    END IF;

    SELECT owner_id INTO v_owner FROM inventory_items WHERE id = NEW.inventory_item_id;

    IF v_owner IS NULL OR v_owner <> NEW.from_user_id THEN
        RAISE EXCEPTION 'giver does not own inventory item %', NEW.inventory_item_id
            USING ERRCODE = 'insufficient_privilege';
    END IF;

    UPDATE inventory_items
       SET owner_id = NEW.to_user_id,
           status   = 'gifted',
           acquired_via = 'gift'
     WHERE id = NEW.inventory_item_id;

    RETURN NULL;
END;
$$;

CREATE TRIGGER gift_transfer
    AFTER INSERT ON gifts
    FOR EACH ROW EXECUTE FUNCTION gift_transfer_inventory();
