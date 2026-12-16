import { useState } from "react";
import { motion } from "framer-motion";
import { Link, useNavigate, useParams } from "react-router-dom";
import { APP_LINKS, api, money } from "../api";
import { useAsync, useSession } from "../state";
import { DayBadge, ErrorNote, Modal, PosterArt, Spinner } from "../components/ui";
import { InvitePanel, PartyComposer } from "../components/Party";
import type { Party } from "@contracts";

const EASE = [0.22, 1, 0.36, 1] as const;

export function MoviePage() {
  const { idOrSlug = "" } = useParams();
  const { signedIn } = useSession();
  const navigate = useNavigate();
  const detail = useAsync(() => api.movies.get(idOrSlug), [idOrSlug]);
  const [composer, setComposer] = useState(false);
  const [created, setCreated] = useState<Party | null>(null);
  const [pendingMovie, setPendingMovie] = useState<string | undefined>(undefined);

  function hostParty(movieId?: string) {
    if (!signedIn) {
      navigate(`/login?next=${encodeURIComponent(`/movies/${idOrSlug}`)}`);
      return;
    }
    setComposer(true);
    setCreated(null);
    if (movieId) setPendingMovie(movieId);
  }

  const movie = detail.data?.movie;
  const showtimes = detail.data?.showtimes ?? [];

  return (
    <div className="page vc-shell">
      <p className="vc-hint" style={{ marginBottom: "1rem" }}>
        <Link to="/movies">← Back to the programme</Link>
      </p>

      {detail.loading ? (
        <div className="page-loading">
          <Spinner />
          <span>Threading the projector…</span>
        </div>
      ) : null}

      {detail.error ? (
        <ErrorNote
          message={
            detail.error.includes("404") || detail.error.toLowerCase().includes("not found")
              ? "That film is not in this programme."
              : detail.error
          }
          onRetry={detail.reload}
        />
      ) : null}

      {movie ? (
        <>
          <section className="detail-hero">
            <motion.div
              className="detail-hero__poster"
              initial={{ opacity: 0, scale: 0.96, rotate: -1.4 }}
              animate={{ opacity: 1, scale: 1, rotate: 0 }}
              transition={{ duration: 0.7, ease: EASE }}
            >
              <PosterArt meta={movie} className="hero__poster" />
            </motion.div>

            <motion.div
              className="detail-copy"
              initial={{ opacity: 0, y: 24 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.08, ease: EASE }}
            >
              <span className="vc-eyebrow">{movie.isFeatured ? "Featured presentation" : "Now showing"}</span>
              <h1>{movie.title}</h1>
              {movie.tagline ? (
                <p style={{ fontFamily: "var(--vc-font-display)", fontSize: "1.2rem", color: "var(--vc-gold)" }}>
                  {movie.tagline}
                </p>
              ) : null}

              <div className="detail-facts">
                <span>{movie.releaseYear}</span>
                <span>{movie.runtimeMinutes} min</span>
                <span>{movie.ageRating}</span>
                {typeof movie.criticScore === "number" ? <span>{movie.criticScore}% critics</span> : null}
                {movie.director ? <span>Directed by {movie.director}</span> : null}
                {movie.country ? <span>{movie.country}</span> : null}
                {movie.language ? <span>{movie.language}</span> : null}
                <span>{movie.genres.join(" · ")}</span>
              </div>

              <p className="vc-lede">{movie.synopsisFull || movie.synopsis}</p>

              <div className="row wrap" style={{ gap: "0.7rem" }}>
                <a
                  className="vc-btn vc-btn--gold"
                  href={showtimes[0] ? `${APP_LINKS.boxoffice}/showtime/${showtimes[0].id}` : APP_LINKS.boxoffice}
                >
                  Take a seat
                </a>
                <button type="button" className="vc-btn vc-btn--ghost" onClick={() => hostParty(movie.id)}>
                  Host a watch party
                </button>
                <a className="vc-btn vc-btn--ghost" href={APP_LINKS.party}>
                  Party rooms
                </a>
              </div>

              {!showtimes.length ? (
                <p className="note">No screenings are on sale for this film yet. A watch party works anyway.</p>
              ) : null}
            </motion.div>
          </section>

          {movie.streamUrl && /\.mp4($|\?)/i.test(movie.streamUrl) ? (
            <section className="section">
              <div className="section-head">
                <div>
                  <span className="vc-eyebrow">In the screening room</span>
                  <h2>Watch now</h2>
                </div>
                <a href={APP_LINKS.party} className="vc-btn vc-btn--ghost vc-btn--sm">
                  Open the party room
                </a>
              </div>
              <video className="movie-player" controls preload="metadata" playsInline src={movie.streamUrl} />
            </section>
          ) : null}

          <section className="section">
            <div className="section-head">
              <div>
                <span className="vc-eyebrow">Screenings</span>
                <h2>Choose a time</h2>
              </div>
              <a href={APP_LINKS.boxoffice} className="vc-btn vc-btn--ghost vc-btn--sm">
                Full box office
              </a>
            </div>

            {showtimes.length ? (
              <div className="showtime-list">
                {showtimes.map((showtime, index) => (
                  <motion.div
                    key={showtime.id}
                    className="showtime-row"
                    initial={{ opacity: 0, x: -16 }}
                    whileInView={{ opacity: 1, x: 0 }}
                    viewport={{ once: true }}
                    transition={{ duration: 0.45, delay: index * 0.05, ease: EASE }}
                  >
                    <div>
                      <p className="showtime-row__time">
                        <DayBadge value={showtime.startsAt} />
                      </p>
                      <p className="showtime-row__room">
                        {showtime.room.name} · {showtime.room.kind}
                      </p>
                    </div>
                    <span className="showtime-row__seats">
                      {showtime.seatsRemaining} of {showtime.seatsTotal} seats free
                    </span>
                    <div className="row" style={{ gap: "0.5rem" }}>
                      <span className="showtime-row__price">{money(showtime.priceCents, showtime.currency)}</span>
                      <a
                        className="vc-btn vc-btn--ghost vc-btn--sm"
                        href={`${APP_LINKS.boxoffice}/showtime/${showtime.id}`}
                      >
                        Seats
                      </a>
                      <button
                        type="button"
                        className="vc-btn vc-btn--sm"
                        onClick={() => hostParty(movie.id)}
                      >
                        Host
                      </button>
                    </div>
                  </motion.div>
                ))}
              </div>
            ) : (
              <p className="vc-dim">Nothing scheduled yet.</p>
            )}
          </section>
        </>
      ) : null}

      <Modal
        open={composer}
        onClose={() => {
          setComposer(false);
          setCreated(null);
        }}
        eyebrow="New screening room"
        title={movie ? `Host ${movie.title}` : "Host a watch party"}
      >
        {created ? (
          <InvitePanel party={created} />
        ) : (
          <PartyComposer
            defaultMovieId={pendingMovie ?? movie?.id}
            defaultTitle={movie ? `Watch party: ${movie.title}` : undefined}
            onCreated={(party) => {
              setCreated(party);
              detail.reload();
            }}
          />
        )}
      </Modal>
    </div>
  );
}
