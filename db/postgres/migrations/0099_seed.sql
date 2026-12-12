-- =============================================================================
-- 0099_seed.sql  ::  demo catalog, rooms, system accounts
-- Idempotent: safe to run on every migrate.
-- =============================================================================

-- System ledger accounts -------------------------------------------------------
INSERT INTO accounts (owner_type, code, balance)
VALUES ('system', 'treasury', 0), ('system', 'house', 0)
ON CONFLICT (code) WHERE owner_type = 'system' DO NOTHING;

-- Genres -----------------------------------------------------------------------
INSERT INTO genres (slug, label) VALUES
    ('romance',    'Romance'),
    ('drama',      'Drama'),
    ('sci-fi',     'Sci-Fi'),
    ('animation',  'Animation'),
    ('thriller',   'Thriller'),
    ('comedy',     'Comedy'),
    ('documentary','Documentary'),
    ('fantasy',    'Fantasy')
ON CONFLICT (slug) DO NOTHING;

-- Films ------------------------------------------------------------------------
INSERT INTO movies (slug, title, tagline, synopsis, release_year, runtime_minutes,
                    age_rating, critic_score, accent_hex, is_featured)
VALUES
    ('the-lantern-hour', 'The Lantern Hour',
     'Some light is only visible together.',
     'Two strangers share a train carriage through a night that refuses to end. By dawn they have told each other everything they never said aloud.',
     2024, 112, 'PG-13', 91, '#F59E0B', TRUE),

    ('paper-constellations', 'Paper Constellations',
     'We folded the sky so it would fit in a letter.',
     'A retired astronomer and her granddaughter rebuild a star map from memory, one paper star at a time, across a single winter.',
     2025, 98, 'PG', 88, '#6366F1', TRUE),

    ('salt-and-static', 'Salt & Static',
     'The signal came from the shoreline.',
     'A radio engineer on a dying island picks up a transmission that answers questions she has not asked yet.',
     2023, 127, '15', 84, '#06B6D4', TRUE),

    ('the-understudy', 'The Understudy',
     'Every great love has an alternate.',
     'On the closing night of a decade-long run, an understudy finally steps into the light and finds the whole company watching.',
     2024, 106, 'PG-13', 79, '#EC4899', FALSE),

    ('honey-in-the-walls', 'Honey in the Walls',
     'A house remembers everyone who was happy in it.',
     'Three generations return to a family home to decide what to keep, and discover the walls have been keeping records.',
     2022, 119, 'PG', 86, '#F97316', FALSE),

    ('midnight-orchard', 'Midnight Orchard',
     'Pick only what you can carry home.',
     'A night-shift fruit picker and a runaway violinist make a pact to meet at the same tree every midnight for a year.',
     2025, 104, 'PG-13', 82, '#10B981', TRUE),

    ('the-quiet-engine', 'The Quiet Engine',
     'It runs on everything you never said.',
     'An engineer builds a machine that turns unsent messages into electricity, and the city starts to hum.',
     2026, 133, '15', 90, '#8B5CF6', FALSE),

    ('long-way-to-tuesday', 'Long Way to Tuesday',
     'The week is not the problem. The waiting is.',
     'Two neighbours who have never spoken both decide, on the same morning, to knock.',
     2023, 87, 'U', 74, '#14B8A6', FALSE)
ON CONFLICT (slug) DO NOTHING;

-- Genre links (resolved by slug so this stays re-runnable) ---------------------
INSERT INTO movie_genres (movie_id, genre_id)
SELECT m.id, g.id
FROM (VALUES
    ('the-lantern-hour',      'romance'),
    ('the-lantern-hour',      'drama'),
    ('paper-constellations',  'animation'),
    ('paper-constellations',  'drama'),
    ('salt-and-static',       'sci-fi'),
    ('salt-and-static',       'thriller'),
    ('the-understudy',        'romance'),
    ('the-understudy',        'drama'),
    ('honey-in-the-walls',    'drama'),
    ('honey-in-the-walls',    'fantasy'),
    ('midnight-orchard',      'romance'),
    ('midnight-orchard',      'fantasy'),
    ('the-quiet-engine',      'sci-fi'),
    ('the-quiet-engine',      'drama'),
    ('long-way-to-tuesday',   'comedy'),
    ('long-way-to-tuesday',   'romance')
) AS v(movie_slug, genre_slug)
JOIN movies m ON m.slug = v.movie_slug
JOIN genres g ON g.slug = v.genre_slug
ON CONFLICT DO NOTHING;

-- Rooms ------------------------------------------------------------------------
INSERT INTO rooms (name, kind, seat_rows, seat_cols, stream_url)
SELECT * FROM (VALUES
    ('The Lantern Room',   'virtual',  8, 12, 'https://stream.virtualcinema.example/lantern'),
    ('The Orchard Room',   'virtual',  6, 10, 'https://stream.virtualcinema.example/orchard'),
    ('Rooftop 9',          'rooftop',  5,  8, 'https://stream.virtualcinema.example/rooftop'),
    ('Screen One',         'physical', 10, 16, NULL)
) AS v(name, kind, r, c, url)
WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE rooms.name = v.name);

-- Showtimes: rolling window so the demo is never empty -------------------------
INSERT INTO showtimes (movie_id, room_id, starts_at, price_cents, seats_total)
SELECT m.id, r.id, slot, price, r.seat_rows * r.seat_cols
FROM (
    VALUES
      ('the-lantern-hour',     'The Lantern Room', now() + INTERVAL '2 hours',  1200),
      ('paper-constellations', 'The Orchard Room', now() + INTERVAL '5 hours',   900),
      ('salt-and-static',      'The Lantern Room', now() + INTERVAL '1 day',    1400),
      ('midnight-orchard',     'Rooftop 9',        now() + INTERVAL '1 day 3 hours', 1600),
      ('the-quiet-engine',     'Screen One',       now() + INTERVAL '2 days',   1800),
      ('long-way-to-tuesday',  'The Orchard Room', now() + INTERVAL '2 days 4 hours', 800)
) AS v(movie_slug, room_name, slot, price)
JOIN movies m ON m.slug = v.movie_slug
JOIN rooms  r ON r.name = v.room_name
WHERE NOT EXISTS (
    SELECT 1 FROM showtimes s
     WHERE s.movie_id = m.id AND s.room_id = r.id
);

