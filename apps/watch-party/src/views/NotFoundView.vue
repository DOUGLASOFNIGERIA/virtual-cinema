<script setup lang="ts">
import { RouterLink } from "vue-router";
</script>

<template>
  <main class="page-wrap not-found">
    <div class="nf-card vc-card">
      <p class="vc-eyebrow">Lost in the dark</p>
      <h1>404</h1>
      <p class="vc-lede">That room doesn’t exist — or the reel never made it here.</p>
      <div class="nf-actions">
        <RouterLink class="vc-btn vc-btn--gold" :to="{ name: 'lounge' }">Back to the lounge</RouterLink>
      </div>
    </div>
  </main>
</template>

<style scoped>
.not-found { min-height: calc(100vh - 120px); display: grid; place-items: center; }
.nf-card { max-width: 640px; padding: 3rem 2rem; text-align: center; margin: 2rem auto; }
.nf-card h1 { font-size: clamp(4rem, 10vw, 7rem); color: var(--vc-gold); line-height: 0.9; margin: 0.5rem 0 1rem; }
.nf-card .vc-lede { margin-inline: auto; }
.nf-actions { margin-top: 1.5rem; }
</style>
