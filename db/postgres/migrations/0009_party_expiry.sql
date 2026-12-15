-- ---------------------------------------------------------------------------
-- Party expiry.
--
-- A room closes when the host ends it, or 24 hours after it opens. The host
-- can extend it before or after that deadline (the service resets the window
-- from now on each extension).
--
-- Idempotent: safe to re-run against a database migrated by hand.
-- ---------------------------------------------------------------------------

ALTER TABLE parties ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

UPDATE parties
   SET expires_at = created_at + INTERVAL '24 hours'
 WHERE expires_at IS NULL;

ALTER TABLE parties ALTER COLUMN expires_at SET DEFAULT (now() + INTERVAL '24 hours');
ALTER TABLE parties ALTER COLUMN expires_at SET NOT NULL;

CREATE INDEX IF NOT EXISTS parties_expiry_idx
    ON parties (expires_at) WHERE status IN ('scheduled', 'live');
