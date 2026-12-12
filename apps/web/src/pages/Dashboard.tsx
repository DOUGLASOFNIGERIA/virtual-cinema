import { useState } from "react";
import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import type { ActivityItem, Order, Party, ReceivedGift, Showtime, Wallet } from "@contracts";
import { APP_LINKS, api, dayLabel, money } from "../api";
import { useAsync, useCountUp, useSession } from "../state";
import { DayBadge, EmptyState, ErrorNote, Modal, Spinner } from "../components/ui";
import { InvitePanel, PartyCard, PartyComposer } from "../components/Party";

const EASE = [0.22, 1, 0.36, 1] as const;

interface DashData {
  parties: Party[];
  orders: Order[];
  wallet: Wallet | null;
  gifts: ReceivedGift[];
  activity: ActivityItem[];
  showtimes: Showtime[];
  failed: number;
}

function settled<T>(result: PromiseSettledResult<T>, fallback: T): T {
  return result.status === "fulfilled" ? result.value : fallback;
}

async function loadDashboard(): Promise<DashData> {
  const [parties, orders, wallet, gifts, activity, showtimes] = await Promise.allSettled([
    api.me.parties(),
    api.orders.list(10),
    api.wallet.get(),
    api.gifts.received(),
    api.me.activity(8),
    api.showtimes.list({ limit: 3 }),
  ]);

  const results = [parties, orders, wallet, gifts, activity, showtimes];
  return {
    parties: settled(parties, { parties: [] }).parties ?? [],
    orders: settled(orders, { items: [] }).items ?? [],
    wallet: settled(wallet, { wallet: null as unknown as Wallet }).wallet ?? null,
    gifts: settled(gifts, { items: [] }).items ?? [],
    activity: settled(activity, { items: [] }).items ?? [],
    showtimes: settled(showtimes, { items: [] }).items ?? [],
    failed: results.filter((result) => result.status === "rejected").length,
  };
}

function ActivityLine({ item }: { item: ActivityItem }) {
  const title = typeof item.data.title === "string" ? item.data.title : null;
  const labels: Record<string, string> = {
    party_created: "You opened a screening room",
    party_joined: "You joined a screening room",
    invite_accepted: "An invitation was accepted",
    party_ended: "A screening ended",
    party_started: "A screening went live",
  };
  const glyphs: Record<string, string> = {
    party_created: "✦",
    party_joined: "❦",
    invite_accepted: "✉",
    party_ended: "◼",
    party_started: "▶",
  };

  return (
    <div className="feed__item">
      <span className="feed__dot" aria-hidden="true">
        {glyphs[item.kind] ?? "•"}
      </span>
      <div>
        <p className="feed__text">
          {labels[item.kind] ?? "Activity"}
          {title ? <strong style={{ color: "var(--vc-cream)" }}> — {title}</strong> : null}
        </p>
        <p className="feed__time">{dayLabel(item.createdAt)}</p>
      </div>
    </div>
  );
}

