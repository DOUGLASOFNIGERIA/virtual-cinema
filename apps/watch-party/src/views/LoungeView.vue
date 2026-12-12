<script setup lang="ts">
import { computed, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { MovieCard, Party } from "@contracts";
import { api, config, currentUser, displayNameFor, formatApiError, isSignedIn, session } from "../api";

const route = useRoute();
const router = useRouter();

const user = computed(() => currentUser());
const signedIn = computed(() => isSignedIn());

/* ---------- Sign in ---------- */
const auth = reactive({ email: "ada@virtualcinema.example", password: "Cinema!2345" });
const authBusy = ref(false);
const authError = ref<string | null>(null);
const authNote = ref<string | null>(null);

function fillDemo(handle: string) {
  auth.email = `${handle}@virtualcinema.example`;
  auth.password = "Cinema!2345";
  authError.value = null;
  authNote.value = `Filled demo account for ${handle}.`;
}

async function signIn() {
  authError.value = null;
  authNote.value = null;
  authBusy.value = true;
  try {
    await api.auth.login({ email: auth.email.trim(), password: auth.password });
    auth.password = "";
    const next = typeof route.query.next === "string" ? route.query.next : null;
    if (next) {
      router.replace(next);
    }
  } catch (err) {
    authError.value = formatApiError(err);
  } finally {
    authBusy.value = false;
  }
}

/* ---------- Parties ---------- */
const parties = ref<Party[]>([]);
const partiesLoading = ref(false);
const partiesError = ref<string | null>(null);

async function loadParties() {
  if (!isSignedIn()) { parties.value = []; return; }
  partiesLoading.value = true;
  partiesError.value = null;
  try {
    const res = await api.parties.list();
    parties.value = [...(res.parties || [])].sort((a, b) => {
      const rank = (s: string) => (s === "live" ? 0 : s === "scheduled" ? 1 : 2);
      const r = rank(a.status) - rank(b.status);
      if (r !== 0) return r;
      return (b.createdAt || "").localeCompare(a.createdAt || "");
    });
  } catch (err) {
    partiesError.value = formatApiError(err);
  } finally {
    partiesLoading.value = false;
  }
}

watch(signedIn, (v) => { if (v) void loadParties(); else parties.value = []; }, { immediate: true });

/* ---------- Movies for picker ---------- */
const movies = ref<MovieCard[]>([]);
const moviesLoading = ref(false);
async function loadMovies() {
  moviesLoading.value = true;
  try {
    const res = await api.movies.list({ limit: 24, sort: "featured" });
    movies.value = res.items || [];
  } catch {
    // non-fatal; picker just stays empty
  } finally {
    moviesLoading.value = false;
  }
}
onMounted(() => { void loadMovies(); });

/* ---------- Create party ---------- */
const createForm = reactive({ title: "", maxGuests: 6, movieId: "" as string });
const createBusy = ref(false);
const createError = ref<string | null>(null);

async function createParty() {
  createError.value = null;
  const title = createForm.title.trim();
  if (!title) { createError.value = "Give your party a name."; return; }
  createBusy.value = true;
  try {
    const party = await api.parties.create({
      title,
      maxGuests: Math.max(2, Math.min(24, Number(createForm.maxGuests) || 6)),
      movieId: createForm.movieId || null,
      visibility: "private",
    });
    createForm.title = "";
    createForm.movieId = "";
    await router.push({ name: "party", params: { id: party.id } });
  } catch (err) {
    createError.value = formatApiError(err);
  } finally {
    createBusy.value = false;
  }
}

/* ---------- Join by code ---------- */
const joinCode = ref("");
const joinBusy = ref(false);
const joinError = ref<string | null>(null);

async function joinByCode() {
  joinError.value = null;
  const code = joinCode.value.trim().toUpperCase();
  if (!code) { joinError.value = "Enter an invite code."; return; }
  joinBusy.value = true;
  try {
    const party = await api.parties.joinByCode(code);
    joinCode.value = "";
    await router.push({ name: "party", params: { id: party.id } });
  } catch (err) {
    joinError.value = formatApiError(err);
  } finally {
    joinBusy.value = false;
  }
}

function enterParty(p: Party) {
  router.push({ name: "party", params: { id: p.id } });
}

function statusLabel(s: string) {
  if (s === "live") return "Live now";
  if (s === "scheduled") return "Scheduled";
  if (s === "ended") return "Ended";
  return s;
}

function accentFor(p: Party): string {
  return p.movie?.accentHex || "#e9b44c";
}

const liveCount = computed(() => parties.value.filter(p => p.status === "live").length);
const reason = computed(() => route.query.reason === "auth" ? "Sign in to enter the room." : null);
</script>

<template>
  <main class="page-wrap lounge">
    <section class="hero">
      <div class="hero-copy">
        <p class="vc-eyebrow vc-animate-up">The private screening room</p>
        <h1 class="vc-animate-up vc-delay-1">
          Watch together.
          <span class="hero-accent">Feel everything.</span>
        </h1>
        <p class="vc-lede vc-animate-up vc-delay-2">
          Host a live watch party, invite your people, trade gifts, and keep the room in sync —
          no matter where the couch is.
        </p>
        <div class="hero-stats vc-animate-up vc-delay-3" v-if="signedIn">
          <div class="stat">
            <span class="stat-num">{{ parties.length }}</span>
            <span class="stat-label">Your parties</span>
          </div>
          <div class="stat">
            <span class="stat-num live">{{ liveCount }}</span>
            <span class="stat-label">Live now</span>
          </div>
          <div class="stat">
            <span class="stat-num">{{ movies.length || "—" }}</span>
            <span class="stat-label">Films ready</span>
          </div>
        </div>
        <p v-else class="hero-note vc-animate-up vc-delay-3">
          <span class="note-dot" aria-hidden="true"></span>
          Sign in to host or join a room. Demo accounts are one click away.
        </p>
      </div>

      <div class="hero-panel vc-card vc-card--glow film-strip vc-animate-up vc-delay-2">
        <div class="panel-glow" aria-hidden="true"></div>

        <div v-if="!signedIn" class="auth-card">
          <div class="panel-head">
            <p class="vc-eyebrow">Step inside</p>
            <h2>Sign in</h2>
            <p class="panel-sub">Use a demo account or your own.</p>
          </div>

          <p v-if="reason" class="form-note" style="margin-bottom:0.75rem;">{{ reason }}</p>
          <p v-if="authError" class="form-error" role="alert">{{ authError }}</p>
          <p v-else-if="authNote" class="form-note">{{ authNote }}</p>

          <form class="form-stack" @submit.prevent="signIn" style="margin-top:0.9rem;">
            <label class="vc-field">
              <span>Email</span>
              <input class="vc-input" v-model="auth.email" type="email" autocomplete="email" placeholder="you@virtualcinema.example" required />
            </label>
            <label class="vc-field">
              <span>Password</span>
              <input class="vc-input" v-model="auth.password" type="password" autocomplete="current-password" placeholder="Your password" required />
            </label>
            <button class="vc-btn vc-btn--gold vc-btn--block" type="submit" :disabled="authBusy">
              <span v-if="authBusy" class="vc-spinner" aria-hidden="true"></span>
              {{ authBusy ? "Signing in…" : "Enter the lounge" }}
            </button>
          </form>

          <div class="demo-row">
            <span class="demo-label">Demo:</span>
            <button v-for="h in ['ada','mira','tobi','staff']" :key="h" type="button" class="vc-chip" @click="fillDemo(h)">{{ '@' + h }}</button>
          </div>
          <p class="vc-hint" style="margin-top:0.75rem;">Password for all demos: <code class="inline-code">Cinema!2345</code></p>
        </div>

        <div v-else class="auth-card signed-in-card">
          <div class="panel-head">
            <p class="vc-eyebrow">Welcome back</p>
            <h2>Hello, {{ displayNameFor(user).split(" ")[0] }}.</h2>
            <p class="panel-sub">Your room is ready. Start something new or slip back into a party.</p>
          </div>
          <div class="signed-in-as">
            <span class="avatar lg" aria-hidden="true">{{ (displayNameFor(user)[0] || "?").toUpperCase() }}</span>
            <div>
              <div class="signed-name">{{ displayNameFor(user) }}</div>
              <div class="signed-email">{{ user?.email }}</div>
            </div>
          </div>
          <div class="quick-actions">
            <a class="vc-btn vc-btn--ghost vc-btn--sm" :href="config.webUrl" target="_blank" rel="noreferrer">Browse films ↗</a>
            <a class="vc-btn vc-btn--ghost vc-btn--sm" :href="config.boxofficeAppUrl" target="_blank" rel="noreferrer">Box office ↗</a>
          </div>
        </div>
      </div>
    </section>

    <div v-if="signedIn" class="lounge-grid">
      <section class="lounge-main">
        <div class="section-head">
          <div>
            <p class="vc-eyebrow">Your screenings</p>
            <h2>Pick a room</h2>
            <p>Live parties float to the top. Jump back in anytime.</p>
          </div>
          <button class="vc-btn vc-btn--ghost vc-btn--sm" @click="loadParties" :disabled="partiesLoading">
            {{ partiesLoading ? "Refreshing…" : "Refresh" }}
          </button>
        </div>

        <p v-if="partiesError" class="form-error" role="alert">{{ partiesError }}</p>

        <div v-if="partiesLoading && parties.length === 0" class="party-list">
          <div v-for="n in 3" :key="n" class="party-card skel-card">
            <div class="skel" style="height:14px; width:40%; margin-bottom:14px;"></div>
            <div class="skel" style="height:26px; width:70%; margin-bottom:10px;"></div>
            <div class="skel" style="height:12px; width:55%;"></div>
          </div>
        </div>

        <div v-else-if="parties.length === 0" class="empty-state">
          <div class="empty-icon" aria-hidden="true">🎞️</div>
          <h3>No parties yet</h3>
          <p>Create the first one — pick a film, name the room, and invite your people.</p>
        </div>

        <TransitionGroup v-else name="list" tag="div" class="party-list">
          <button
            v-for="(p, i) in parties"
            :key="p.id"
            class="party-card"
            :style="{ '--accent': accentFor(p), animationDelay: `${Math.min(i, 8) * 40}ms` }"
            @click="enterParty(p)"
          >
            <div class="party-card-top">
              <span class="status-badge" :class="p.status">
                <span class="dot" aria-hidden="true"></span>
                {{ statusLabel(p.status) }}
              </span>
              <span class="party-code" :title="'Invite code ' + p.inviteCode">
                <span class="code-label">code</span> {{ p.inviteCode }}
              </span>
            </div>
            <h3 class="party-title">{{ p.title }}</h3>
            <p class="party-movie" v-if="p.movie">
              <span class="movie-dot" aria-hidden="true"></span>
              {{ p.movie.title }}
            </p>
            <p class="party-movie muted" v-else>Pick a film inside the room</p>
            <div class="party-meta mini-meta">
              <span><span aria-hidden="true">👥</span> {{ p.memberCount }} {{ p.memberCount === 1 ? 'seat' : 'seats' }}</span>
              <span v-if="p.hostName"><span aria-hidden="true">🎬</span> {{ p.hostName }}</span>
            </div>
            <span class="party-enter" aria-hidden="true">Enter <span class="arrow">→</span></span>
          </button>
        </TransitionGroup>
      </section>

      <aside class="lounge-side">
        <div class="side-card vc-card">
          <div class="side-card-head">
            <p class="vc-eyebrow">Host a screening</p>
            <h3>Create a party</h3>
          </div>
          <p v-if="createError" class="form-error" role="alert">{{ createError }}</p>
          <form class="form-stack" @submit.prevent="createParty">
            <label class="vc-field">
              <span>Party name</span>
              <input class="vc-input" v-model="createForm.title" maxlength="120" placeholder="Friday Night Frights" required />
            </label>
            <label class="vc-field">
              <span>Film (optional)</span>
              <select class="vc-select" v-model="createForm.movieId">
                <option value="">Choose a film…</option>
                <option v-for="m in movies" :key="m.id" :value="m.id">{{ m.title }} ({{ m.releaseYear }})</option>
              </select>
              <span class="vc-hint" v-if="moviesLoading">Loading films…</span>
            </label>
            <label class="vc-field">
              <span>Max guests</span>
              <input class="vc-input" v-model.number="createForm.maxGuests" type="number" min="2" max="24" />
            </label>
            <button class="vc-btn vc-btn--gold vc-btn--block" type="submit" :disabled="createBusy">
              <span v-if="createBusy" class="vc-spinner" aria-hidden="true"></span>
              {{ createBusy ? "Setting the stage…" : "Create party" }}
            </button>
          </form>
        </div>

        <div class="side-card vc-card">
          <div class="side-card-head">
            <p class="vc-eyebrow">Got a code?</p>
            <h3>Join a party</h3>
          </div>
          <p v-if="joinError" class="form-error" role="alert">{{ joinError }}</p>
          <form class="form-stack" @submit.prevent="joinByCode">
            <label class="vc-field">
              <span>Invite code</span>
              <input class="vc-input code-input" v-model="joinCode" maxlength="16" placeholder="e.g. AB12CD34" autocomplete="off" />
            </label>
            <button class="vc-btn vc-btn--ghost vc-btn--block" type="submit" :disabled="joinBusy">
              {{ joinBusy ? "Joining…" : "Join by code" }}
            </button>
          </form>
          <p class="vc-hint" style="margin-top:0.75rem;">Or open an invite link someone shared with you.</p>
        </div>
      </aside>
    </div>

    <section v-else class="public-teaser">
      <div class="teaser-grid">
        <div class="teaser-card">
          <div class="teaser-icon">🎬</div>
          <h3>Host the room</h3>
          <p>Pick a film, set the vibe, and control the playback for everyone.</p>
        </div>
        <div class="teaser-card">
          <div class="teaser-icon">💬</div>
          <h3>Talk through it</h3>
          <p>Live chat, reactions, and gifts that land right in the moment.</p>
        </div>
        <div class="teaser-card">
          <div class="teaser-icon">🎟️</div>
          <h3>Invite beautifully</h3>
          <p>Share a code or a link. One tap and they’re in their seat.</p>
        </div>
      </div>
    </section>
  </main>
</template>
<style scoped>
.lounge { padding-top: 1.5rem; }
.hero {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 0.85fr);
  gap: 2.2rem;
  align-items: stretch;
  margin-bottom: 2.5rem;
}
.hero-copy { padding: 1rem 0; display: flex; flex-direction: column; justify-content: center; }
.hero-copy h1 { margin: 0.6rem 0 1rem; max-width: 10ch; line-height: 0.98; font-size: clamp(2.6rem, 5.6vw, 4.6rem); }
.hero-accent { display: block; color: var(--vc-gold-soft); font-style: italic; font-weight: 600; }
.hero-copy .vc-lede { margin-top: 0.25rem; max-width: 46ch; font-size: 1.02rem; }
.hero-stats { display: flex; gap: 2rem; margin-top: 2rem; flex-wrap: wrap; }
.stat-num { display: block; font-family: var(--vc-font-display); font-size: 2rem; font-weight: 700; color: var(--vc-cream); line-height: 1; }
.stat-num.live { color: var(--vc-jade); }
.stat-label { display: block; font-size: 0.72rem; letter-spacing: 0.12em; text-transform: uppercase; color: var(--vc-muted); margin-top: 0.4rem; }
.hero-note { margin-top: 1.8rem; color: var(--vc-cream-dim); font-size: 0.9rem; display: flex; align-items: center; gap: 0.7rem; }
.note-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--vc-gold); box-shadow: 0 0 0 5px rgba(233,180,76,0.12); flex-shrink: 0; }

