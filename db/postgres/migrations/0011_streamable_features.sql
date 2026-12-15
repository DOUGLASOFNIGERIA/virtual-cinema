-- ---------------------------------------------------------------------------
-- Three more complete, freely streamable films.
--
-- Verified against archive.org: each URL serves the whole feature (metadata
-- probe: Meet John Doe 123 min, Battleship Potemkin 73 min, The Stranger 94
-- min). They are public domain in the US and playable in the screening room.
--
-- Idempotent: inserts skip existing slugs, showtimes skip existing pairs.
-- ---------------------------------------------------------------------------

INSERT INTO movies (slug, title, tagline, synopsis, release_year, runtime_minutes,
                    age_rating, critic_score, accent_hex, is_featured, stream_url)
VALUES
    ('meet-john-doe', 'Meet John Doe',
     'The country needs a hero; the paper needs a story.',
     'A columnist invents a everyman who threatens to jump off city hall on Christmas Eve, then has to find someone to play him when the story becomes real.',
     1941, 122, 'PG', NULL, '#CA8A04', FALSE,
     'https://archive.org/download/meet-john-doe-1941/Meet%20John%20Doe%20(1941).mp4'),

    ('battleship-potemkin', 'Battleship Potemkin',
     'One ship. One stairway. One hundred years.',
     'Sailors on a doomed battleship refuse rotten meat and spark a revolt that washes ashore in Odessa - told in images that rewrote how films are cut.',
     1925, 75, 'PG', NULL, '#991B1B', FALSE,
     'https://archive.org/download/BattleshipPotemkin/Battleship_Potemkin_512kb.mp4'),

    ('the-stranger', 'The Stranger',
     'A small town keeps a large secret.',
     'A war-crimes investigator follows a fugitive to a quiet Connecticut town where he has built a perfect life, and the clockmaker is the only one who notices the clock.',
     1946, 95, '15', NULL, '#1F2937', FALSE,
     'https://archive.org/download/the_stranger_1946/the_stranger_1946.mp4')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO movie_genres (movie_id, genre_id)
SELECT m.id, g.id
FROM (VALUES
    ('meet-john-doe', 'drama'), ('meet-john-doe', 'comedy'), ('meet-john-doe', 'romance'),
    ('battleship-potemkin', 'drama'),
    ('the-stranger', 'thriller'), ('the-stranger', 'crime'), ('the-stranger', 'mystery')
) AS v(movie_slug, genre_slug)
JOIN movies m ON m.slug = v.movie_slug
JOIN genres g ON g.slug = v.genre_slug
ON CONFLICT DO NOTHING;

INSERT INTO showtimes (movie_id, room_id, starts_at, price_cents, seats_total)
SELECT m.id, r.id, slot, price, r.seat_rows * r.seat_cols
FROM (VALUES
    ('meet-john-doe',      'The Orchard Room', now() + INTERVAL '8 days',          800),
    ('battleship-potemkin','The Lantern Room', now() + INTERVAL '8 days 3 hours',  900),
    ('the-stranger',       'Rooftop 9',        now() + INTERVAL '9 days',          900)
) AS v(movie_slug, room_name, slot, price)
JOIN movies m ON m.slug = v.movie_slug
JOIN rooms  r ON r.name = v.room_name
WHERE NOT EXISTS (
    SELECT 1 FROM showtimes s
     WHERE s.movie_id = m.id AND s.room_id = r.id
);
