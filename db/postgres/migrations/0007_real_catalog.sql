-- ---------------------------------------------------------------------------
-- A real, international programme.
--
-- The eight seeded films are repurposed in place (so existing showtimes,
-- tickets and orders stay attached) into real films from Korea, the US,
-- Nigeria, Japan, France, India and Brazil. Extra films are inserted after
-- them, including public-domain classics whose actual films can be streamed.
--
-- The modern titles are licensed works: no stream is attached, and the player
-- shows the house demo reel instead. The public-domain titles carry their real
-- archive.org streams.
--
-- Idempotent: safe to re-run against a database migrated by hand.
-- ---------------------------------------------------------------------------

INSERT INTO genres (slug, label) VALUES
    ('action',  'Action'),
    ('crime',   'Crime'),
    ('horror',  'Horror'),
    ('family',  'Family'),
    ('adventure', 'Adventure')
ON CONFLICT (slug) DO NOTHING;

-- --- the original eight, repurposed in place --------------------------------

UPDATE movies SET slug='parasite', title='Parasite',
    tagline='The basement is deeper than it looks.',
    synopsis='A cash-strapped family talks its way into the household of a wealthy one, and the two worlds begin folding into each other with sharp, escalating consequences.',
    release_year=2019, runtime_minutes=132, age_rating='15', critic_score=NULL,
    accent_hex='#2F855A', is_featured=TRUE, stream_url=NULL
 WHERE slug='the-lantern-hour';

UPDATE movies SET slug='everything-everywhere-all-at-once', title='Everything Everywhere All at Once',
    tagline='Every choice is a universe.',
    synopsis='A laundromat owner on the edge of a tax audit is pulled into a multiverse where winning means being mediocre in every possible way.',
    release_year=2022, runtime_minutes=139, age_rating='15', critic_score=NULL,
    accent_hex='#7C3AED', is_featured=TRUE, stream_url=NULL
 WHERE slug='paper-constellations';

UPDATE movies SET slug='anikulapo', title='Aníkúlápó',
    tagline='Power always sends the bill.',
    synopsis='A travelling portrait maker takes a royal garment that grants more than luck, and the court of Oyo comes looking for what he took.',
    release_year=2022, runtime_minutes=130, age_rating='15', critic_score=NULL,
    accent_hex='#D97706', is_featured=TRUE, stream_url=NULL
 WHERE slug='salt-and-static';

UPDATE movies SET slug='spirited-away', title='Spirited Away',
    tagline='Find your name before the lights go out.',
    synopsis='A sulky ten-year-old wanders into a bathhouse for spirits where her parents are trapped and her own name is the first thing taken.',
    release_year=2001, runtime_minutes=125, age_rating='PG', critic_score=NULL,
    accent_hex='#0EA5E9', is_featured=TRUE, stream_url=NULL
 WHERE slug='the-understudy';

UPDATE movies SET slug='amelie', title='Amélie',
    tagline='Small kindnesses, precisely timed.',
    synopsis='A shy Parisian waitress decides to quietly rearrange the lives of the people around her, then meets someone as strange as she is.',
    release_year=2001, runtime_minutes=122, age_rating='PG-13', critic_score=NULL,
    accent_hex='#059669', is_featured=FALSE, stream_url=NULL
 WHERE slug='midnight-orchard';

UPDATE movies SET slug='rrr', title='RRR',
    tagline='Two friends, one empire, no half measures.',
    synopsis='In 1920s India, a tribal revolutionary and a colonial enforcer strike up an unlikely friendship just before their loyalties tear the world open.',
    release_year=2022, runtime_minutes=187, age_rating='PG-13', critic_score=NULL,
    accent_hex='#B91C1C', is_featured=FALSE, stream_url=NULL
 WHERE slug='the-quiet-engine';

UPDATE movies SET slug='city-of-god', title='Cidade de Deus',
    tagline='The camera survives; the street does not.',
    synopsis='A young photographer grows up inside a Rio housing estate where the drug war keeps rewriting who is in charge, and he documents it from the middle.',
    release_year=2002, runtime_minutes=130, age_rating='18', critic_score=NULL,
    accent_hex='#EAB308', is_featured=FALSE, stream_url=NULL
 WHERE slug='long-way-to-tuesday';

UPDATE movies SET slug='train-to-busan', title='Train to Busan',
    tagline='Next stop is not the issue.',
    synopsis='A father and daughter board a high-speed train as the outbreak hits the platform, and the hardest part is trusting the strangers in the carriage.',
    release_year=2016, runtime_minutes=118, age_rating='15', critic_score=NULL,
    accent_hex='#DC2626', is_featured=FALSE, stream_url=NULL
 WHERE slug='honey-in-the-walls';

-- --- more of the programme --------------------------------------------------

INSERT INTO movies (slug, title, tagline, synopsis, release_year, runtime_minutes,
                    age_rating, critic_score, accent_hex, is_featured, stream_url)