.hero-panel { padding: 2rem 2rem 1.75rem; overflow: hidden; min-height: 100%; display: flex; flex-direction: column; justify-content: center; }
.panel-glow { position: absolute; top: -20%; right: -10%; width: 260px; height: 260px; background: radial-gradient(circle, rgba(233,180,76,0.22) 0%, transparent 70%); pointer-events: none; }
.panel-head h2 { margin: 0.3rem 0 0.25rem; font-size: 1.9rem; }
.panel-sub { color: var(--vc-muted); font-size: 0.9rem; margin-bottom: 0.25rem; }
.demo-row { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-top: 1.1rem; padding-top: 1rem; border-top: 1px solid var(--vc-line); }
.demo-label { font-size: 0.72rem; color: var(--vc-muted); text-transform: uppercase; letter-spacing: 0.1em; font-weight: 600; }
.inline-code { font-family: var(--vc-font-mono); font-size: 0.82em; color: var(--vc-cream-dim); background: rgba(255,255,255,0.06); padding: 0.1rem 0.35rem; border-radius: 4px; }

.signed-in-as { display: flex; align-items: center; gap: 1rem; margin: 1.25rem 0; padding: 1rem; background: rgba(255,255,255,0.03); border: 1px solid var(--vc-line); border-radius: 14px; }
.signed-name { font-weight: 600; color: var(--vc-cream); }
.signed-email { font-size: 0.8rem; color: var(--vc-muted); margin-top: 2px; word-break: break-word; }
.quick-actions { display: flex; gap: 0.6rem; flex-wrap: wrap; margin-top: 0.5rem; }

