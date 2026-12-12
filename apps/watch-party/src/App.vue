<script setup lang="ts">
import { computed, ref } from "vue";
import { RouterLink, RouterView, useRoute, useRouter } from "vue-router";
import { api, currentUser, displayNameFor, initials, isSignedIn } from "./api";

const route = useRoute();
const router = useRouter();
const signingOut = ref(false);

const user = computed(() => currentUser());
const signedIn = computed(() => isSignedIn());
const inRoom = computed(() => route.name === "party");

async function signOut() {
  if (signingOut.value) return;
  signingOut.value = true;
  try {
    await api.auth.logout();
  } finally {
    signingOut.value = false;
    if (route.name !== "lounge") router.push({ name: "lounge" });
  }
}
</script>

<template>
  <div class="app-frame">
    <header class="topbar" v-if="!inRoom">
      <div class="topbar-inner">
        <RouterLink class="brand" :to="{ name: 'lounge' }" aria-label="Virtual Cinema home">
          <span class="brand-mark" aria-hidden="true">✦</span>
          <span>
            Virtual Cinema
            <small>The Watch Party Room</small>
          </span>
        </RouterLink>

        <nav class="topbar-nav" aria-label="Primary">
          <RouterLink class="nav-link" :to="{ name: 'lounge' }">Lounge</RouterLink>
          <a class="nav-link" :href="'http://localhost:5173'" target="_blank" rel="noreferrer" title="Open the lobby (web app)">Lobby ↗</a>
          <a class="nav-link" :href="'http://localhost:5175'" target="_blank" rel="noreferrer" title="Open box office">Box office ↗</a>

          <div v-if="signedIn" class="user-pill" :title="user?.email">
            <span class="avatar" aria-hidden="true">{{ initials(displayNameFor(user)) }}</span>
            <span class="user-name">{{ displayNameFor(user) }}</span>
            <button class="vc-link-btn" style="margin-left:0.35rem; font-size:0.76rem;" @click="signOut" :disabled="signingOut">
              {{ signingOut ? "…" : "Sign out" }}
            </button>
          </div>
          <RouterLink v-else class="vc-btn vc-btn--gold vc-btn--sm" :to="{ name: 'lounge' }">
            Sign in
          </RouterLink>
        </nav>
      </div>
    </header>

    <RouterView v-slot="{ Component, route: r }">
      <Transition name="page" mode="out-in">
        <component :is="Component" :key="r.fullPath" />
      </Transition>
    </RouterView>
  </div>
</template>

<style scoped>
.user-name {
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.page-enter-active,
.page-leave-active {
  transition: opacity 260ms cubic-bezier(0.22, 1, 0.36, 1), transform 260ms cubic-bezier(0.22, 1, 0.36, 1);
}
.page-enter-from { opacity: 0; transform: translateY(10px); }
.page-leave-to { opacity: 0; transform: translateY(-6px); }
@media (prefers-reduced-motion: reduce) {
  .page-enter-active, .page-leave-active { transition-duration: 1ms; }
  .page-enter-from, .page-leave-to { transform: none; }
}
</style>