VALUES
    ('the-wedding-party', 'The Wedding Party',
     'One wedding, too many opinions.',
     'Two families with very different ideas about how a wedding should go collide over one very long day in Lagos.',
     2016, 110, 'PG-13', NULL, '#F472B6', FALSE, NULL),

    ('my-sassy-girl', 'My Sassy Girl',
     'She decides; he survives.',
     'A mild-mannered student is dragged into the orbit of a chaotic, bossy stranger, and the romance that follows is equal parts comedy and ache.',
     2001, 123, 'PG-13', NULL, '#8B5CF6', FALSE, NULL),

    ('do-the-right-thing', 'Do the Right Thing',
     'One block, one hot day.',
     'On the hottest day of summer, a Brooklyn block comes to a boil around a pizzeria and the people inside it.',
     1989, 120, '18', NULL, '#EA580C', FALSE, NULL),

    ('portrait-of-a-lady-on-fire', 'Portrait of a Lady on Fire',
     'Look at me as you paint me.',
     'A painter is hired to secretly paint a bride-to-be on an island where the two women slowly run out of reasons to look away.',
     2019, 122, '18', NULL, '#9F1239', FALSE, NULL),

    ('minari', 'Minari',
     'Roots take time.',
     'A Korean family chases a farm dream in Arkansas, where the soil, the church and a grandmother all have different plans.',
     2020, 115, 'PG-13', NULL, '#65A30D', FALSE, NULL),

    ('lionheart', 'Lionheart',
     'The house always answers.',
     'A young woman takes over her ailing father''s transport company and has to out-manoeuvre the uncle who would rather she stayed out of the office.',
     2018, 95, 'PG', NULL, '#0891B2', FALSE, NULL),

    -- public-domain classics whose actual films stream
    ('nosferatu', 'Nosferatu',
     'The shadow arrives before the count.',
     'A real-estate clerk is sent to a remote castle, and the guest who follows him home is not the one anyone invited.',
     1922, 94, 'PG', NULL, '#4C1D95', FALSE,
     'https://archive.org/download/Nosferatu1922/Nosferatu.mp4'),

    ('his-girl-friday', 'His Girl Friday',
     'The news never stops for love.',
     'A newspaper editor will do anything to keep his ex-wife and star reporter from marrying someone else, including inventing a story.',
     1940, 92, 'PG', NULL, '#1D4ED8', FALSE,
     'https://archive.org/download/his_girl_friday/his_girl_friday_512kb.mp4'),

    ('the-general', 'The General',
     'The train knows where it is going.',
     'A railroad engineer chases his stolen locomotive - and the woman he loves - through the lines of the Civil War.',
     1926, 75, 'PG', NULL, '#475569', FALSE,
     'https://archive.org/download/TheGeneral/The_General_512kb.mp4')
ON CONFLICT (slug) DO NOTHING;

-- --- genres ------------------------------------------------------------------

DELETE FROM movie_genres mg
 USING movies m
 WHERE mg.movie_id = m.id
   AND m.slug IN (
       'parasite', 'everything-everywhere-all-at-once', 'anikulapo', 'spirited-away',
       'amelie', 'rrr', 'city-of-god', 'train-to-busan', 'the-wedding-party',
       'my-sassy-girl', 'do-the-right-thing', 'portrait-of-a-lady-on-fire', 'minari',
       'lionheart', 'nosferatu', 'his-girl-friday', 'the-general');

INSERT INTO movie_genres (movie_id, genre_id)
SELECT m.id, g.id
FROM (VALUES
    ('parasite', 'thriller'), ('parasite', 'drama'), ('parasite', 'comedy'),
    ('everything-everywhere-all-at-once', 'sci-fi'), ('everything-everywhere-all-at-once', 'comedy'), ('everything-everywhere-all-at-once', 'drama'),
    ('anikulapo', 'drama'), ('anikulapo', 'fantasy'),
    ('spirited-away', 'animation'), ('spirited-away', 'fantasy'), ('spirited-away', 'family'),
    ('amelie', 'romance'), ('amelie', 'comedy'),
    ('rrr', 'action'), ('rrr', 'drama'), ('rrr', 'adventure'),
    ('city-of-god', 'crime'), ('city-of-god', 'drama'),
    ('train-to-busan', 'horror'), ('train-to-busan', 'thriller'),
    ('the-wedding-party', 'comedy'), ('the-wedding-party', 'romance'),
    ('my-sassy-girl', 'romance'), ('my-sassy-girl', 'comedy'),
    ('do-the-right-thing', 'drama'), ('do-the-right-thing', 'comedy'),
    ('portrait-of-a-lady-on-fire', 'romance'), ('portrait-of-a-lady-on-fire', 'drama'),
    ('minari', 'drama'),
    ('lionheart', 'drama'),
    ('nosferatu', 'horror'), ('nosferatu', 'fantasy'),
    ('his-girl-friday', 'comedy'), ('his-girl-friday', 'romance'),
    ('the-general', 'comedy'), ('the-general', 'adventure')
) AS v(movie_slug, genre_slug)
JOIN movies m ON m.slug = v.movie_slug
JOIN genres g ON g.slug = v.genre_slug
ON CONFLICT DO NOTHING;

-- --- screening slots for the streamable classics ----------------------------

INSERT INTO showtimes (movie_id, room_id, starts_at, price_cents, seats_total)
SELECT m.id, r.id, slot, price, r.seat_rows * r.seat_cols
FROM (VALUES
    ('nosferatu',      'The Orchard Room', now() + INTERVAL '6 days',          900),
    ('his-girl-friday','The Lantern Room', now() + INTERVAL '6 days 3 hours', 1000),
    ('the-general',    'Rooftop 9',        now() + INTERVAL '7 days',          800)
) AS v(movie_slug, room_name, slot, price)
JOIN movies m ON m.slug = v.movie_slug
JOIN rooms  r ON r.name = v.room_name
WHERE NOT EXISTS (
    SELECT 1 FROM showtimes s
     WHERE s.movie_id = m.id AND s.room_id = r.id
);
