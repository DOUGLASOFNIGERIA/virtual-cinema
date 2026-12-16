-- ---------------------------------------------------------------------------
-- Put the films people can actually watch first, and give them showtimes in
-- the next few days so the box office front page moves.
--
-- Idempotent.
-- ---------------------------------------------------------------------------

DELETE FROM edge.search_cache;

-- Every film with a real stream is featured, so the catalogue and home rails
-- lead with playable titles (the API also sorts streamable films first).
UPDATE movies SET is_featured = TRUE WHERE stream_url IS NOT NULL;

INSERT INTO showtimes (movie_id, room_id, starts_at, price_cents, seats_total)
SELECT m.id, r.id, slot, price, r.seat_rows * r.seat_cols
FROM (VALUES
    ('house-on-haunted-hill', 'The Lantern Room', now() + INTERVAL '1 day 2 hours',   800),
    ('sherlock-jr',           'The Orchard Room', now() + INTERVAL '1 day 5 hours',   700),
    ('sintel',                'Rooftop 9',        now() + INTERVAL '2 days',          500),
    ('the-last-man-on-earth', 'Screen One',       now() + INTERVAL '2 days 4 hours',  900)
) AS v(movie_slug, room_name, slot, price)
JOIN movies m ON m.slug = v.movie_slug
JOIN rooms  r ON r.name = v.room_name
WHERE NOT EXISTS (
    SELECT 1 FROM showtimes s
     WHERE s.movie_id = m.id AND s.room_id = r.id
);