export function Dashboard() {
  const { session } = useSession();
  const data = useAsync(loadDashboard, []);
  const [composer, setComposer] = useState(false);
  const [inviteParty, setInviteParty] = useState<Party | null>(null);

  const walletCents = data.data?.wallet?.balanceCents ?? 0;
  const animatedBalance = useCountUp(walletCents);
  const tickets = (data.data?.orders ?? []).reduce((total, order) => total + (order.ticketCount ?? 0), 0);
  const liveParties = (data.data?.parties ?? []).filter((party) => party.status === "live" || party.status === "scheduled");

  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="page vc-shell">
      <div className="dash-head">
        <div>
          <span className="vc-eyebrow">The lobby</span>
          <h1>
            {greeting}, {session?.user.displayName.split(" ")[0] ?? "friend"}.
          </h1>
          <p className="vc-dim">Here is where the night stands.</p>
        </div>
        <div className="row wrap" style={{ gap: "0.6rem" }}>
          <button type="button" className="vc-btn vc-btn--gold" onClick={() => setComposer(true)}>
            New watch party
          </button>
          <Link to="/movies" className="vc-btn vc-btn--ghost">
            Browse films
          </Link>
        </div>
      </div>

      {data.loading ? (
        <div className="page-loading">
          <Spinner />
          <span>Lighting the screen…</span>
        </div>
      ) : null}

      {data.error ? <ErrorNote message={data.error} onRetry={data.reload} /> : null}

      {data.data ? (
        <>
          {data.data.failed ? (
            <p className="note" style={{ marginBottom: "1.2rem" }}>
              Some panels could not reach their service. The rest of the lobby still works.
            </p>
          ) : null}

          <div className="stat-grid">
            <motion.div
              className="vc-card stat"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, ease: EASE }}
            >
              <span className="stat__label">Wallet</span>
              <span className="stat__value">{money(animatedBalance)}</span>
              <a className="stat__hint" href={`${APP_LINKS.boxoffice}/wallet`}>
                Top up at the box office →
              </a>
            </motion.div>
            <motion.div
              className="vc-card stat"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.06, ease: EASE }}
            >
              <span className="stat__label">Tickets held</span>
              <span className="stat__value">{tickets}</span>
              <a className="stat__hint" href={`${APP_LINKS.boxoffice}/orders`}>
                See your stubs →
              </a>
            </motion.div>
            <motion.div
              className="vc-card stat"
              initial={{ opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.45, delay: 0.12, ease: EASE }}
            >
              <span className="stat__label">Rooms you belong to</span>
              <span className="stat__value">{data.data.parties.length}</span>
              <span className="stat__hint">{liveParties.length} scheduled or live</span>
            </motion.div>
          </div>

          <div className="dash-grid">
            <div className="stack">
              <section className="panel vc-card">
                <div className="panel__head">
                  <h3>Your screening rooms</h3>
                  <Link to="/parties" className="vc-link-btn">
                    Manage all
                  </Link>
                </div>

                {data.data.parties.length ? (
                  <div className="stack" style={{ gap: "0.85rem" }}>
                    {data.data.parties.slice(0, 4).map((party) => (
                      <PartyCard key={party.id} party={party} onInvite={setInviteParty} />
                    ))}
                  </div>
                ) : (
                  <EmptyState
                    glyph="✂"
                    title="No rooms yet"
                    action={
                      <button type="button" className="vc-btn vc-btn--gold vc-btn--sm" onClick={() => setComposer(true)}>
                        Open your first party
                      </button>
                    }
                  >
                    A watch party is a private room with chat, reactions and gifts. Open one and send the code
                    to the people you want beside you.
                  </EmptyState>
                )}
              </section>

              <section className="panel vc-card">
                <div className="panel__head">
                  <h3>Coming up at the cinema</h3>
                  <a href={APP_LINKS.boxoffice} className="vc-link-btn">
                    Box office
                  </a>
                </div>
                {data.data.showtimes.length ? (
                  <div className="showtime-list">
                    {data.data.showtimes.map((showtime) => (
                      <a
                        key={showtime.id}
                        href={`${APP_LINKS.boxoffice}/showtime/${showtime.id}`}
                        className="showtime-row"
                      >
                        <div>
                          <p className="showtime-row__time">{showtime.movie.title}</p>
                          <p className="showtime-row__room">
                            {showtime.room.name} · <DayBadge value={showtime.startsAt} />
                          </p>
                        </div>
                        <span className="showtime-row__seats">{showtime.seatsRemaining} free</span>
                        <span className="showtime-row__price">{money(showtime.priceCents, showtime.currency)}</span>
                      </a>
                    ))}
                  </div>
                ) : (
                  <p className="vc-dim" style={{ fontSize: "0.86rem" }}>
                    The next programme is not on sale yet.
                  </p>
                )}
              </section>
            </div>

            <div className="stack">
              <section className="panel vc-card">
                <div className="panel__head">
                  <h3>Gifts received</h3>
                  <a href={`${APP_LINKS.boxoffice}/shop`} className="vc-link-btn">
                    Concessions
                  </a>
                </div>
                {data.data.gifts.length ? (
                  <div className="gift-strip">
                    {data.data.gifts.slice(0, 8).map((gift) => (
                      <div key={gift.id} className="gift-chip">
                        <span className="gift-chip__glyph" aria-hidden="true">
                          {gift.catalog.glyph}
                        </span>
                        <span className="gift-chip__name">{gift.catalog.name}</span>
                        <span className="gift-chip__from">from {gift.from.displayName}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="vc-dim" style={{ fontSize: "0.86rem" }}>
                    Nothing yet. Golden popcorn tends to arrive once the film starts.
                  </p>
                )}
              </section>

              <section className="panel vc-card">
                <div className="panel__head">
                  <h3>Recent activity</h3>
                </div>
                {data.data.activity.length ? (
                  <div className="feed">
                    {data.data.activity.map((item) => (
                      <ActivityLine key={item.id} item={item} />
                    ))}
                  </div>
                ) : (
                  <p className="vc-dim" style={{ fontSize: "0.86rem" }}>
                    Your cinema history starts tonight.
                  </p>
                )}
              </section>
            </div>
          </div>
        </>
      ) : null}

      <Modal open={composer} onClose={() => setComposer(false)} eyebrow="New screening room" title="Open a watch party">
        <PartyComposer
          onCreated={(party) => {
            setComposer(false);
            setInviteParty(party);
            data.reload();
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
