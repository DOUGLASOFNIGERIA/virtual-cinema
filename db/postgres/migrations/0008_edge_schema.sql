-- ---------------------------------------------------------------------------
-- Edge persistence, hosted on the same PostgreSQL as the core schema.
--
-- The original design stores this hot, short-lived state in Turso/libSQL. When
-- Turso Cloud is not provisioned, a tiny Hrana-compatible function
-- (api/edge/index.js) serves the exact same protocol backed by this schema, so
-- the three services keep speaking one dialect to the edge layer unchanged.
--
-- Mirrors db/turso/schema.sql with PostgreSQL types (INTEGER -> BIGINT).
-- ---------------------------------------------------------------------------

CREATE SCHEMA IF NOT EXISTS edge;

CREATE TABLE IF NOT EXISTS edge.verify_codes (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    email       TEXT NOT NULL,
    purpose     TEXT NOT NULL DEFAULT 'signup'
                CHECK (purpose IN ('signup', 'login', 'reset_password', 'change_email')),
    code_hash   TEXT NOT NULL,
    attempts    BIGINT NOT NULL DEFAULT 0,
    consumed_at BIGINT,
    expires_at  BIGINT NOT NULL,
    created_at  BIGINT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS verify_codes_user_purpose
    ON edge.verify_codes (user_id, purpose) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS verify_codes_expiry ON edge.verify_codes (expires_at);

CREATE TABLE IF NOT EXISTS edge.invite_tokens (
    token       TEXT PRIMARY KEY,
    party_id    TEXT NOT NULL,
    inviter_id  TEXT NOT NULL,
    email       TEXT,
    label       TEXT,
    max_uses    BIGINT NOT NULL DEFAULT 1,
    uses        BIGINT NOT NULL DEFAULT 0,
    revoked_at  BIGINT,
    expires_at  BIGINT NOT NULL,
    created_at  BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS invite_tokens_party ON edge.invite_tokens (party_id);

CREATE TABLE IF NOT EXISTS edge.session_denylist (
    jti         TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    reason      TEXT NOT NULL DEFAULT 'logout',
    expires_at  BIGINT NOT NULL,
    created_at  BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS denylist_expiry ON edge.session_denylist (expires_at);

CREATE TABLE IF NOT EXISTS edge.search_cache (
    cache_key   TEXT PRIMARY KEY,
    payload     TEXT NOT NULL,
    hits        BIGINT NOT NULL DEFAULT 0,
    expires_at  BIGINT NOT NULL,
    created_at  BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS search_cache_expiry ON edge.search_cache (expires_at);

CREATE TABLE IF NOT EXISTS edge.object_meta (
    object_key   TEXT PRIMARY KEY,
    owner_id     TEXT,
    content_type TEXT NOT NULL,
    byte_size    BIGINT NOT NULL,
    checksum     TEXT NOT NULL,
    visibility   TEXT NOT NULL DEFAULT 'private'
                 CHECK (visibility IN ('private', 'party', 'public')),
    created_at   BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS object_meta_owner ON edge.object_meta (owner_id, created_at DESC);

CREATE TABLE IF NOT EXISTS edge.rate_counters (
    counter_key  TEXT PRIMARY KEY,
    count        BIGINT NOT NULL DEFAULT 0,
    window_start BIGINT NOT NULL,
    expires_at   BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_counters_expiry ON edge.rate_counters (expires_at);
