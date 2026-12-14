-- ---------------------------------------------------------------------------
-- Real screening media.
--
-- Every film gets a playable stream. HLS (`.m3u8`) is preferred because the
-- player can pick a lower bitrate on a poor connection; MP4 gives the player a
-- plain progressive fallback with range-request seeking.
--
-- All sources are freely licensed / public domain demo material:
--   test-streams.mux.dev / devstreaming-cdn.apple.com  (HLS test streams)
--   archive.org                                      (public domain films)
--
-- Idempotent on purpose: the cloud database may have been migrated by hand.
-- ---------------------------------------------------------------------------

ALTER TABLE movies ADD COLUMN IF NOT EXISTS stream_url TEXT;

UPDATE movies SET stream_url = CASE slug
    WHEN 'the-lantern-hour'    THEN 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
    WHEN 'paper-constellations' THEN 'https://devstreaming-cdn.apple.com/videos/streaming/examples/img_bipbop_adv_example_fmp4/master.m3u8'
    WHEN 'salt-and-static'     THEN 'https://test-streams.mux.dev/tos_ismc/main.m3u8'
    WHEN 'the-understudy'      THEN 'https://archive.org/download/his_girl_friday/his_girl_friday_512kb.mp4'
    WHEN 'midnight-orchard'    THEN 'https://archive.org/download/Nosferatu1922/Nosferatu.mp4'
    WHEN 'the-quiet-engine'    THEN 'https://archive.org/download/TheGeneral/The_General_512kb.mp4'
    WHEN 'long-way-to-tuesday' THEN 'https://test-streams.mux.dev/pts_shift/master.m3u8'
    WHEN 'honey-in-the-walls'  THEN 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
    ELSE stream_url
END
WHERE slug IN (
    'the-lantern-hour', 'paper-constellations', 'salt-and-static', 'the-understudy',
    'midnight-orchard', 'the-quiet-engine', 'long-way-to-tuesday', 'honey-in-the-walls'
);

-- Any film without a source still plays something rather than a dead screen.
UPDATE movies
   SET stream_url = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
 WHERE stream_url IS NULL;

-- Rooms stream the same catalogue: the main room gets the adaptive HLS source,
-- the smaller rooms get the public-domain films.
UPDATE rooms SET stream_url = 'https://test-streams.mux.dev/x36xhzz/x36xhzz.m3u8'
 WHERE kind = 'virtual' AND name = 'The Lantern Room';
UPDATE rooms SET stream_url = 'https://archive.org/download/Nosferatu1922/Nosferatu.mp4'
 WHERE kind = 'virtual' AND name = 'The Orchard Room';
UPDATE rooms SET stream_url = 'https://test-streams.mux.dev/pts_shift/master.m3u8'
 WHERE kind = 'virtual' AND name = 'Rooftop 9';
