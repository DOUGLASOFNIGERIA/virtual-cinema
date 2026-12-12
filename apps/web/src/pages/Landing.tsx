import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import { APP_LINKS, api, money } from "../api";
import { useAsync, useSession } from "../state";
import { DayBadge, ErrorNote, PosterArt, SkeletonCards } from "../components/ui";

const EASE = [0.22, 1, 0.36, 1] as const;

const ACTS = [
  {
    kicker: "Act one",
    title: "Open the doors",
    body: "Create your account, confirm the code from your inbox, and the lobby is yours.",
    glyph: "❦",
  },
  {
    kicker: "Act two",
    title: "Choose the film",
    body: "Browse what is showing, read the room, and take your seats in the box office.",
    glyph: "◍",
  },
  {
    kicker: "Act three",
    title: "Bring everyone in",
    body: "Open a watch party, share the code, and send golden popcorn while the credits roll.",
    glyph: "♛",
  },
];

export function Landing() {
  const { signedIn, session } = useSession();
  const featured = useAsync(() => api.movies.list({ sort: "featured", limit: 12 }), []);
  const showtimes = useAsync(() => api.showtimes.list({ limit: 4 }), []);

  const heroFilm = featured.data?.items[0];
  const rail = featured.data?.items ?? [];
  const marquee = [...rail, ...rail].slice(0, 14);

  return (
    <div className="page">
      <section className="vc-shell hero">
        <div className="hero__copy">
          <motion.span
            className="vc-eyebrow"
            initial={{ opacity: 0, x: -12 }}
            animate={{ opacity: 1, x: 0 }}
            transition={{ duration: 0.5, ease: EASE }}
          >
            A picture house in your pocket
          </motion.span>

          <motion.h1
            initial={{ opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.08, ease: EASE }}
          >
            Watch films with
            <br />
            the people you <span>love.</span>
          </motion.h1>

          <motion.p
            className="vc-lede"
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.7, delay: 0.18, ease: EASE }}
          >
            Virtual Cinema puts the whole night in one place: tickets, seats, a private screening
            room, live chat, and a concessions stand that sells golden popcorn. Distance stops
            being an excuse.
          </motion.p>

          <motion.div
            className="hero__actions"
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.28, ease: EASE }}
          >
            {signedIn ? (
              <Link to="/dashboard" className="vc-btn vc-btn--gold">
                Back to the lobby
              </Link>
            ) : (
              <Link to="/signup" className="vc-btn vc-btn--gold">
                Take your seat
              </Link>
            )}
            <Link to="/movies" className="vc-btn vc-btn--ghost">
              Browse tonight
            </Link>
            <a href={APP_LINKS.party} className="vc-btn vc-btn--ghost">
              Join with a code
            </a>
          </motion.div>

          <motion.div
            className="hero__meta"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.8, delay: 0.45 }}
          >
            <span>Three services, one night</span>
            <span>Tickets &amp; concessions</span>
            <span>Live rooms with chat</span>
          </motion.div>

          {signedIn && session ? (
            <p className="note">
              Signed in as {session.user.displayName}. Your tickets, wallet and parties are waiting
              in the dashboard.
            </p>
          ) : null}
        </div>

        <motion.div
          className="hero__art"
          initial={{ opacity: 0, scale: 0.94, rotate: -2 }}
          animate={{ opacity: 1, scale: 1, rotate: 0 }}
          transition={{ duration: 0.9, delay: 0.2, ease: EASE }}
        >
          <div className="hero__frame">
            {heroFilm ? (
              <PosterArt meta={heroFilm} className="hero__poster" />
            ) : (
              <div className="skeleton" style={{ height: "100%" }} />
            )}
          </div>
          <div className="hero__stub">
            <small>{heroFilm ? "Now showing" : "Opening soon"}</small>
            <strong>{heroFilm?.title ?? "The Virtual Cinema"}</strong>
            <em>{heroFilm ? `${heroFilm.genres[0] ?? "Feature"} · ${heroFilm.ageRating}` : "Tonight"}</em>
          </div>
        </motion.div>
      </section>

      {marquee.length ? (
        <div className="title-marquee" aria-hidden="true">
          <div className="title-marquee__track">
            {[0, 1].map((pass) => (
              <span key={pass}>
                {marquee.map((movie, index) => (
                  <span key={`${movie.id}-${pass}-${index}`}>{movie.title}</span>
                ))}
              </span>
            ))}
          </div>
        </div>
      ) : null}

      <section className="vc-shell section">
        <div className="section-head">
          <div>
            <span className="vc-eyebrow">On the screen</span>
            <h2>Tonight's programme</h2>
          </div>
          <Link to="/movies" className="vc-btn vc-btn--ghost vc-btn--sm">
            Full programme
          </Link>
        </div>

        {featured.loading ? <SkeletonCards /> : null}
        {featured.error ? <ErrorNote message={featured.error} onRetry={featured.reload} /> : null}
        {rail.length ? (
          <div className="rail">
            {rail.slice(0, 6).map((movie, index) => (
              <motion.div
                key={movie.id}
                initial={{ opacity: 0, y: 22 }}
                whileInView={{ opacity: 1, y: 0 }}
                viewport={{ once: true, margin: "-60px" }}
                transition={{ duration: 0.5, delay: index * 0.05, ease: EASE }}
              >
                <Link to={`/movies/${movie.slug}`} className="poster-card">
                  <PosterArt meta={movie} />
                  <div className="poster-meta">
                    <span className="poster-name">{movie.title}</span>
                    <span>{movie.runtimeMinutes}m</span>
                  </div>
                </Link>
              </motion.div>
            ))}
          </div>
        ) : null}
      </section>

      <section className="vc-shell section">
        <div className="section-head">
          <div>
            <span className="vc-eyebrow">Box office</span>
            <h2>Next screenings</h2>
          </div>
          <a href={APP_LINKS.boxoffice} className="vc-btn vc-btn--ghost vc-btn--sm">
            Pick seats
          </a>
        </div>

        {showtimes.loading ? (
          <div className="rail" aria-hidden="true">
            {Array.from({ length: 3 }, (_, index) => (
              <div key={index} className="skeleton" style={{ height: 92, borderRadius: 14 }} />
            ))}
          </div>
        ) : null}
        {showtimes.error ? <ErrorNote message={showtimes.error} onRetry={showtimes.reload} /> : null}

        {showtimes.data?.items.length ? (
          <div className="showtime-list">
            {showtimes.data.items.map((showtime, index) => (
              <motion.a
                key={showtime.id}
                href={`${APP_LINKS.boxoffice}/showtime/${showtime.id}`}
                className="showtime-row"
                initial={{ opacity: 0, x: -14 }}
                whileInView={{ opacity: 1, x: 0 }}
                viewport={{ once: true }}
                transition={{ duration: 0.45, delay: index * 0.06, ease: EASE }}
              >
                <div>
                  <p className="showtime-row__time">{showtime.movie.title}</p>
                  <p className="showtime-row__room">
                    {showtime.room.name} · <DayBadge value={showtime.startsAt} />
                  </p>
                </div>
                <span className="showtime-row__seats">
                  {showtime.seatsRemaining} of {showtime.seatsTotal} seats free
                </span>
                <span className="showtime-row__price">{money(showtime.priceCents, showtime.currency)}</span>
              </motion.a>
            ))}
          </div>
        ) : null}
      </section>

      <section className="vc-shell section">
        <div className="section-head">
          <div>
            <span className="vc-eyebrow">How the night works</span>
            <h2>Three acts, no queues</h2>
          </div>
        </div>
        <div className="stat-grid">
          {ACTS.map((act, index) => (
            <motion.article
              key={act.kicker}
              className="vc-card panel"
              initial={{ opacity: 0, y: 26 }}
              whileInView={{ opacity: 1, y: 0 }}
              viewport={{ once: true, margin: "-40px" }}
              transition={{ duration: 0.55, delay: index * 0.1, ease: EASE }}
            >
              <span style={{ fontSize: "1.7rem", color: "var(--vc-gold)" }} aria-hidden="true">
                {act.glyph}
              </span>
              <span className="kicker">{act.kicker}</span>
              <h3>{act.title}</h3>
              <p className="vc-dim" style={{ fontSize: "0.88rem" }}>
                {act.body}
              </p>
            </motion.article>
          ))}
        </div>
      </section>
    </div>
  );
}