-- Shop catalog ---------------------------------------------------------------
INSERT INTO catalog_items
    (sku, name, kind, description, glyph, rarity, base_price_cents,
     is_golden, is_giftable, is_resellable, resale_floor_cents, stock, sort_order)
VALUES
    ('pop-caramel-01', 'Caramel Popcorn', 'popcorn',
     'Warm, salty, sweet. The standard-issue cinema comfort.',
     '🍿', 'standard', 450, FALSE, TRUE, TRUE, 200, NULL, 10),

    ('pop-golden-01', 'Golden Popcorn', 'popcorn',
     'A single kernel husked in gold leaf. The tradable token of the house; sell it on the market when the price is right.',
     '🌟', 'legendary', 5000, TRUE, TRUE, TRUE, 2500, NULL, 20),

    ('drink-sparkling-01', 'Sparkling Yuzu', 'drink',
     'Dry, cold, and loud enough to be heard over the opening titles.',
     '🥤', 'standard', 600, FALSE, TRUE, TRUE, 300, NULL, 30),

    ('drink-ember-01', 'Ember Cola', 'drink',
     'Smoked vanilla cola in a glass bottle. Pairs with anything.',
     '🧃', 'premium', 750, FALSE, TRUE, TRUE, 350, NULL, 40),

    ('flower-peony-01', 'Peony Stem', 'flower',
     'A single peony, sent to someone in the party. They see it arrive, live.',
     '🌸', 'standard', 300, FALSE, TRUE, TRUE, 100, NULL, 50),

    ('flower-rose-01', 'Midnight Rose', 'flower',
     'Deep red, long stem. The one you send when you mean it.',
     '🌹', 'premium', 900, FALSE, TRUE, TRUE, 400, NULL, 60),

    ('ring-silver-01', 'Silver Band', 'ring',
     'Simple, polished, unshowy. Arrives on their seat armrest.',
     '💍', 'premium', 2400, FALSE, TRUE, TRUE, 900, NULL, 70),

    ('ring-eternal-01', 'Eternal Ring', 'ring',
     'A full circle of lab-grown stone. Reserved for the final scene.',
     '💎', 'rare', 12000, FALSE, TRUE, TRUE, 5000, NULL, 80)
ON CONFLICT (sku) DO NOTHING;

-- Demo accounts ---------------------------------------------------------------
-- Password for all demo users: Cinema!2345
-- Hash is bcrypt(cost 12) and is re-hashed by the seed script at first login
-- verification. Kept in one place so scripts/seed-demo.ps1 can override it.
INSERT INTO users (email, handle, display_name, password_hash, email_verified_at, role)
VALUES
    ('ada@virtualcinema.example',   'ada',   'Ada Okonkwo',  '!seed-placeholder!', now(), 'host'),
    ('tobi@virtualcinema.example',  'tobi',  'Tobi Adeyemi', '!seed-placeholder!', now(), 'member'),
    ('mira@virtualcinema.example',  'mira',  'Mira Lindqvist', '!seed-placeholder!', now(), 'member'),
    ('staff@virtualcinema.example', 'staff', 'Box Office',   '!seed-placeholder!', now(), 'boxoffice')
ON CONFLICT (email) DO NOTHING;

-- One wallet per demo user, credited from treasury.
INSERT INTO accounts (owner_type, owner_id, currency)
SELECT 'user', u.id, 'USD' FROM users u
WHERE u.email LIKE '%@virtualcinema.example'
ON CONFLICT DO NOTHING;

-- Fund those wallets through the ledger, never by writing balances directly.
-- One balanced transaction: treasury out, every demo wallet in.
DO $$
DECLARE
    v_treasury UUID;
    v_tx       UUID;
    v_amount   BIGINT := 25000;   -- $250.00 of demo money
    v_count    INT;
    r          RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM ledger_transactions WHERE idempotency_key = 'seed:demo-funding') THEN
        RETURN;
    END IF;

    SELECT id INTO v_treasury FROM accounts WHERE owner_type = 'system' AND code = 'treasury';
    IF v_treasury IS NULL THEN
        RETURN;
    END IF;

    SELECT count(*) INTO v_count
      FROM accounts a JOIN users u ON u.id = a.owner_id
     WHERE a.owner_type = 'user' AND u.email LIKE '%@virtualcinema.example';
    IF v_count = 0 THEN
        RETURN;
    END IF;

    INSERT INTO ledger_transactions (kind, memo, idempotency_key)
    VALUES ('grant', 'Demo starting balance', 'seed:demo-funding')
    RETURNING id INTO v_tx;

    INSERT INTO ledger_postings (tx_id, account_id, amount)
    VALUES (v_tx, v_treasury, -(v_amount * v_count));

    FOR r IN SELECT a.id
               FROM accounts a JOIN users u ON u.id = a.owner_id
              WHERE a.owner_type = 'user' AND u.email LIKE '%@virtualcinema.example'
    LOOP
        INSERT INTO ledger_postings (tx_id, account_id, amount) VALUES (v_tx, r.id, v_amount);
    END LOOP;

    RAISE NOTICE 'funded % demo wallets with % cents each', v_count, v_amount;
END $$;
