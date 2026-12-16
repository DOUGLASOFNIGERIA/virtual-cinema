-- ---------------------------------------------------------------------------
-- Open-source and public-domain features.
--
-- Every stream below was verified in a browser first: the item metadata title
-- matches the film and the measured duration matches its known runtime. The
-- sources are archive.org copies of public-domain films and Creative Commons
-- works (Sintel and Big Buck Bunny are CC-BY Blender Foundation films).
--
-- Idempotent.
-- ---------------------------------------------------------------------------

-- The catalogue is cached at the edge; drop it so the new films appear at once.
DELETE FROM edge.search_cache;

INSERT INTO genres (slug, label) VALUES
    ('film-noir', 'Film Noir'),
    ('short', 'Short')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO movies (slug, title, tagline, synopsis, release_year, runtime_minutes,
                    age_rating, critic_score, accent_hex, is_featured, stream_url)
VALUES
    ('house-on-haunted-hill', 'House on Haunted Hill',
     'The house pays its guests to stay.',
     'An eccentric millionaire offers a fortune to anyone who survives a night in a house with a haunted reputation - and his guests each have their own reasons for needing the money.',
     1959, 75, 'PG-13', NULL, '#7F1D1D', TRUE,
     'https://archive.org/download/house_on_haunted_hill/house_on_haunted_hill.mp4'),

    ('sherlock-jr', 'Sherlock Jr.',
     'The projectionist falls asleep and walks into the picture.',
     'A daydreaming projectionist dreams himself into the detective film on screen, where he has to solve a jewel theft in a world that keeps rearranging itself around him.',
     1924, 45, 'PG', NULL, '#1E3A8A', TRUE,
     'https://archive.org/download/sherlock-jr-1924_202611/Sherlock%20Jr%20(1924).mp4'),

    ('plan-9-from-outer-space', 'Plan 9 from Outer Space',
     'A future so bright it forgot the plot.',
     'Aliens resurrect the dead in a graveyard and give pilots, a detective and a few very slow zombies a reason to run - all of it narrated with total seriousness.',
     1957, 78, 'PG', NULL, '#374151', FALSE,
     'https://archive.org/download/film-plan-9-from-outer-space/FILM---%20PLAN%209%20FROM%20OUTER%20SPACE.mp4'),

    ('detour', 'Detour',
     'The road takes the wrong man.',
     'A pianist hitchhiking to Los Angeles lets a stranger into his car and inherits a dead man''s identity, a stolen wallet and a woman who knows too much.',
     1945, 68, '15', NULL, '#111827', FALSE,
     'https://archive.org/download/fcpmco-Detour_1945_by_Edgar_G._Ulmer/Detour_1945_by_Edgar_G._Ulmer.mp4'),

    ('doa-1949', 'D.O.A.',
     'He has hours to find his own murderer.',
     'An accountant learns he has been given a slow poison and spends the rest of the night hunting the person who killed him, which is not a sentence he enjoys saying.',
     1949, 83, '15', NULL, '#7C2D12', FALSE,
     'https://archive.org/download/d.-o.-a.-1950/D.O.A.%20(1949).mp4'),

    ('the-hitch-hiker', 'The Hitch-Hiker',
     'The passenger decides where you stop.',
     'Two friends on a fishing trip pick up a hitchhiker who turns out to be a killer on the run, and the car becomes a small country with one law.',
     1953, 71, '15', NULL, '#78350F', FALSE,
     'https://archive.org/download/TheHitchHiker1953_201901/The%20Hitch-Hiker%20(1953).mp4'),

    ('beat-the-devil', 'Beat the Devil',
     'Everyone is lying, politely.',
     'A group of travellers stuck in an Italian port all want the same uranium land - and each other''s luggage - while a writer with a bad case of invention narrates the mess.',
     1953, 89, 'PG-13', NULL, '#065F46', FALSE,
     'https://archive.org/download/beat-the-devil-1953_202401/Beat%20the%20Devil%20(1953).ia.mp4'),

    ('the-last-man-on-earth', 'The Last Man on Earth',
     'The city sleeps with its eyes open.',
     'A scientist survives a plague that turns the rest of humanity into night creatures, and his fortified house is running out of reasons to be defensive.',
     1964, 87, '18', NULL, '#581C87', FALSE,
     'https://archive.org/download/TheLastManOnEarth1964_201808/The%20Last%20Man%20on%20Earth%20(1964).mp4'),

    ('little-shop-of-horrors', 'The Little Shop of Horrors',
     'Feed the plant. It is very grateful.',
     'A hapless flower-shop clerk grows a plant that prefers customers to fertiliser, and business has never been better.',
     1960, 72, 'PG', NULL, '#166534', FALSE,
     'https://archive.org/download/the-little-shop-of-horrors/The%20Little%20Shop%20Of%20Horrors.mp4'),

    ('the-brain-that-wouldnt-die', 'The Brain That Wouldn''t Die',
     'Love keeps the head alive.',
     'A surgeon keeps his fiancée''s severed head alive in the lab while he shops for a replacement body, and the thing in the closet gets impatient.',
     1962, 83, '18', NULL, '#9D174D', FALSE,
     'https://archive.org/download/the-brain-that-wouldnt-die-1962-1080p/The%20Brain%20That%20Wouldn''t%20Die%201962%201080p.mp4'),

    ('carnival-of-souls', 'Carnival of Souls',
     'She keeps arriving where nobody is waiting.',
     'A woman survives a car crash and drifts into a new town where an abandoned pavilion keeps pulling her toward it, and the people she meets seem to know why.',
     1962, 83, '15', NULL, '#0F766E', FALSE,
     'https://archive.org/download/carnival-of-souls-1964/Carnival%20of%20Souls%20%20(1964).mp4'),

    ('man-with-a-movie-camera', 'Man with a Movie Camera',
     'One city, one day, one camera.',
     'A silent documentary about a day in the life of a Soviet city, made entirely out of the camera''s own tricks - split screens, stop motion, freeze frames - decades before anyone called them that.',
     1929, 68, 'PG', NULL, '#334155', FALSE,
     'https://archive.org/download/man-with-a-movie-camera_1929/man-with-a-movie-camera_1929.ia.mp4'),

    ('sintel', 'Sintel',
     'The dragon she raised took what she loved.',
     'A lone woman crosses mountains and snow in search of the dragon that took her companion, and the ending asks whether she was ever chasing the right thing.',
     2010, 15, 'PG', NULL, '#B45309', FALSE,
     'https://archive.org/download/sintel_cc_by_2010/sintel-2048-stereo.ia.mp4'),

    ('big-buck-bunny', 'Big Buck Bunny',
     'A gentle giant, three bullies, one very long day.',
     'A large, kind rabbit is bullied by a trio of rodents, so he builds an elaborate, ridiculous revenge out of the forest itself.',
     2008, 10, 'PG', NULL, '#15803D', FALSE,
     'https://archive.org/download/big_buck_bunny_1080p_stereo/big_buck_bunny_1080p_stereo.ia.mp4')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO movie_genres (movie_id, genre_id)
