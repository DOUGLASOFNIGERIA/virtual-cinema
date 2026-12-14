<script setup lang="ts">
/**
 * The screening screen.
 *
 * Plays HLS (adaptive bitrate, the right shape for a poor connection) through
 * hls.js, or a plain MP4 through the native element. Buffering is treated as a
 * first-class state: the player watches how far ahead it has buffered, shows
 * that to the room, retries fatal network errors with backoff while keeping the
 * last good position, and exposes a manual quality selector for slow lines.
 *
 * The host drives playback; everyone else follows the shared position.
 */
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import Hls from "hls.js";

const props = defineProps<{
  src: string;
  host?: boolean;
  playing?: boolean;
  position?: number;
}>();

const emit = defineEmits<{
  control: [payload: { positionSeconds: number; playing: boolean }];
  progress: [payload: { positionSeconds: number; duration: number; bufferedAhead: number }];
  buffering: [value: boolean];
}>();

const video = ref<HTMLVideoElement | null>(null);
const hls = shallowRef<Hls | null>(null);

const duration = ref(0);
const bufferAhead = ref(0);
const waiting = ref(true);
const loadError = ref<string | null>(null);
const retryAttempt = ref(0);
const muted = ref(false);
const levels = ref<Array<{ index: number; label: string }>>([]);
const selectedLevel = ref(-1);

let retryTimer: number | null = null;
let lastGoodPosition = 0;
let lastProgressEmit = 0;
let attachedSrc = "";

const isHls = computed(() => /\.m3u8($|\?)/i.test(props.src));
const hasLevels = computed(() => levels.value.length > 1);
const bufferTone = computed(() => (bufferAhead.value >= 12 ? "good" : bufferAhead.value >= 4 ? "warn" : "bad"));

// --- helpers ---------------------------------------------------------------

function levelLabel(height: number, bitrate: number): string {
  if (height) return `${height}p`;
  if (bitrate) return `${Math.round(bitrate / 1000)} kbps`;
  return "level";
}

function readBuffer(): void {
  const element = video.value;
  if (!element) return;
  const current = element.currentTime;
  const ranges = element.buffered;
  let ahead = 0;
  for (let index = 0; index < ranges.length; index += 1) {
    if (ranges.start(index) <= current + 0.5 && ranges.end(index) > current) {
      ahead = Math.max(ahead, ranges.end(index) - current);
    }
  }
  bufferAhead.value = ahead;
}

function emitProgress(force = false): void {
  const element = video.value;
  if (!element) return;
  const now = Date.now();
  if (!force && now - lastProgressEmit < 900) return;
  lastProgressEmit = now;
  if (Number.isFinite(element.currentTime) && element.currentTime > 0) lastGoodPosition = element.currentTime;
  emit("progress", {
    positionSeconds: Math.floor(element.currentTime || 0),
    duration: Number.isFinite(element.duration) ? element.duration : 0,
    bufferedAhead: Math.round(bufferAhead.value),
  });
}

function emitControl(): void {
  if (!props.host) return;
  const element = video.value;
  if (!element) return;
  emit("control", { positionSeconds: Math.floor(element.currentTime || 0), playing: !element.paused });
}

function scheduleRetry(): void {
  if (retryTimer) return;
  retryAttempt.value += 1;
  const delay = Math.min(15_000, 800 * 2 ** (retryAttempt.value - 1));
  retryTimer = window.setTimeout(() => {
    retryTimer = null;
    loadError.value = null;
    attach(attachedSrc, true);
  }, delay);
}

function resumeAt(element: HTMLVideoElement): void {
  if (lastGoodPosition > 1 && Math.abs(element.currentTime - lastGoodPosition) > 1) {
    element.currentTime = lastGoodPosition;
  }
}

// --- source ----------------------------------------------------------------

function destroyHls(): void {
  if (hls.value) {
    hls.value.destroy();
    hls.value = null;
  }
}