/* grid */
.lounge-grid { display: grid; grid-template-columns: minmax(0, 1.6fr) minmax(0, 0.8fr); gap: 1.75rem; align-items: start; }
.lounge-side { display: grid; gap: 1.25rem; position: sticky; top: 88px; }
.side-card { padding: 1.4rem; }
.side-card-head { margin-bottom: 1rem; }
.side-card-head h3 { margin-top: 0.3rem; font-size: 1.45rem; }

/* party cards */
.party-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 1rem; }
.party-card {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.55rem;
  padding: 1.25rem 1.25rem 1.1rem;
  background: linear-gradient(180deg, rgba(255,255,255,0.045), rgba(255,255,255,0.015)), var(--vc-ink-2);
  border: 1px solid var(--vc-line);
  border-radius: var(--vc-radius);
  color: inherit;
  text-align: left;
  cursor: pointer;
  transition: transform var(--vc-base) var(--vc-ease), box-shadow var(--vc-base) var(--vc-ease), border-color var(--vc-base) var(--vc-ease);
  overflow: hidden;
  animation: vc-fade-up 520ms var(--vc-ease) both;
}
.party-card::before {
  content: "";
  position: absolute;
  top: 0; left: 0; right: 0;
  height: 3px;
  background: linear-gradient(90deg, var(--accent, var(--vc-gold)), transparent 85%);
  opacity: 0.9;
}
.party-card:hover { transform: translateY(-5px); box-shadow: 0 24px 50px -20px rgba(0,0,0,0.75), 0 0 0 1px rgba(233,180,76,0.16); border-color: rgba(233,180,76,0.28); }
.party-card:focus-visible { outline: 2px solid var(--vc-gold); outline-offset: 3px; }
.party-card-top { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; width: 100%; margin-bottom: 0.25rem; }
.party-code { font-size: 0.68rem; color: var(--vc-muted); font-family: var(--vc-font-mono); letter-spacing: 0.04em; }
.code-label { color: #6f675f; font-family: var(--vc-font-body); letter-spacing: 0.08em; text-transform: uppercase; margin-right: 0.25rem; font-size: 0.6rem; }
.party-title { font-size: 1.3rem; line-height: 1.15; margin: 0.1rem 0; font-family: var(--vc-font-display); }
.party-movie { font-size: 0.84rem; color: var(--vc-cream-dim); display: flex; align-items: center; gap: 0.5rem; }
.party-movie.muted { color: var(--vc-muted); font-style: italic; }
.movie-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent, var(--vc-gold)); box-shadow: 0 0 0 3px rgba(233,180,76,0.12); flex-shrink: 0; }
.party-meta { margin-top: 0.4rem; }
.party-enter { margin-top: auto; padding-top: 0.8rem; font-size: 0.78rem; font-weight: 600; color: var(--vc-gold); letter-spacing: 0.02em; display: inline-flex; align-items: center; gap: 0.4rem; }
.party-enter .arrow { transition: transform var(--vc-fast) var(--vc-ease); display: inline-block; }
.party-card:hover .party-enter .arrow { transform: translateX(5px); }

