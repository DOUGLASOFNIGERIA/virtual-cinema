import { useState, type CSSProperties, type FormEvent } from "react";
import { motion } from "framer-motion";
import type { Party } from "@contracts";
import { ApiError } from "@contracts";
import { APP_LINKS, api } from "../api";
import { useAsync, useToast } from "../state";
import { DayBadge, Spinner, StatusBadge } from "./ui";

const EASE = [0.22, 1, 0.36, 1] as const;

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function PartyCard({ party, onInvite }: { party: Party; onInvite: (party: Party) => void }) {
  const { toast } = useToast();
  const accent = party.movie?.accentHex ?? "#e9b44c";

  return (
    <motion.article
      className="vc-card vc-grain party-card"
      style={{ "--accent": accent } as CSSProperties}
      whileHover={{ y: -4 }}
      transition={{ duration: 0.3, ease: EASE }}
    >
      <span className="party-card__accent" aria-hidden="true" />
      <div className="row row--between wrap">
        <StatusBadge status={party.status} />
        <span className="vc-dim" style={{ fontSize: "0.74rem" }}>
          {party.role === "host" ? "You are hosting" : "Guest"} · {party.memberCount} in the room
        </span>
      </div>
      <h3 style={{ fontSize: "1.18rem" }}>{party.title}</h3>
      {party.movie ? (
        <p className="vc-dim" style={{ fontSize: "0.84rem" }}>
          {party.movie.title} · {party.movie.ageRating}
        </p>
      ) : (
        <p className="vc-dim" style={{ fontSize: "0.84rem" }}>
          Film to be chosen in the room
        </p>
      )}
      {party.startsAt ? (
        <p className="vc-dim" style={{ fontSize: "0.78rem" }}>
          Starts <DayBadge value={party.startsAt} />
        </p>
      ) : null}
      <div className="row wrap" style={{ justifyContent: "space-between", gap: "0.6rem" }}>
        <button
          type="button"
          className="party-code"
          style={{ background: "none", border: 0, cursor: "pointer", padding: 0 }}
          onClick={async () => {
            const copied = await copy(party.inviteCode);
            toast(copied ? "Invite code copied." : `Invite code: ${party.inviteCode}`, copied ? "jade" : "gold");
          }}
          title="Copy the invite code"
        >
          {party.inviteCode}
        </button>
        <div className="row" style={{ gap: "0.5rem" }}>
          <button type="button" className="vc-btn vc-btn--ghost vc-btn--sm" onClick={() => onInvite(party)}>
            Invite
          </button>
          <a className="vc-btn vc-btn--sm" href={`${APP_LINKS.party}/party/${party.id}`} target="_blank" rel="noreferrer">
            Enter room
          </a>
        </div>
      </div>
    </motion.article>
  );
}

export function InvitePanel({ party }: { party: Party }) {
  const { toast } = useToast();
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const link = token ? `${APP_LINKS.party}/join/${token}` : `${APP_LINKS.party}/join/${party.inviteCode}`;

  async function createInvite() {
    setBusy(true);
    setError(null);
    try {
      const result = await api.parties.createInvite(party.id, { label: "web invite" });
      setToken(result.invite.token);
      toast("A fresh invitation is sealed and ready.", "gold");
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not create an invitation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack" style={{ gap: "0.9rem" }}>
      <div className="invite-seal">
        <span className="kicker">{party.title}</span>
        <motion.span
          key={token ?? party.inviteCode}
          className="invite-seal__code"
          initial={{ scale: 1.5, opacity: 0, rotate: -6 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          transition={{ type: "spring", stiffness: 260, damping: 16 }}
        >
          {party.inviteCode}
        </motion.span>
        <span className="vc-hint">Share this code, or send the link below.</span>
      </div>

      <div className="row wrap" style={{ gap: "0.5rem" }}>
        <button
          type="button"
          className="vc-btn vc-btn--ghost vc-btn--sm"
          onClick={async () => {
            const copied = await copy(party.inviteCode);
            toast(copied ? "Code copied." : party.inviteCode, copied ? "jade" : "gold");
          }}
        >
          Copy code
        </button>
        <button
          type="button"
          className="vc-btn vc-btn--ghost vc-btn--sm"
          onClick={async () => {
            const copied = await copy(link);
            toast(copied ? "Link copied." : link, copied ? "jade" : "gold");
          }}
        >
          Copy link
        </button>
        <button type="button" className="vc-btn vc-btn--sm" onClick={() => void createInvite()} disabled={busy}>
          {busy ? <Spinner /> : null}
          {busy ? "Sealing" : "Create fresh link"}
        </button>
      </div>

      <p className="invite-seal__link">{link}</p>
      <p className="vc-hint">
        Invitations open in the party room app. Members sign in there with the same account.
      </p>
      {error ? <p className="vc-error">{error}</p> : null}
    </div>
  );
}

export function PartyComposer({
  defaultMovieId,
  defaultTitle,
  onCreated,
}: {
  defaultMovieId?: string;
  defaultTitle?: string;
  onCreated: (party: Party) => void;
}) {
  const { toast } = useToast();
  const movies = useAsync(() => api.movies.list({ limit: 40 }), []);
  const [title, setTitle] = useState(defaultTitle ?? "");
  const [movieId, setMovieId] = useState(defaultMovieId ?? "");
  const [maxGuests, setMaxGuests] = useState(8);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const party = await api.parties.create({
        title: title.trim(),
        movieId: movieId || null,
        maxGuests,
        visibility: "private",
      });
      toast("Your screening room is open.", "jade");
      setTitle("");
      onCreated(party);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : "Could not open the party.");
    } finally {
      setBusy(false);
    }
  }

  const selected = movies.data?.items.find((movie) => movie.id === movieId);

  return (
    <form className="stack" style={{ gap: "0.9rem" }} onSubmit={submit}>
      <label className="vc-field">
        <span>Party title</span>
        <input
          className="vc-input"
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder={selected ? `Friday night: ${selected.title}` : "Friday night with the usual suspects"}
          maxLength={80}
          required
          minLength={2}
        />
      </label>

      <div className="auth-grid" style={{ gap: "0.9rem" }}>
        <label className="vc-field">
          <span>Film</span>
          <select className="vc-select" value={movieId} onChange={(event) => setMovieId(event.target.value)}>
            <option value="">Choose in the room</option>
            {movies.data?.items.map((movie) => (
              <option key={movie.id} value={movie.id}>
                {movie.title} ({movie.releaseYear})
              </option>
            ))}
          </select>
        </label>
        <label className="vc-field">
          <span>Guest seats</span>
          <input
            className="vc-input"
            type="number"
            min={2}
            max={50}
            value={maxGuests}
            onChange={(event) => setMaxGuests(Number(event.target.value))}
          />
        </label>
      </div>

      {movies.loading ? <p className="vc-hint">Loading tonight's films…</p> : null}
      {selected ? (
        <p className="vc-hint">
          {selected.tagline || selected.synopsis.slice(0, 120)}
        </p>
      ) : null}
      {error ? <p className="vc-error">{error}</p> : null}

      <button type="submit" className="vc-btn vc-btn--gold vc-btn--block" disabled={busy || title.trim().length < 2}>
        {busy ? <Spinner /> : null}
        {busy ? "Opening the curtains" : "Open the party"}
      </button>
    </form>
  );
}
