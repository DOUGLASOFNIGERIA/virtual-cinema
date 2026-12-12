<script setup lang="ts">
import { computed, onMounted, reactive, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import type { InvitePreview } from "@contracts";
import { api, currentUser, displayNameFor, formatApiError, isSignedIn } from "../api";

const route = useRoute();
const router = useRouter();
const token = computed(() => String(route.params.token || ""));

const loading = ref(true);
const preview = ref<InvitePreview | null>(null);
const error = ref<string | null>(null);

const signedIn = computed(() => isSignedIn());
const user = computed(() => currentUser());

const auth = reactive({ email: "mira@virtualcinema.example", password: "Cinema!2345" });
const authBusy = ref(false);
const authError = ref<string | null>(null);
const acceptBusy = ref(false);
const acceptError = ref<string | null>(null);

async function loadPreview() {
  loading.value = true;
  error.value = null;
  try {
    preview.value = await api.invites.preview(token.value);
  } catch (err) {
    error.value = formatApiError(err);
  } finally {
    loading.value = false;
  }
}

onMounted(() => { void loadPreview(); });

async function signIn() {
  authError.value = null;
  authBusy.value = true;
  try {
    await api.auth.login({ email: auth.email.trim(), password: auth.password });
    auth.password = "";
  } catch (err) {
    authError.value = formatApiError(err);
  } finally {
    authBusy.value = false;
  }
}

function fillDemo(handle: string) {
  auth.email = `${handle}@virtualcinema.example`;
  auth.password = "Cinema!2345";
  authError.value = null;
}

async function acceptInvite() {
  acceptError.value = null;
  acceptBusy.value = true;
  try {
    const party = await api.invites.accept(token.value);
    await router.replace({ name: "party", params: { id: party.id } });
  } catch (err) {
    acceptError.value = formatApiError(err);
  } finally {
    acceptBusy.value = false;
  }
}

const statusLabel = computed(() => {
  const s = preview.value?.status;
  if (s === "live") return "Live now";
  if (s === "scheduled") return "Scheduled";
  if (s === "ended") return "Ended";
  return s || "";
});
</script>

<template>
  <main class="page-wrap join-page">
    <div class="join-shell">
      <div class="invite-card vc-card vc-card--glow film-strip">
        <div class="invite-glow" aria-hidden="true"></div>
        <p class="vc-eyebrow">Personal invitation</p>
        <h1 class="invite-title">You’re on the list.</h1>

        <div v-if="loading" class="invite-loading" aria-live="polite">
          <div class="skel" style="height:16px; width:40%; margin: 1.25rem 0 0.75rem;"></div>
          <div class="skel" style="height:42px; width:80%; margin-bottom:0.75rem;"></div>
          <div class="skel" style="height:14px; width:55%;"></div>
        </div>

        <div v-else-if="error" class="invite-error">
          <p class="form-error" role="alert">{{ error }}</p>
          <button class="vc-btn vc-btn--ghost vc-btn--sm" style="margin-top:1rem;" @click="loadPreview">Try again</button>
        </div>

        <div v-else-if="preview" class="invite-body">
          <div class="invite-ticket">
            <div class="ticket-top">
              <span class="status-badge" :class="preview.status">
                <span class="dot" aria-hidden="true"></span>{{ statusLabel }}
              </span>
              <span class="ticket-stub" aria-hidden="true">ADMIT ONE</span>
            </div>
            <p class="ticket-host">Hosted by <strong>{{ preview.hostName }}</strong></p>
            <h2 class="ticket-title">{{ preview.title }}</h2>
            <div class="ticket-movie" v-if="preview.movie">
              <span class="movie-swatch" :style="{ background: preview.movie.accentHex || '#e9b44c' }" aria-hidden="true"></span>
              <span class="movie-name">{{ preview.movie.title }}</span>
              <span class="movie-year" v-if="preview.movie.runtimeMinutes">{{ preview.movie.runtimeMinutes }} min</span>
            </div>
            <div class="ticket-movie muted" v-else>
              <span class="movie-swatch" style="background:#6a625a" aria-hidden="true"></span>
              <span class="movie-name">Film to be revealed in the room</span>
            </div>
            <div class="ticket-foot">
              <span class="ticket-note">
                <span aria-hidden="true">⏳</span>
                {{ preview.valid ? "Invite is valid" : "This invite can no longer be used" }}
              </span>
              <span class="ticket-note" v-if="preview.expiresAt">
                Expires {{ new Date(preview.expiresAt).toLocaleString() }}
              </span>
            </div>
          </div>

          <div class="invite-action">
            <p v-if="acceptError" class="form-error" role="alert" style="margin-bottom:0.9rem;">{{ acceptError }}</p>

            <div v-if="signedIn" class="accept-block">
              <p class="signed-as">Signed in as <strong>{{ displayNameFor(user) }}</strong></p>
              <button class="vc-btn vc-btn--gold vc-btn--block" :disabled="acceptBusy || !preview.valid" @click="acceptInvite">
                <span v-if="acceptBusy" class="vc-spinner" aria-hidden="true"></span>
                {{ acceptBusy ? "Taking your seat…" : (preview.valid ? "Accept & enter the room" : "Invite unavailable") }}
              </button>
              <p class="vc-hint" style="margin-top:0.75rem;">You’ll be dropped right into the screening room.</p>
            </div>

            <div v-else class="signin-block">
              <div class="signin-head">
                <h3>Sign in to accept</h3>
                <p class="vc-hint">Use a demo account for a quick look.</p>
              </div>
              <p v-if="authError" class="form-error" role="alert">{{ authError }}</p>
              <form class="form-stack" @submit.prevent="signIn" style="margin-top:0.75rem;">
                <label class="vc-field">
                  <span>Email</span>
                  <input class="vc-input" v-model="auth.email" type="email" autocomplete="email" required />
                </label>
                <label class="vc-field">
                  <span>Password</span>
                  <input class="vc-input" v-model="auth.password" type="password" autocomplete="current-password" required />
                </label>
                <button class="vc-btn vc-btn--gold vc-btn--block" type="submit" :disabled="authBusy">
                  {{ authBusy ? "Signing in…" : "Sign in" }}
                </button>
              </form>
              <div class="demo-row">
                <span class="demo-label">Demo:</span>
                <button v-for="h in ['ada','mira','tobi']" :key="h" type="button" class="vc-chip" @click="fillDemo(h)">{{ '@' + h }}</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <p class="join-footnote">
        <RouterLink class="vc-link-btn" :to="{ name: 'lounge' }">← Back to the lounge</RouterLink>
      </p>
    </div>
  </main>
</template>

<style scoped>
.join-page { min-height: calc(100vh - 120px); display: grid; place-items: center; padding-top: 2rem; }
.join-shell { width: min(860px, 100%); }
.invite-card { padding: 2.2rem 2rem; position: relative; overflow: hidden; }
.invite-glow { position: absolute; width: 420px; height: 420px; right: -120px; top: -120px; background: radial-gradient(circle, rgba(233,180,76,0.2), transparent 70%); pointer-events: none; }
.invite-title { margin: 0.35rem 0 1.25rem; font-size: clamp(2rem, 5vw, 3.4rem); }
.invite-body { display: grid; grid-template-columns: minmax(0, 1.1fr) minmax(0, 0.9fr); gap: 2rem; align-items: start; margin-top: 0.5rem; }

.invite-ticket {
  padding: 1.25rem 1.25rem 1rem;
  border: 1px solid rgba(233,180,76,0.28);
  border-radius: 16px;
  background: linear-gradient(180deg, rgba(233,180,76,0.06), rgba(255,255,255,0.015));
  position: relative;
}
.ticket-top { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; flex-wrap: wrap; }
.ticket-stub { font-size: 0.62rem; font-weight: 700; letter-spacing: 0.24em; color: var(--vc-gold); border: 1px solid rgba(233,180,76,0.35); padding: 0.3rem 0.6rem; border-radius: 4px; }
.ticket-host { color: var(--vc-muted); font-size: 0.86rem; margin-bottom: 0.25rem; }
.ticket-host strong { color: var(--vc-cream-dim); }
.ticket-title { font-size: clamp(1.6rem, 3vw, 2.4rem); line-height: 1.1; margin: 0.2rem 0 1rem; }
.ticket-movie { display: flex; align-items: center; gap: 0.7rem; padding: 0.9rem 0; border-top: 1px dashed rgba(246,239,228,0.16); border-bottom: 1px dashed rgba(246,239,228,0.16); }
.ticket-movie.muted { color: var(--vc-muted); }
.movie-swatch { width: 10px; height: 10px; border-radius: 3px; flex-shrink: 0; }
.movie-name { font-weight: 500; color: var(--vc-cream); }
.ticket-movie.muted .movie-name { color: var(--vc-muted); font-weight: 400; }
.movie-year { margin-left: auto; color: var(--vc-muted); font-size: 0.8rem; }
.ticket-foot { display: flex; justify-content: space-between; gap: 1rem; flex-wrap: wrap; margin-top: 0.9rem; }
.ticket-note { font-size: 0.74rem; color: var(--vc-muted); display: inline-flex; align-items: center; gap: 0.4rem; }

.invite-action { padding: 0.25rem 0; }
.signed-as { color: var(--vc-cream-dim); margin-bottom: 0.9rem; font-size: 0.92rem; }
.signin-head h3 { font-size: 1.3rem; margin-bottom: 0.2rem; }
.demo-row { display: flex; align-items: center; gap: 0.5rem; flex-wrap: wrap; margin-top: 1rem; padding-top: 1rem; border-top: 1px solid var(--vc-line); }
.demo-label { font-size: 0.72rem; color: var(--vc-muted); text-transform: uppercase; letter-spacing: 0.1em; font-weight: 600; }
.join-footnote { margin-top: 1.25rem; text-align: center; }

@media (max-width: 860px) {
  .invite-body { grid-template-columns: 1fr; gap: 1.25rem; }
  .invite-card { padding: 1.5rem 1.1rem; }
}
</style>

