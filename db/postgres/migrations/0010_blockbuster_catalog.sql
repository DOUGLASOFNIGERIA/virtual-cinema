-- ---------------------------------------------------------------------------
-- Blockbusters and festival favourites.
--
-- More real films across the programme: American studio hits, Korean cinema,
-- Nollywood, Japanese classics, European and Indian titles. These are licensed
-- works, so no stream is attached; the player shows the labelled house reel.
--
-- Idempotent: inserts skip existing slugs and genre links skip duplicates.
-- ---------------------------------------------------------------------------

INSERT INTO genres (slug, label) VALUES
    ('mystery', 'Mystery')
ON CONFLICT (slug) DO NOTHING;

INSERT INTO movies (slug, title, tagline, synopsis, release_year, runtime_minutes,
                    age_rating, critic_score, accent_hex, is_featured, stream_url)
VALUES
    ('inception', 'Inception',
     'The idea is the only thing you take with you.',
     'A specialist who steals secrets inside dreams is offered one last job: plant an idea instead. The deeper the team goes, the less certain anyone is about which floor is real.',
     2010, 148, 'PG-13', NULL, '#1E3A8A', TRUE, NULL),

    ('interstellar', 'Interstellar',
     'Every hour here costs years at home.',
     'With Earth running out of time, a former pilot leads a mission through a wormhole to find somewhere humanity could start again - and has to decide what he is willing to return to.',
     2014, 169, 'PG-13', NULL, '#0F766E', TRUE, NULL),

    ('the-dark-knight', 'The Dark Knight',
     'Some people just want to watch the world burn.',
     'A masked criminal with no plan anyone can predict turns Gotham against itself, and the hero has to decide how much of his own rules he is willing to break.',
     2008, 152, '15', NULL, '#111827', FALSE, NULL),

    ('avatar', 'Avatar',
     'One world will have to answer for another.',
     'A paralysed marine sent to a moon called Pandora in someone else''s body is meant to help take it apart - until he starts to care which side he is on.',
     2009, 162, 'PG-13', NULL, '#0E7490', FALSE, NULL),

    ('titanic', 'Titanic',
     'The ship of dreams has an appointment.',
     'A penniless artist and a young woman expected to marry money fall for each other on the maiden voyage of a ship that everyone believes cannot sink.',
     1997, 195, 'PG-13', NULL, '#7F1D1D', FALSE, NULL),

    ('oldboy', 'Oldboy',
     'Fifteen years is a long time to think about why.',
     'Locked away without explanation for fifteen years, a man is released with five days, a phone and a question: who did this, and why?',
     2003, 120, '18', NULL, '#4C0519', FALSE, NULL),

    ('the-handmaiden', 'The Handmaiden',
     'Every plan has a second plan underneath it.',
     'A pickpocket is hired as a maid to a wealthy heiress as part of a con, and the two women keep rewriting whose con it actually is.',
     2016, 145, '18', NULL, '#9D174D', FALSE, NULL),

    ('decision-to-leave', 'Decision to Leave',
     'The case is over; the feeling is not.',
     'A detective investigating a climber''s death becomes too interested in the man''s widow, and the investigation turns into something neither of them will admit to.',
     2022, 139, '15', NULL, '#1E40AF', FALSE, NULL),

    ('the-black-book', 'The Black Book',
     'Every name in it wants paying.',
     'A man looking for the son he lost tracks a debt ledger that powerful people would rather bury, and the list of names starts working against him.',
     2023, 106, '18', NULL, '#7C2D12', TRUE, NULL),

    ('a-tribe-called-judah', 'A Tribe Called Judah',
     'Family is the heist.',
     'A mother drowning in rent and four sons with wildly different ideas about getting money decide to rob a place together - and discover the hardest part is trusting each other.',
     2023, 128, 'PG-13', NULL, '#166534', FALSE, NULL),

    ('seven-samurai', 'Seven Samurai',
     'Seven men against the harvest.',
     'A poor village hires seven wandering swordsmen to defend it from bandits, and the long preparation teaches everyone what a fight actually costs.',
     1954, 207, 'PG', NULL, '#374151', FALSE, NULL),

    ('your-name', 'Your Name',
     'You have been somewhere I have never been.',
     'Two teenagers keep waking up in each other''s bodies across the country, until the swaps stop and one of them goes looking for the other.',
     2016, 112, 'PG', NULL, '#0369A1', FALSE, NULL),

    ('the-intouchables', 'The Intouchables',
     'It works because nobody is being careful.',
     'A wealthy quadriplegic hires a caregiver with no qualifications and no patience, and the two men become the least sentimental, most loyal friends imaginable.',
     2011, 112, '15', NULL, '#B45309', FALSE, NULL),

    ('pans-labyrinth', 'Pan''s Labyrinth',
     'Fairy tales end badly if you are careless.',
     'In the aftermath of the Spanish Civil War, a girl finds a labyrinth with a faun who offers her three tasks - while the real monsters are upstairs.',
     2006, 118, '18', NULL, '#14532D', FALSE, NULL),

    ('dangal', 'Dangal',
     'The daughters decide.',
     'A former wrestler trains his daughters for the ring against everyone''s objections, and the real contest becomes whether he can let them win on their own terms.',
     2016, 161, 'PG-13', NULL, '#9A3412', FALSE, NULL)
ON CONFLICT (slug) DO NOTHING;

INSERT INTO movie_genres (movie_id, genre_id)
SELECT m.id, g.id
FROM (VALUES
    ('inception', 'sci-fi'), ('inception', 'thriller'), ('inception', 'action'),
    ('interstellar', 'sci-fi'), ('interstellar', 'drama'), ('interstellar', 'adventure'),
    ('the-dark-knight', 'action'), ('the-dark-knight', 'crime'), ('the-dark-knight', 'thriller'),
    ('avatar', 'sci-fi'), ('avatar', 'adventure'), ('avatar', 'fantasy'),
    ('titanic', 'romance'), ('titanic', 'drama'),
    ('oldboy', 'thriller'), ('oldboy', 'action'), ('oldboy', 'crime'),
    ('the-handmaiden', 'drama'), ('the-handmaiden', 'romance'), ('the-handmaiden', 'thriller'),
    ('decision-to-leave', 'romance'), ('decision-to-leave', 'drama'), ('decision-to-leave', 'crime'),
    ('the-black-book', 'thriller'), ('the-black-book', 'crime'), ('the-black-book', 'drama'),
    ('a-tribe-called-judah', 'comedy'), ('a-tribe-called-judah', 'drama'),
    ('seven-samurai', 'action'), ('seven-samurai', 'drama'), ('seven-samurai', 'adventure'),
    ('your-name', 'animation'), ('your-name', 'fantasy'), ('your-name', 'romance'),
    ('the-intouchables', 'comedy'), ('the-intouchables', 'drama'),
    ('pans-labyrinth', 'fantasy'), ('pans-labyrinth', 'drama'), ('pans-labyrinth', 'horror'),
    ('dangal', 'drama'), ('dangal', 'family'), ('dangal', 'action')
) AS v(movie_slug, genre_slug)
JOIN movies m ON m.slug = v.movie_slug
JOIN genres g ON g.slug = v.genre_slug
ON CONFLICT DO NOTHING;