function attach(src: string, keepPosition = false): void {
  const element = video.value;
  if (!element || !src) return;
  if (!keepPosition) lastGoodPosition = 0;
  attachedSrc = src;
  destroyHls();
  levels.value = [];
  selectedLevel.value = -1;
  waiting.value = true;
  loadError.value = null;

  if (isHls.value && Hls.isSupported()) {
    const instance = new Hls({
      // Adaptive bitrate tuned for slow lines: start conservatively, keep a
      // generous forward buffer, and retry segments patiently.
      abrEwmaDefaultEstimate: 500_000,
      startLevel: -1,
      capLevelToPlayerSize: true,
      maxBufferLength: 30,
      maxMaxBufferLength: 120,
      backBufferLength: 30,
      manifestLoadingMaxRetry: 6,
      levelLoadingMaxRetry: 6,
      fragLoadingMaxRetry: 8,
    });
    hls.value = instance;
    instance.loadSource(src);
    instance.attachMedia(element);
    instance.on(Hls.Events.MANIFEST_PARSED, () => {
      levels.value = instance.levels.map((level, index) => ({
        index,
        label: levelLabel(level.height, level.bitrate),
      }));
      resumeAt(element);
      if (props.playing) void playVideo();
    });
    instance.on(Hls.Events.LEVEL_SWITCHED, () => {
      selectedLevel.value = instance.autoLevelEnabled ? -1 : instance.currentLevel;
    });
    instance.on(Hls.Events.ERROR, (_event, data) => {
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        loadError.value = "network";
        instance.startLoad();
        scheduleRetry();
      } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        instance.recoverMediaError();
        scheduleRetry();
      } else {
        loadError.value = "fatal";
        scheduleRetry();
      }
    });
  } else {
    element.src = src;
    element.load();
    if (keepPosition) resumeAt(element);
  }
}

// --- element events --------------------------------------------------------

function onLoadedMetadata(): void {
  duration.value = Number.isFinite(video.value?.duration) ? (video.value?.duration ?? 0) : 0;
  if (props.position) {
    const element = video.value;
    if (element && Math.abs(element.currentTime - props.position) > 2.5) element.currentTime = props.position;
  }
  if (props.playing) void playVideo();
}

function onTimeUpdate(): void {
  readBuffer();
  emitProgress();
}

function onProgress(): void {
  readBuffer();
}

function onWaiting(): void {
  waiting.value = true;
  emit("buffering", true);
}

function onPlaying(): void {
  waiting.value = false;
  retryAttempt.value = 0;
  emit("buffering", false);
  emitControl();
}

function onPause(): void {
  if (!(video.value?.ended)) emitControl();
}

function onSeeked(): void {
  readBuffer();
  emitProgress(true);
  emitControl();
}

function onPlayEvent(): void {
  emitControl();
}

function onVideoError(): void {
  if (isHls.value && hls.value) return; // hls.js reports through its own events
  loadError.value = "media";
  scheduleRetry();
}

async function playVideo(): Promise<void> {
  const element = video.value;
  if (!element) return;
  try {
    await element.play();
  } catch {
    // Browsers block audible autoplay until a gesture: start muted instead.
    element.muted = true;
    muted.value = true;
    try {
      await element.play();
    } catch {
      waiting.value = false;
    }
  }
}

function pauseVideo(): void {
  video.value?.pause();
}

// --- host controls ---------------------------------------------------------

function onVideoClick(): void {
  if (!props.host) return;
  const element = video.value;
  if (!element) return;
  if (element.paused) void playVideo();
  else element.pause();
}

function topUpBuffer(): void {
  // Nudge the loader when the room sits at the edge of the buffer.
  if (hls.value) hls.value.startLoad(-1);
}

function onLevelChange(): void {
  if (!hls.value) return;
  hls.value.currentLevel = selectedLevel.value;
}

function unmute(): void {
  const element = video.value;
  if (!element) return;
  element.muted = false;
  muted.value = false;
  void playVideo();
}

// --- follow the shared state -----------------------------------------------

watch(
  () => props.src,
  (src) => attach(src),
);

watch(
  () => props.playing,
  (playing) => {
    const element = video.value;
    if (!element) return;
    if (playing && element.paused) void playVideo();
    if (!playing && !element.paused) pauseVideo();
  },
);

watch(
  () => props.position,
  (position) => {
    const element = video.value;
    if (!element || typeof position !== "number" || !Number.isFinite(position)) return;
    // A guest drifting more than a couple of seconds is pulled back to the room.
    if (Math.abs(element.currentTime - position) > 3) {
      element.currentTime = position;
    }
  },
);

onMounted(() => {
  attach(props.src);
});

onBeforeUnmount(() => {
  if (retryTimer) window.clearTimeout(retryTimer);
  destroyHls();
});
</script>

