-- =============================================================================
-- db/turso/schema.sql  ::  edge persistence layer (libSQL / SQLite dialect)
--
-- Dialect notes: libSQL is SQLite. No native UUID type, no TIMESTAMPTZ, no
-- BOOLEAN word — use TEXT/INTEGER. Timestamps are epoch milliseconds so every
-- runtime (Django, PHP, Go) can compare them without a date parser.
-- =============================================================================

PRAGMA journal_mode = WAL;

-- ---------------------------------------------------------------------------
-- Email verification codes. Only the hash is stored; the plaintext exists only
-- in the email that was sent.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS verify_codes (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    email       TEXT NOT NULL,
    purpose     TEXT NOT NULL DEFAULT 'signup'
                CHECK (purpose IN ('signup', 'login', 'reset_password', 'change_email')),
    code_hash   TEXT NOT NULL,          -- sha256(user_id || ':' || code || ':' || pepper)
    attempts    INTEGER NOT NULL DEFAULT 0,
    consumed_at INTEGER,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS verify_codes_user_purpose
    ON verify_codes (user_id, purpose) WHERE consumed_at IS NULL;

CREATE INDEX IF NOT EXISTS verify_codes_expiry ON verify_codes (expires_at);

-- ---------------------------------------------------------------------------
-- Invite tokens. This is the edge-resolvable copy so an invite link can be
-- validated without touching Postgres or waking the Go service.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invite_tokens (
    token       TEXT PRIMARY KEY,
    party_id    TEXT NOT NULL,
    inviter_id  TEXT NOT NULL,
    email       TEXT,
    label       TEXT,
    max_uses    INTEGER NOT NULL DEFAULT 1,
    uses        INTEGER NOT NULL DEFAULT 0,
    revoked_at  INTEGER,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS invite_tokens_party ON invite_tokens (party_id);

-- ---------------------------------------------------------------------------
-- Revoked access tokens (logout / password change). Hot path: read on every
-- authenticated request, so it must stay tiny and fully indexed.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS session_denylist (
    jti         TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL,
    reason      TEXT NOT NULL DEFAULT 'logout',
    expires_at  INTEGER NOT NULL,       -- no point keeping past token exp
    created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS denylist_expiry ON session_denylist (expires_at);

-- ---------------------------------------------------------------------------
-- Movie search cache. Keyed by a normalised query signature.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS search_cache (
    cache_key   TEXT PRIMARY KEY,
    payload     TEXT NOT NULL,          -- JSON array of result cards
    hits        INTEGER NOT NULL DEFAULT 0,
    expires_at  INTEGER NOT NULL,
    created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS search_cache_expiry ON search_cache (expires_at);

-- ---------------------------------------------------------------------------
-- Object metadata: the storage record of record for uploaded artwork and
-- generated ticket artifacts. Blobs live in the object store; this is the
-- durable, globally-replicated index of what exists.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS object_meta (
    object_key   TEXT PRIMARY KEY,      -- 'avatars/<uuid>.webp'
    owner_id     TEXT,
    content_type TEXT NOT NULL,
    byte_size    INTEGER NOT NULL,
    checksum     TEXT NOT NULL,         -- sha256 hex
    visibility   TEXT NOT NULL DEFAULT 'private'
                 CHECK (visibility IN ('private', 'party', 'public')),
    created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS object_meta_owner ON object_meta (owner_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Fixed-window rate counters. key = 'action:subject:bucket'.
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS rate_counters (
    counter_key  TEXT PRIMARY KEY,
    count        INTEGER NOT NULL DEFAULT 0,
    window_start INTEGER NOT NULL,
    expires_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS rate_counters_expiry ON rate_counters (expires_at);
