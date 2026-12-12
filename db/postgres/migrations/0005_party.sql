-- =============================================================================
-- 0005_party.sql  ::  OWNER: services/realtime (Go)
-- Durable party rooms and membership. Chat transcripts and presence live in
-- MongoDB; only the room definition and its roster live here.
-- =============================================================================

CREATE TABLE parties (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    host_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    movie_id    UUID REFERENCES movies (id) ON DELETE SET NULL,
    showtime_id UUID REFERENCES showtimes (id) ON DELETE SET NULL,
    title       TEXT NOT NULL CHECK (char_length(title) BETWEEN 1 AND 80),
    -- Short, unambiguous, case-insensitive invite code. No 0/O/1/I.
    invite_code TEXT NOT NULL UNIQUE
                CHECK (invite_code ~ '^[A-HJ-NP-Z2-9]{8}$'),
    visibility  TEXT NOT NULL DEFAULT 'invite'
                CHECK (visibility IN ('invite', 'link', 'public')),
    status      TEXT NOT NULL DEFAULT 'scheduled'
                CHECK (status IN ('scheduled', 'live', 'ended', 'cancelled')),
    max_guests  SMALLINT NOT NULL DEFAULT 8 CHECK (max_guests BETWEEN 1 AND 70),
    starts_at   TIMESTAMPTZ,
    ended_at    TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX parties_host_idx   ON parties (host_id, created_at DESC);
CREATE INDEX parties_movie_idx  ON parties (movie_id);
CREATE INDEX parties_live_idx   ON parties (status, starts_at) WHERE status IN ('scheduled', 'live');

CREATE TRIGGER parties_touch_updated_at
    BEFORE UPDATE ON parties
    FOR EACH ROW EXECUTE FUNCTION vc_touch_updated_at();

CREATE TABLE party_members (
    party_id    UUID NOT NULL REFERENCES parties (id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    role        TEXT NOT NULL DEFAULT 'guest' CHECK (role IN ('host', 'cohost', 'guest')),
    joined_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (party_id, user_id)
);

CREATE INDEX party_members_user_idx ON party_members (user_id, joined_at DESC);

-- A party cannot exceed max_guests. Serialised with an advisory lock on the
-- party id so two concurrent joins cannot both pass the count check.
CREATE OR REPLACE FUNCTION party_members_enforce_capacity()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
    v_max  SMALLINT;
    v_have INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.party_id::text, 0));

    SELECT max_guests INTO v_max FROM parties WHERE id = NEW.party_id;
    IF v_max IS NULL THEN
        RAISE EXCEPTION 'party % does not exist', NEW.party_id;
    END IF;

    SELECT count(*) INTO v_have FROM party_members WHERE party_id = NEW.party_id;
    IF v_have >= v_max THEN
        RAISE EXCEPTION 'party % is full (% of %)', NEW.party_id, v_have, v_max
            USING ERRCODE = 'program_limit_exceeded';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER party_members_capacity
    BEFORE INSERT ON party_members
    FOR EACH ROW EXECUTE FUNCTION party_members_enforce_capacity();

-- ---------------------------------------------------------------------------
-- Invitations addressed to people who may not have an account yet. The token
-- is also written to Turso so the invite page resolves without a Postgres hit.
-- ---------------------------------------------------------------------------
CREATE TABLE party_invites (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    party_id     UUID NOT NULL REFERENCES parties (id) ON DELETE CASCADE,
    inviter_id   UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email        CITEXT,
    token        TEXT NOT NULL UNIQUE,
    accepted_by  UUID REFERENCES users (id) ON DELETE SET NULL,
    accepted_at  TIMESTAMPTZ,
    revoked_at   TIMESTAMPTZ,
    expires_at   TIMESTAMPTZ NOT NULL DEFAULT now() + INTERVAL '7 days',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

    CONSTRAINT party_invites_target CHECK (email IS NOT NULL OR token IS NOT NULL)
);

CREATE INDEX party_invites_party_idx ON party_invites (party_id, created_at DESC);
CREATE INDEX party_invites_email_idx ON party_invites (email) WHERE accepted_at IS NULL;