SELECT m.id, g.id
FROM (VALUES
    ('house-on-haunted-hill', 'horror'), ('house-on-haunted-hill', 'mystery'),
    ('sherlock-jr', 'comedy'), ('sherlock-jr', 'mystery'),
    ('plan-9-from-outer-space', 'horror'), ('plan-9-from-outer-space', 'sci-fi'),
    ('detour', 'film-noir'), ('detour', 'crime'), ('detour', 'drama'),
    ('doa-1949', 'film-noir'), ('doa-1949', 'crime'), ('doa-1949', 'mystery'),
    ('the-hitch-hiker', 'film-noir'), ('the-hitch-hiker', 'thriller'), ('the-hitch-hiker', 'crime'),
    ('beat-the-devil', 'comedy'), ('beat-the-devil', 'adventure'), ('beat-the-devil', 'crime'),
    ('the-last-man-on-earth', 'horror'), ('the-last-man-on-earth', 'sci-fi'),
    ('little-shop-of-horrors', 'comedy'), ('little-shop-of-horrors', 'horror'),
    ('the-brain-that-wouldnt-die', 'horror'), ('the-brain-that-wouldnt-die', 'sci-fi'),
    ('carnival-of-souls', 'horror'), ('carnival-of-souls', 'mystery'),
    ('man-with-a-movie-camera', 'documentary'),
    ('sintel', 'animation'), ('sintel', 'fantasy'), ('sintel', 'short'),
    ('big-buck-bunny', 'animation'), ('big-buck-bunny', 'comedy'), ('big-buck-bunny', 'short')
) AS v(movie_slug, genre_slug)
JOIN movies m ON m.slug = v.movie_slug
JOIN genres g ON g.slug = v.genre_slug
ON CONFLICT DO NOTHING;

INSERT INTO showtimes (movie_id, room_id, starts_at, price_cents, seats_total)
SELECT m.id, r.id, slot, price, r.seat_rows * r.seat_cols
FROM (VALUES
    ('house-on-haunted-hill', 'The Lantern Room', now() + INTERVAL '10 days',          800),
    ('sherlock-jr',           'The Orchard Room', now() + INTERVAL '10 days 3 hours',  700),
    ('detour',                'Rooftop 9',        now() + INTERVAL '11 days',          900),
    ('doa-1949',              'Screen One',       now() + INTERVAL '11 days 3 hours', 1000),
    ('little-shop-of-horrors','The Lantern Room', now() + INTERVAL '12 days',          800),
    ('sintel',                'The Orchard Room', now() + INTERVAL '12 days 2 hours',  500)
) AS v(movie_slug, room_name, slot, price)
JOIN movies m ON m.slug = v.movie_slug
JOIN rooms  r ON r.name = v.room_name
WHERE NOT EXISTS (
    SELECT 1 FROM showtimes s
     WHERE s.movie_id = m.id AND s.room_id = r.id
);