.skel-card { min-height: 170px; pointer-events: none; }

/* list transition */
.list-enter-active { transition: all 360ms var(--vc-ease); }
.list-leave-active { transition: all 220ms ease; position: relative; }
.list-enter-from, .list-leave-to { opacity: 0; transform: translateY(12px); }

/* public teaser */
.public-teaser { margin-top: 1rem; padding: 1rem 0 2rem; }
.teaser-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1.25rem; }
.teaser-card {
  padding: 1.6rem 1.4rem;
  border: 1px solid var(--vc-line);
  border-radius: var(--vc-radius);
  background: rgba(255,255,255,0.02);
  transition: transform var(--vc-base) var(--vc-ease), border-color var(--vc-base) var(--vc-ease);
}
.teaser-card:hover { transform: translateY(-4px); border-color: rgba(233,180,76,0.2); }
.teaser-icon { font-size: 1.6rem; margin-bottom: 0.8rem; }
.teaser-card h3 { font-size: 1.2rem; margin-bottom: 0.4rem; }
.teaser-card p { color: var(--vc-muted); font-size: 0.9rem; line-height: 1.6; }

.code-input { font-family: var(--vc-font-mono); letter-spacing: 0.12em; text-transform: uppercase; }

@media (max-width: 1120px) {
  .lounge-grid { grid-template-columns: 1fr; }
  .lounge-side { position: static; grid-template-columns: 1fr 1fr; }
}
@media (max-width: 900px) {
  .hero { grid-template-columns: 1fr; gap: 1.25rem; }
  .hero-copy h1 { max-width: none; }
}
@media (max-width: 700px) {
  .lounge-side { grid-template-columns: 1fr; }
  .teaser-grid { grid-template-columns: 1fr; }
}
</style>

