-- ---------------------------------------------------------------------------
-- Realtime state for the Node party service (Vercel Functions can host the
-- WebSocket hub in Node; the document store is PostgreSQL JSONB).
--
-- Idempotent.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS chat_messages (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    party_id   UUID NOT NULL REFERENCES parties (id) ON DELETE CASCADE,
    user_id    UUID REFERENCES users (id) ON DELETE SET NULL,
    seq        BIGINT GENERATED ALWAYS AS IDENTITY,
    kind       TEXT NOT NULL DEFAULT 'text',
    body       TEXT NOT NULL DEFAULT '',
    gift       JSONB,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS chat_messages_party_idx ON chat_messages (party_id, seq DESC);

CREATE TABLE IF NOT EXISTS party_presence (
    party_id     UUID NOT NULL REFERENCES parties (id) ON DELETE CASCADE,
    user_id      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    state        TEXT NOT NULL DEFAULT 'here',
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (party_id, user_id)
);

CREATE TABLE IF NOT EXISTS activity_feed (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    actor_id   UUID,
    kind       TEXT NOT NULL,
    data       JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS activity_feed_user_idx ON activity_feed (user_id, created_at DESC);
