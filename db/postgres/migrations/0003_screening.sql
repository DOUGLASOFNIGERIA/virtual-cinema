-- =============================================================================
-- 0003_screening.sql  ::  OWNER: services/boxoffice (PHP)
-- Rooms, showtimes, seat inventory and tickets.
-- =============================================================================

CREATE TABLE rooms (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL DEFAULT 'virtual'
                CHECK (kind IN ('virtual', 'physical', 'imax', 'rooftop')),
    seat_rows   SMALLINT NOT NULL DEFAULT 8 CHECK (seat_rows BETWEEN 1 AND 40),
    seat_cols   SMALLINT NOT NULL DEFAULT 12 CHECK (seat_cols BETWEEN 1 AND 40),
    -- Virtual rooms stream; physical rooms have a projector. Drives UI copy.
    stream_url  TEXT,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT rooms_capacity_sane CHECK (seat_rows * seat_cols <= 400)
);

CREATE TABLE showtimes (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    movie_id     UUID NOT NULL REFERENCES movies (id) ON DELETE RESTRICT,
    room_id      UUID NOT NULL REFERENCES rooms (id) ON DELETE RESTRICT,
    starts_at    TIMESTAMPTZ NOT NULL,
    price_cents  vc_money NOT NULL,
    currency     CHAR(3) NOT NULL DEFAULT 'USD',
    seats_total  SMALLINT NOT NULL,
    seats_sold   SMALLINT NOT NULL DEFAULT 0,
    status       TEXT NOT NULL DEFAULT 'scheduled'
                 CHECK (status IN ('scheduled', 'live', 'ended', 'cancelled')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT showtimes_sold_within_total CHECK (seats_sold BETWEEN 0 AND seats_total),
    -- One room cannot host two overlapping screenings. ends_at is derived from
    -- the film runtime, so we store it to make the exclusion constraint possible.
    ends_at TIMESTAMPTZ NOT NULL
);

-- Derive ends_at from the movie runtime so callers cannot lie about it.
CREATE OR REPLACE FUNCTION showtimes_derive_ends_at()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    runtime SMALLINT;
BEGIN
    SELECT runtime_minutes INTO runtime FROM movies WHERE id = NEW.movie_id;
    IF runtime IS NULL THEN
        RAISE EXCEPTION 'movie % does not exist', NEW.movie_id;
    END IF;
    NEW.ends_at := NEW.starts_at + make_interval(mins => runtime + 20); -- + trailers/cleanup
    RETURN NEW;
END;
$$;

CREATE TRIGGER showtimes_derive_bounds
    BEFORE INSERT OR UPDATE OF movie_id, starts_at ON showtimes
    FOR EACH ROW EXECUTE FUNCTION showtimes_derive_ends_at();

-- Requires btree_gist for UUID + tstzrange in a single exclusion constraint.
CREATE EXTENSION IF NOT EXISTS btree_gist;

ALTER TABLE showtimes
    ADD CONSTRAINT showtimes_no_room_overlap
    EXCLUDE USING GIST (
        room_id WITH =,
        tstzrange(starts_at, ends_at, '[)') WITH &&
    ) WHERE (status <> 'cancelled');

CREATE INDEX showtimes_movie_idx  ON showtimes (movie_id, starts_at);
CREATE INDEX showtimes_upcoming_idx ON showtimes (starts_at)
    WHERE status IN ('scheduled', 'live');

CREATE TRIGGER showtimes_touch_updated_at
    BEFORE UPDATE ON showtimes
    FOR EACH ROW EXECUTE FUNCTION vc_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Orders group a checkout: tickets, shop purchases, or a market purchase.
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    kind            TEXT NOT NULL CHECK (kind IN ('ticket', 'shop', 'market')),
    status          TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending', 'paid', 'fulfilled', 'cancelled', 'refunded')),
    subtotal_cents  vc_money NOT NULL DEFAULT 0,
    fee_cents       vc_money NOT NULL DEFAULT 0,
    total_cents     vc_money NOT NULL DEFAULT 0,
    currency        CHAR(3) NOT NULL DEFAULT 'USD',
    idempotency_key TEXT,
    ledger_tx_id    UUID,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Idempotency is scoped per user: the same key from two users is independent.
-- Postgres treats NULLs as distinct in a unique index, so rows without a key
-- never collide.
CREATE UNIQUE INDEX orders_idempotency_uq
    ON orders (user_id, idempotency_key);

CREATE INDEX orders_user_idx ON orders (user_id, created_at DESC);

CREATE TRIGGER orders_touch_updated_at
    BEFORE UPDATE ON orders
    FOR EACH ROW EXECUTE FUNCTION vc_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Tickets. A ticket is one seat at one showtime, owned by one user.
-- ---------------------------------------------------------------------------
CREATE TABLE tickets (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id    UUID REFERENCES orders (id) ON DELETE SET NULL,
    showtime_id UUID NOT NULL REFERENCES showtimes (id) ON DELETE RESTRICT,
    user_id     UUID NOT NULL REFERENCES users (id) ON DELETE RESTRICT,
    seat_row    SMALLINT NOT NULL,
    seat_col    SMALLINT NOT NULL,
    seat_label  TEXT NOT NULL,
    qr_token    TEXT NOT NULL UNIQUE,
    status      TEXT NOT NULL DEFAULT 'valid'
                CHECK (status IN ('valid', 'used', 'refunded', 'cancelled')),
    checked_in_at TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A seat can only be held by one live ticket. Refunded/cancelled tickets free
-- the seat again, which a table constraint could not express.
CREATE UNIQUE INDEX tickets_live_seat_uq
    ON tickets (showtime_id, seat_row, seat_col)
    WHERE status IN ('valid', 'used');

CREATE INDEX tickets_user_idx     ON tickets (user_id, created_at DESC);
CREATE INDEX tickets_showtime_idx ON tickets (showtime_id) WHERE status = 'valid';

-- Keep showtimes.seats_sold consistent with the ticket rows themselves.
CREATE OR REPLACE FUNCTION tickets_sync_seats_sold()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' AND NEW.status = 'valid' THEN
        UPDATE showtimes SET seats_sold = seats_sold + 1 WHERE id = NEW.showtime_id;
    ELSIF TG_OP = 'UPDATE' AND NEW.status <> OLD.status THEN
        IF NEW.status = 'valid' THEN
            UPDATE showtimes SET seats_sold = seats_sold + 1 WHERE id = NEW.showtime_id;
        ELSIF OLD.status = 'valid' THEN
            UPDATE showtimes SET seats_sold = GREATEST(0, seats_sold - 1) WHERE id = NEW.showtime_id;
        END IF;
    ELSIF TG_OP = 'DELETE' AND OLD.status = 'valid' THEN
        UPDATE showtimes SET seats_sold = GREATEST(0, seats_sold - 1) WHERE id = OLD.showtime_id;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER tickets_sync_seats_sold
    AFTER INSERT OR UPDATE OF status OR DELETE ON tickets
    FOR EACH ROW EXECUTE FUNCTION tickets_sync_seats_sold();
