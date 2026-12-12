-- =============================================================================
-- 0001_identity.sql  ::  OWNER: services/identity (Django)
-- Identity is the only writer of these tables. Other services may read
-- users(id) for referential integrity, never write.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS citext;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE users (
    id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email             CITEXT      NOT NULL,
    handle            CITEXT      NOT NULL,
    display_name      TEXT        NOT NULL,
    password_hash     TEXT        NOT NULL,
    email_verified_at TIMESTAMPTZ,
    avatar_key        TEXT,
    role              TEXT        NOT NULL DEFAULT 'member'
                      CHECK (role IN ('member', 'host', 'boxoffice', 'admin')),
    status            TEXT        NOT NULL DEFAULT 'active'
                      CHECK (status IN ('active', 'suspended', 'deleted')),
    timezone          TEXT        NOT NULL DEFAULT 'Africa/Lagos',
    created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT users_email_shape  CHECK (email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
    CONSTRAINT users_handle_shape CHECK (handle ~ '^[a-z0-9_]{3,24}$'),
    CONSTRAINT users_display_len  CHECK (char_length(display_name) BETWEEN 2 AND 60)
);

-- Email and handle are unique case-insensitively (CITEXT gives that for free).
CREATE UNIQUE INDEX users_email_uq  ON users (email);
CREATE UNIQUE INDEX users_handle_uq ON users (handle);

CREATE TRIGGER users_touch_updated_at
    BEFORE UPDATE ON users
    FOR EACH ROW EXECUTE FUNCTION vc_touch_updated_at();

-- ---------------------------------------------------------------------------
-- Refresh tokens. Rotated on every use; reuse of a retired token revokes the
-- whole family (theft detection). Only the SHA-256 of the token is stored.
-- ---------------------------------------------------------------------------
CREATE TABLE refresh_tokens (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    family_id   UUID NOT NULL,
    token_hash  BYTEA NOT NULL,
    user_agent  TEXT,
    ip          INET,
    issued_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    expires_at  TIMESTAMPTZ NOT NULL,
    used_at     TIMESTAMPTZ,
    revoked_at  TIMESTAMPTZ,
    replaced_by UUID REFERENCES refresh_tokens (id) ON DELETE SET NULL,

    CONSTRAINT refresh_tokens_hash_len CHECK (octet_length(token_hash) = 32),
    CONSTRAINT refresh_tokens_expiry   CHECK (expires_at > issued_at)
);

CREATE UNIQUE INDEX refresh_tokens_hash_uq ON refresh_tokens (token_hash);
CREATE INDEX refresh_tokens_user_idx       ON refresh_tokens (user_id, issued_at DESC);
CREATE INDEX refresh_tokens_family_idx     ON refresh_tokens (family_id);
CREATE INDEX refresh_tokens_live_idx       ON refresh_tokens (expires_at)
    WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Audit trail for credential events. Append-only.
-- ---------------------------------------------------------------------------
CREATE TABLE identity_events (
    id         BIGSERIAL PRIMARY KEY,
    user_id    UUID REFERENCES users (id) ON DELETE SET NULL,
    event      TEXT NOT NULL,
    ip         INET,
    user_agent TEXT,
    detail     JSONB NOT NULL DEFAULT '{}'::JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX identity_events_user_idx ON identity_events (user_id, created_at DESC);

CREATE OR REPLACE FUNCTION identity_events_append_only()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'identity_events is append-only';
END;
$$;

CREATE TRIGGER identity_events_no_update
    BEFORE UPDATE OR DELETE ON identity_events
    FOR EACH ROW EXECUTE FUNCTION identity_events_append_only();