<template>
  <div class="video-stage">
    <video
      ref="video"
      class="video-el"
      playsinline
      preload="auto"
      @click="onVideoClick"
      @loadedmetadata="onLoadedMetadata"
      @timeupdate="onTimeUpdate"
      @progress="onProgress"
      @waiting="onWaiting"
      @playing="onPlaying"
      @pause="onPause"
      @play="onPlayEvent"
      @seeked="onSeeked"
      @error="onVideoError"
    ></video>

    <Transition name="buffer">
      <div v-if="waiting || loadError" class="buffer-overlay" aria-live="polite">
        <div class="buffer-ring" aria-hidden="true"><i></i><i></i><i></i></div>
        <p class="buffer-title">{{ loadError ? "Reconnecting…" : "Buffering…" }}</p>
        <p class="buffer-sub">
          {{ loadError ? `Poor connection - retrying automatically (attempt ${retryAttempt}).` : "Smoothing the film for a slow line." }}
        </p>
      </div>
    </Transition>

    <div class="video-hud">
      <span class="hud-chip" :class="bufferTone" :title="'How much video is buffered ahead'">
        <span class="hud-dot" aria-hidden="true"></span>
        buffer {{ Math.round(bufferAhead) }}s
      </span>

      <select
        v-if="hasLevels"
        class="hud-select"
        aria-label="Video quality"
        v-model.number="selectedLevel"
        @change="onLevelChange"
      >
        <option :value="-1">Auto</option>
        <option v-for="level in levels" :key="level.index" :value="level.index">{{ level.label }}</option>
      </select>

      <button v-if="muted" type="button" class="hud-chip action" @click="unmute">Unmute</button>
      <button
        v-if="bufferAhead < 3"
        type="button"
        class="hud-chip action"
        title="Ask the player to load more of the film"
        @click="topUpBuffer"
      >
        Load more
      </button>
    </div>
  </div>
</template>

<style scoped>
.video-stage {
  position: absolute;
  inset: 0;
  background: #050408;
  overflow: hidden;
}

.video-el {
  width: 100%;
  height: 100%;
  object-fit: contain;
  background: #050408;
  cursor: pointer;
}

.buffer-overlay {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 0.6rem;
  text-align: center;
  background: radial-gradient(55% 60% at 50% 45%, rgba(8, 7, 12, 0.5), rgba(5, 4, 8, 0.86));
  backdrop-filter: blur(2px);
  padding: 1rem;
}

.buffer-ring {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  height: 22px;
}

.buffer-ring i {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--vc-gold);
  opacity: 0.35;
  animation: buffer-bounce 1.1s ease-in-out infinite;
}

.buffer-ring i:nth-child(2) { animation-delay: 140ms; }
.buffer-ring i:nth-child(3) { animation-delay: 280ms; }

@keyframes buffer-bounce {
  0%, 100% { transform: translateY(0); opacity: 0.35; }
  45% { transform: translateY(-7px); opacity: 1; }
}

.buffer-title {
  font-family: var(--vc-font-display);
  font-size: 1.35rem;
  margin: 0;
  color: var(--vc-cream);
}

.buffer-sub {
  margin: 0;
  color: var(--vc-muted);
  font-size: 0.82rem;
  max-width: 36ch;
}

.buffer-enter-active, .buffer-leave-active { transition: opacity 220ms ease; }
.buffer-enter-from, .buffer-leave-to { opacity: 0; }

.video-hud {
  position: absolute;
  left: 0.9rem;
  right: 0.9rem;
  bottom: 0.8rem;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  pointer-events: none;
}

.video-hud > * { pointer-events: auto; }

.hud-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.35rem;
  font-size: 0.68rem;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--vc-cream-dim);
  background: rgba(8, 7, 12, 0.72);
  border: 1px solid var(--vc-line);
  border-radius: 999px;
  padding: 0.28rem 0.6rem;
  backdrop-filter: blur(6px);
}

.hud-chip.good { color: #7fdcb2; border-color: rgba(127, 220, 178, 0.35); }
.hud-chip.warn { color: var(--vc-gold); border-color: rgba(233, 180, 76, 0.35); }
.hud-chip.bad { color: #ff9a9a; border-color: rgba(255, 154, 154, 0.35); }

.hud-chip.action { cursor: pointer; }
.hud-chip.action:hover { border-color: var(--vc-gold); color: var(--vc-gold); }

.hud-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}

.hud-select {
  font-size: 0.68rem;
  color: var(--vc-cream-dim);
  background: rgba(8, 7, 12, 0.72);
  border: 1px solid var(--vc-line);
  border-radius: 999px;
  padding: 0.28rem 0.5rem;
  backdrop-filter: blur(6px);
}

@media (prefers-reduced-motion: reduce) {
  .buffer-ring i { animation: none; opacity: 0.8; }
}
</style>
