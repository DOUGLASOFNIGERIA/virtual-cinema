import { useState, type FormEvent } from "react";
import { motion } from "framer-motion";
import type { Party } from "@contracts";
import { ApiError } from "@contracts";
import { api } from "../api";
import { useAsync, useToast } from "../state";
import { EmptyState, ErrorNote, Modal, Spinner } from "../components/ui";
import { InvitePanel, PartyCard, PartyComposer } from "../components/Party";

const EASE = [0.22, 1, 0.36, 1] as const;

export function Parties() {
  const { toast } = useToast();
  const parties = useAsync(() => api.me.parties(), []);
  const [composer, setComposer] = useState(false);
  const [inviteParty, setInviteParty] = useState<Party | null>(null);
  const [code, setCode] = useState("");
  const [joining, setJoining] = useState(false);

  async function join(event: FormEvent) {
    event.preventDefault();
    const trimmed = code.trim().toUpperCase();
    if (trimmed.length !== 8) return;
    setJoining(true);
    try {
      const party = await api.parties.joinByCode(trimmed);
      toast(`You are on the list for ${party.title}.`, "jade");
      setCode("");
      parties.reload();
      setInviteParty(party);
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : "That code did not open a door.", "rose");
    } finally {
      setJoining(false);
    }
  }

  const list = parties.data?.parties ?? [];

  return (
    <div className="page vc-shell">
      <div className="dash-head">
        <div>
          <span className="vc-eyebrow">Screening rooms</span>
          <h1>Your watch parties</h1>
          <p className="vc-dim">Private rooms with chat, reactions, gifts and shared playback.</p>
        </div>
        <button type="button" className="vc-btn vc-btn--gold" onClick={() => setComposer(true)}>
          New watch party
        </button>
      </div>

      <div className="dash-grid">
        <div className="stack">
          {parties.loading ? (
            <div className="page-loading">
              <Spinner />
              <span>Checking the guest list…</span>
            </div>
          ) : null}
          {parties.error ? <ErrorNote message={parties.error} onRetry={parties.reload} /> : null}

          {!parties.loading && !parties.error && list.length === 0 ? (
            <EmptyState
              glyph="✂"
              title="The room is quiet"
              action={
                <button type="button" className="vc-btn vc-btn--gold vc-btn--sm" onClick={() => setComposer(true)}>
                  Open a room
                </button>
              }
            >
              Host a watch party and send the code to the people you want beside you. Any film in the
              programme will do.
            </EmptyState>
          ) : null}

          <div className="stack" style={{ gap: "0.9rem" }}>
            {list.map((party, index) => (
              <motion.div
                key={party.id}
                initial={{ opacity: 0, y: 16 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4, delay: Math.min(index * 0.05, 0.3), ease: EASE }}
              >
                <PartyCard party={party} onInvite={setInviteParty} />
              </motion.div>
            ))}
          </div>
        </div>

        <div className="stack">
          <section className="panel vc-card">
            <div className="panel__head">
              <h3>Join with a code</h3>
            </div>
            <p className="vc-dim" style={{ fontSize: "0.86rem" }}>
              Eight characters, usually shared with the invitation.
            </p>
            <form className="stack" onSubmit={join} style={{ gap: "0.7rem" }}>
              <input
                className="vc-input vc-mono"
                value={code}
                onChange={(event) => setCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8))}
                placeholder="K7M2XQ9P"
                aria-label="Invite code"
                style={{ letterSpacing: "0.28em", textAlign: "center", fontSize: "1.05rem" }}
              />
              <button type="submit" className="vc-btn vc-btn--block" disabled={joining || code.length !== 8}>
                {joining ? <Spinner /> : null}
                {joining ? "Knocking" : "Join the party"}
              </button>
            </form>
          </section>

          <section className="vc-card panel">
            <span className="vc-eyebrow">In the room</span>
            <h3>What waits inside</h3>
            <ul className="vc-dim" style={{ fontSize: "0.86rem", paddingLeft: "1.1rem", margin: 0, display: "grid", gap: "0.45rem" }}>
              <li>Live presence — see who has arrived and who stepped away.</li>
              <li>Chat with reactions and typing indicators.</li>
              <li>Golden popcorn, drinks, flowers and rings sent mid-film.</li>
              <li>Host-led playback so everyone is on the same frame.</li>
            </ul>
            <p className="vc-hint">
              Rooms open in the party room app, a separate front end built for the live experience.
            </p>
          </section>
        </div>
      </div>

      <Modal open={composer} onClose={() => setComposer(false)} eyebrow="New screening room" title="Open a watch party">
        <PartyComposer
          onCreated={(party) => {
            setComposer(false);
            setInviteParty(party);
            parties.reload();
          }}
        />
      </Modal>

      <Modal
        open={Boolean(inviteParty)}
        onClose={() => setInviteParty(null)}
        eyebrow="Pass it on"
        title={inviteParty ? `Invite people to ${inviteParty.title}` : "Invite"}
      >
        {inviteParty ? <InvitePanel party={inviteParty} /> : null}
      </Modal>
    </div>
  );
}
