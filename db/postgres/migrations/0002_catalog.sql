-- =============================================================================
-- 0002_catalog.sql  ::  OWNER: services/boxoffice (PHP)
-- Film catalog and search surface.
-- =============================================================================

CREATE TABLE genres (
    id    SMALLINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    slug  CITEXT NOT NULL UNIQUE,
    label TEXT   NOT NULL
);

CREATE TABLE movies (
    id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    slug            CITEXT NOT NULL UNIQUE,
    title           TEXT   NOT NULL,
    synopsis        TEXT   NOT NULL DEFAULT '',
    tagline         TEXT,
    release_year    SMALLINT NOT NULL CHECK (release_year BETWEEN 1888 AND 2100),
    runtime_minutes SMALLINT NOT NULL CHECK (runtime_minutes BETWEEN 1 AND 600),
    age_rating      TEXT NOT NULL DEFAULT 'PG'
                    CHECK (age_rating IN ('U', 'PG', 'PG-13', '15', '18')),
    critic_score    SMALLINT CHECK (critic_score BETWEEN 0 AND 100),
    poster_key      TEXT,          -- object key indexed in Turso object_meta
    backdrop_key    TEXT,
    accent_hex      CHAR(7) NOT NULL DEFAULT '#7C3AED'
                    CHECK (accent_hex ~ '^#[0-9A-Fa-f]{6}$'),
    is_featured     BOOLEAN NOT NULL DEFAULT FALSE,
    search_vector   TSVECTOR GENERATED ALWAYS AS (
                        setweight(to_tsvector('english', coalesce(title, '')), 'A') ||
                        setweight(to_tsvector('english', coalesce(tagline, '')), 'B') ||
                        setweight(to_tsvector('english', coalesce(synopsis, '')), 'C')
                    ) STORED,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX movies_search_gin_idx ON movies USING GIN (search_vector);
CREATE INDEX movies_title_trgm_idx ON movies USING GIN (title gin_trgm_ops);
CREATE INDEX movies_featured_idx   ON movies (is_featured) WHERE is_featured;
CREATE INDEX movies_release_idx    ON movies (release_year DESC);

CREATE TRIGGER movies_touch_updated_at
    BEFORE UPDATE ON movies
    FOR EACH ROW EXECUTE FUNCTION vc_touch_updated_at();

CREATE TABLE movie_genres (
    movie_id UUID     NOT NULL REFERENCES movies (id) ON DELETE CASCADE,
    genre_id SMALLINT NOT NULL REFERENCES genres (id) ON DELETE CASCADE,
    PRIMARY KEY (movie_id, genre_id)
);

CREATE INDEX movie_genres_genre_idx ON movie_genres (genre_id);
