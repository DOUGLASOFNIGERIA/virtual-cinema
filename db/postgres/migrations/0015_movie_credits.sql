-- ---------------------------------------------------------------------------
-- Film credits and origin, so the catalogue can show accurate details.
--
-- Populated from Wikidata by scripts/enrich-movies-wikidata.mjs (director,
-- country, language, original title). Nullable: a film with no confident
-- match stays blank rather than guessed.
--
-- Idempotent.
-- ---------------------------------------------------------------------------

ALTER TABLE movies ADD COLUMN IF NOT EXISTS director TEXT;
ALTER TABLE movies ADD COLUMN IF NOT EXISTS country TEXT;
ALTER TABLE movies ADD COLUMN IF NOT EXISTS language TEXT;
ALTER TABLE movies ADD COLUMN IF NOT EXISTS original_title TEXT;
