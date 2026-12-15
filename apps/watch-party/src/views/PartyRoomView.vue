<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import type {
  ChatMessage,
  ClientFrame,
  Party,
  PresenceMember,
  ServerFrame,
  ShopCard,
} from "@contracts";
import VideoStage from "../components/VideoStage.vue";
import {
  api,
  config,
  currentUser,
  displayNameFor,
  formatApiError,
  formatClock,
  initials,
  partyShareLink,
} from "../api";

const route = useRoute();
const router = useRouter();
const partyId = computed(() => String(route.params.id || ""));
const me = computed(() => currentUser());

/* ---------- state ---------- */
const loading = ref(true);
const loadError = ref<string | null>(null);
const party = ref<Party | null>(null);
const members = ref<PresenceMember[]>([]);
const messages = ref<ChatMessage[]>([]);
const nextBefore = ref<number>(0);
const loadingEarlier = ref(false);

const conn = ref<"connecting" | "open" | "closed" | "reconnecting">("connecting");
const connNote = ref<string | null>(null);

const isHost = computed(() => party.value?.role === "host" || party.value?.hostId === me.value?.id);
const isEnded = computed(() => party.value?.status === "ended" || party.value?.status === "cancelled");

/* ---------- curtains (intro) ---------- */
const showCurtains = ref(true);
onMounted(() => {
  window.setTimeout(() => { showCurtains.value = false; }, 1700);
});

/* ---------- load ---------- */
function normalizeMessages(list: ChatMessage[]): ChatMessage[] {
  return [...list].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0) || a.createdAt.localeCompare(b.createdAt));
}

async function loadAll() {
  loading.value = true;
  loadError.value = null;
  try {
    const [p, pres, page] = await Promise.all([
      api.parties.get(partyId.value),
      api.parties.presence(partyId.value).catch(() => ({ members: [] as PresenceMember[] })),
      api.parties.messages(partyId.value, 0, 50).catch(() => ({ messages: [] as ChatMessage[], nextBefore: 0 })),
    ]);
    party.value = p;
    members.value = pres.members || [];
    // messages come newest-first page; render ascending
    messages.value = normalizeMessages(page.messages || []);
    nextBefore.value = page.nextBefore || 0;
  } catch (err) {
    loadError.value = formatApiError(err);
  } finally {
    loading.value = false;
    await nextTick();
    scrollToBottom(true);
  }
}

async function loadEarlier() {
  if (loadingEarlier.value || !nextBefore.value) return;
  loadingEarlier.value = true;
  try {
    const page = await api.parties.messages(partyId.value, nextBefore.value, 50);
    const older = normalizeMessages(page.messages || []);
    // prepend, dedupe by id
    const seen = new Set(messages.value.map(m => m.id));
    const merged = [...older.filter(m => !seen.has(m.id)), ...messages.value];
    messages.value = merged;
    nextBefore.value = page.nextBefore || 0;
  } catch (err) {
    pushSystem(`Could not load earlier messages: ${formatApiError(err)}`);
  } finally {
    loadingEarlier.value = false;
  }
}

/* ---------- websocket ---------- */
let socket: WebSocket | null = null;
let reconnectTimer: number | null = null;
let reconnectAttempts = 0;
let manualClose = false;
let heartbeatTimer: number | null = null;

function wsStatusLabel(s: typeof conn.value): string {
  const map: Record<string, string> = { connecting: "Connecting", open: "Live", closed: "Offline", reconnecting: "Reconnecting" };
  return map[s] || s;
}

function clearTimers() {
  if (reconnectTimer) { window.clearTimeout(reconnectTimer); reconnectTimer = null; }
  if (heartbeatTimer) { window.clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

function scheduleReconnect() {
  if (manualClose || isEnded.value) return;
  clearTimers();
  conn.value = "reconnecting";
  const delay = Math.min(1000 * Math.pow(2, reconnectAttempts), 10000);
  reconnectAttempts += 1;
  connNote.value = `Reconnecting in ${Math.round(delay / 1000)}s…`;
  reconnectTimer = window.setTimeout(() => {
    connectSocket();
  }, delay);
}

function connectSocket() {
  if (manualClose) return;
  clearTimers();
  try {
    socket = api.openPartySocket(partyId.value);
  } catch (err) {
    conn.value = "closed";
    connNote.value = formatApiError(err);
    return;
  }
  conn.value = reconnectAttempts > 0 ? "reconnecting" : "connecting";
  connNote.value = null;

  socket.addEventListener("open", () => {
    conn.value = "open";
    connNote.value = null;
    reconnectAttempts = 0;
    // client-side keepalive ping (server also pings; this keeps NATs happy)
    heartbeatTimer = window.setInterval(() => {
      sendFrame({ type: "ping" });
    }, 25000);
  });

  socket.addEventListener("message", (ev) => {
    handleSocketMessage(ev.data);
  });

  socket.addEventListener("close", () => {
    socket = null;
    clearTimers();
    if (manualClose || isEnded.value) {
      conn.value = "closed";
      return;
    }
    conn.value = "closed";
    scheduleReconnect();
  });

  socket.addEventListener("error", () => {
    // close handler will handle reconnect
  });
}

function closeSocket() {
  manualClose = true;
  clearTimers();
  if (socket) {
    try { socket.close(); } catch { /* ignore */ }
    socket = null;
  }
  conn.value = "closed";
}

function sendFrame(frame: ClientFrame) {
  if (!socket || socket.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(frame));
  return true;
}

function handleSocketMessage(raw: unknown) {
  if (typeof raw !== "string") return;
  let frame: ServerFrame;
  try {
    frame = JSON.parse(raw) as ServerFrame;
  } catch {
    return;
  }
  switch (frame.type) {
    case "ready":
      // server may send a fresher party snapshot
      if (frame.party) {
        party.value = { ...(party.value || {} as Party), ...frame.party };
        if (frame.party.members) members.value = toPresence(frame.party.members);
      }
      break;
    case "presence":
      handlePresence(frame);
      break;
    case "chat":
      if (frame.message) {
        upsertMessage(frame.message);
        if (frame.message.kind === "gift") {
          burstGift(frame.message.gift?.glyph || "🎁");
        }
      }
      break;
    case "reaction":
      spawnReaction(frame.emoji, frame.handle || "Someone");
      break;
    case "playback":
      applyPlayback(frame.positionSeconds, frame.playing, frame.userId);
      break;
    case "cursor":
      // transcript cursor ack; no-op for UI
      break;
    case "pong":
      break;
    case "error":
      // show non-fatal socket errors
      if (frame.code !== "empty_message") {
        connNote.value = frame.error || frame.code;
      }
      break;
    default:
      // ignore unknown
      break;
  }
}

function toPresence(list: Party["members"]): PresenceMember[] {
  if (!list) return [];
  return list.map(m => ({
    userId: m.userId,
    handle: m.handle,
    displayName: m.displayName,
    state: "here" as const,
    lastSeenAt: m.lastSeenAt,
  }));
}

function handlePresence(frame: Extract<ServerFrame, { type: "presence" }>) {
  if (frame.event === "snapshot" && frame.members) {
    members.value = frame.members;
    return;
  }
  if (frame.event === "join" && frame.member) {
    upsertMember(frame.member);
    pulseMember(frame.member.userId);
    // also reflect count
    if (party.value) {
      const known = members.value.length;
      party.value = { ...party.value, memberCount: Math.max(party.value.memberCount, known) };
    }
    return;
  }
  if (frame.event === "leave" && frame.member) {
    members.value = members.value.filter(m => m.userId !== frame.member!.userId);
    if (party.value) party.value = { ...party.value, memberCount: Math.max(1, party.value.memberCount - 1) };
    return;
  }
  if (frame.event === "update" && frame.member) {
    upsertMember(frame.member);
  }
}

function upsertMember(m: PresenceMember) {
  const idx = members.value.findIndex(x => x.userId === m.userId);
  if (idx >= 0) {
    const copy = [...members.value];
    copy[idx] = { ...copy[idx], ...m };
    members.value = copy;
  } else {
    members.value = [...members.value, m];
  }
}

const pulsingIds = ref<Set<string>>(new Set());
function pulseMember(userId: string) {
  pulsingIds.value = new Set([...pulsingIds.value, userId]);
  window.setTimeout(() => {
    const next = new Set(pulsingIds.value);
    next.delete(userId);
    pulsingIds.value = next;
  }, 1600);
}
/* ---------- messages / chat ---------- */
const chatListEl = ref<HTMLElement | null>(null);
const stickToBottom = ref(true);

function upsertMessage(m: ChatMessage) {
  const idx = messages.value.findIndex(x => x.id === m.id || (m.seq && x.seq === m.seq));
  if (idx >= 0) {
    const copy = [...messages.value];
    copy[idx] = m;
    messages.value = copy;
  } else {
    messages.value = [...messages.value, m].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  }
  if (stickToBottom.value) void nextTick(() => scrollToBottom());
}

function pushSystem(text: string) {
  const now = new Date().toISOString();
  const m: ChatMessage = {
    id: `sys-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    partyId: partyId.value,
    seq: (messages.value[messages.value.length - 1]?.seq || 0) + 0.001,
    author: { userId: "system", handle: "system", displayName: "Room" },
    kind: "system",
    body: text,
    createdAt: now,
  };
  messages.value = [...messages.value, m];
  void nextTick(() => scrollToBottom());
}

function scrollToBottom(force = false) {
  const el = chatListEl.value;
  if (!el) return;
  if (force || stickToBottom.value) {
    el.scrollTop = el.scrollHeight;
  }
}

function onChatScroll() {
  const el = chatListEl.value;
  if (!el) return;
  const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
  stickToBottom.value = distance < 80;
}

const draft = ref("");
const sending = ref(false);
const sendError = ref<string | null>(null);

async function sendChat() {
  const body = draft.value.trim();
  if (!body || sending.value) return;
  sendError.value = null;
  // prefer WS; it persists & broadcasts per smoke test
  if (socket && socket.readyState === WebSocket.OPEN) {
    const ok = sendFrame({ type: "chat", body });
    if (ok) {
      draft.value = "";
      sendTyping("here");
      return;
    }
  }
  // fallback: no REST send endpoint in contract; surface error
  sendError.value = "Not connected. Wait for the room to reconnect.";
}

function onDraftKeydown(e: KeyboardEvent) {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    void sendChat();
  }
}

/* ---------- typing ---------- */
const typingUsers = ref<Map<string, { handle: string; until: number }>>(new Map());
let typingTimer: number | null = null;
let lastTypingSent = 0;

function handleTypingFrame() { /* handled via presence/update state; also we support local indicator */ }

function sendTyping(state: "typing" | "here" | "away") {
  const now = Date.now();
  if (state === "typing" && now - lastTypingSent < 1500) return;
  lastTypingSent = now;
  sendFrame({ type: "typing", state });
}

function onDraftInput() {
  sendTyping("typing");
  if (typingTimer) window.clearTimeout(typingTimer);
  typingTimer = window.setTimeout(() => sendTyping("here"), 1800);
}

function noteTyping(handle: string, userId: string) {
  if (userId === me.value?.id) return;
  const next = new Map(typingUsers.value);
  next.set(userId, { handle, until: Date.now() + 2500 });
  typingUsers.value = next;
}

function pruneTyping() {
  const now = Date.now();
  let changed = false;
  const next = new Map(typingUsers.value);
  for (const [k, v] of next) { if (v.until <= now) { next.delete(k); changed = true; } }
  if (changed) typingUsers.value = next;
}
const typingPruneTimer = window.setInterval(pruneTyping, 800);

const typingLabel = computed(() => {
  const names = [...typingUsers.value.values()].map(v => v.handle);
  if (names.length === 0) return "";
  if (names.length === 1) return `${names[0]} is typing…`;
  return `${names.slice(0, 2).join(", ")} are typing…`;
});

/* ---------- reactions ---------- */
type FloatingReaction = { id: string; emoji: string; left: number; drift: number; duration: number; label: string };
const floatingReactions = ref<FloatingReaction[]>([]);
const REACTION_EMOJIS = ["🍿", "🔥", "😂", "😮", "❤️", "👏", "🌹", "💎"];

function spawnReaction(emoji: string, label: string) {
  const id = `r-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const item: FloatingReaction = {
    id,
    emoji,
    left: 15 + Math.random() * 70,
    drift: (Math.random() - 0.5) * 140,
    duration: 1800 + Math.random() * 1200,
    label,
  };
  floatingReactions.value = [...floatingReactions.value, item];
  window.setTimeout(() => {
    floatingReactions.value = floatingReactions.value.filter(r => r.id !== id);
  }, item.duration + 100);
  // also mark typing presence as active feedback
  noteTyping(label, "");
}

function sendReaction(emoji: string) {
  sendFrame({ type: "reaction", emoji });
  // optimistic local burst
  spawnReaction(emoji, "You");
}

/* ---------- gifts ---------- */
const giftCatalog = ref<ShopCard[]>([]);
const giftsLoading = ref(false);
const giftError = ref<string | null>(null);
const giftOpen = ref(false);
const giftBusySku = ref<string | null>(null);
const giftTarget = ref("");
const giftMessage = ref("");

async function loadGifts() {
  if (giftCatalog.value.length > 0 || giftsLoading.value) return;
  giftsLoading.value = true;
  try {
    const res = await api.shop.catalog();
    giftCatalog.value = (res.items || []).filter(g => g.isGiftable);
  } catch (err) {
    giftError.value = formatApiError(err);
  } finally {
    giftsLoading.value = false;
  }
}

function openGiftPanel() {
  giftOpen.value = !giftOpen.value;
  if (giftOpen.value) void loadGifts();
}

type ConfettiPiece = { id: string; left: number; delay: number; duration: number; glyph: string; size: number; rot: number };
const confetti = ref<ConfettiPiece[]>([]);

function burstGift(glyph: string) {
  const pieces: ConfettiPiece[] = [];
  const count = 14;
  for (let i = 0; i < count; i++) {
    pieces.push({
      id: `c-${Date.now()}-${i}-${Math.random().toString(36).slice(2,5)}`,
      left: 10 + Math.random() * 80,
      delay: Math.random() * 250,
      duration: 1400 + Math.random() * 1200,
      glyph: i % 3 === 0 ? glyph : (i % 3 === 1 ? "✦" : "·"),
      size: 14 + Math.random() * 22,
      rot: (Math.random() - 0.5) * 180,
    });
  }
  confetti.value = [...confetti.value, ...pieces];
  window.setTimeout(() => {
    const ids = new Set(pieces.map(p => p.id));
    confetti.value = confetti.value.filter(p => !ids.has(p.id));
  }, 2800);
}

async function sendGift(card: ShopCard) {
  giftError.value = null;
  const toHandle = giftTarget.value.trim().replace(/^@/, "");
  if (!toHandle) { giftError.value = "Pick someone to gift (enter their handle)."; return; }
  giftBusySku.value = card.sku;
  try {
    await api.gifts.send({
      toHandle,
      sku: card.sku,
      message: giftMessage.value.trim() || undefined,
      partyId: partyId.value,
    });
    // broadcast a gift frame for the room so others see it in real time
    sendFrame({
      type: "gift",
      gift: { sku: card.sku, name: card.name, glyph: card.glyph, rarity: card.rarity, priceCents: card.priceCents },
      body: giftMessage.value.trim() || undefined,
    });
    burstGift(card.glyph || "🎁");
    giftMessage.value = "";
    giftError.value = null;
  } catch (err) {
    giftError.value = formatApiError(err);
  } finally {
    giftBusySku.value = null;
  }
}
/* ---------- playback ---------- */
const playback = reactive({ positionSeconds: 0, playing: false, updatedAt: Date.now(), owner: "" });
const seekDraft = ref(0);
const seeking = ref(false);
const videoDuration = ref(0);
let playbackTicker: number | null = null;
let lastPlaybackBroadcast = 0;

// Every room has something to watch: the party film's stream when there is
// one, otherwise the house reel.
const DEFAULT_STREAM = "https://archive.org/download/his_girl_friday/his_girl_friday_512kb.mp4";
const streamSrc = computed(() => party.value?.movie?.streamUrl || DEFAULT_STREAM);
const hasStream = computed(() => Boolean(streamSrc.value));

function onVideoControl(payload: { positionSeconds: number; playing: boolean }) {
  if (!isHost.value) return;
  playback.positionSeconds = payload.positionSeconds;
  playback.playing = payload.playing;
  playback.updatedAt = Date.now();
  if (!seeking.value) seekDraft.value = payload.positionSeconds;
  broadcastPlayback();
}

function onVideoProgress(payload: { positionSeconds: number; duration: number }) {
  if (payload.duration > 0) videoDuration.value = payload.duration;
  playback.positionSeconds = payload.positionSeconds;
  if (!seeking.value) seekDraft.value = payload.positionSeconds;

  // The host is the clock: a heartbeat keeps late joiners and drifting guests
  // in sync even when nobody touches the controls.
  if (isHost.value && playback.playing && Date.now() - lastPlaybackBroadcast > 5000) {
    lastPlaybackBroadcast = Date.now();
    broadcastPlayback();
  }
}

function applyPlayback(positionSeconds: number, playing: boolean, userId: string) {
  playback.positionSeconds = Number(positionSeconds) || 0;
  playback.playing = Boolean(playing);
  playback.updatedAt = Date.now();
  playback.owner = userId;
  if (!seeking.value) seekDraft.value = playback.positionSeconds;
}

function startPlaybackTicker() {
  stopPlaybackTicker();
  playbackTicker = window.setInterval(() => {
    // With a real video element the media clock drives the position instead.
    if (hasStream.value) return;
    if (playback.playing && !seeking.value) {
      playback.positionSeconds += 1;
      seekDraft.value = playback.positionSeconds;
    }
  }, 1000);
}
function stopPlaybackTicker() { if (playbackTicker) { window.clearInterval(playbackTicker); playbackTicker = null; } }

function broadcastPlayback() {
  sendFrame({ type: "playback", positionSeconds: playback.positionSeconds, playing: playback.playing });
}

function togglePlay() {
  if (!isHost.value) return;
  playback.playing = !playback.playing;
  playback.updatedAt = Date.now();
  broadcastPlayback();
}

function onSeekStart() { seeking.value = true; }
function onSeekEnd() {
  seeking.value = false;
  if (!isHost.value) return;
  playback.positionSeconds = Number(seekDraft.value) || 0;
  playback.updatedAt = Date.now();
  broadcastPlayback();
}
function onSeekInput() {
  // live update local label while dragging
  playback.positionSeconds = Number(seekDraft.value) || 0;
}

const playbackLabel = computed(() => formatClock(playback.positionSeconds));

/* ---------- party expiry (24h, extendable by the host) ---------- */
const nowTick = ref(Date.now());
let expiryTicker: number | null = null;

const expiresAtMs = computed(() => {
  const raw = party.value?.expiresAt;
  if (!raw) return 0;
  const parsed = new Date(raw).getTime();
  return Number.isNaN(parsed) ? 0 : parsed;
});

const expiryLabel = computed(() => {
  const at = expiresAtMs.value;
  if (!at) return "";
  const diff = at - nowTick.value;
  if (diff <= 0) return "closing";
  const hours = Math.floor(diff / 3_600_000);
  const minutes = Math.floor((diff % 3_600_000) / 60_000);
  return hours >= 1 ? `${hours}h ${minutes}m left` : `${minutes}m left`;
});

const extending = ref(false);

async function extendParty(): Promise<void> {
  if (!isHost.value || extending.value) return;
  extending.value = true;
  try {
    party.value = await api.parties.extend(partyId.value, 24);
    pushSystem("The host extended this party by 24 hours.");
  } catch (err) {
    pushSystem(formatApiError(err));
  } finally {
    extending.value = false;
  }
}

/* ---------- invite modal ---------- */
const inviteOpen = ref(false);
const inviteBusy = ref(false);
const inviteError = ref<string | null>(null);
const createdInvite = ref<{ token: string; link: string; code: string } | null>(null);
const inviteLabel = ref("");
const copyNote = ref<string | null>(null);
let copyTimer: number | null = null;

async function createInvite() {
  inviteBusy.value = true;
  inviteError.value = null;
  try {
    const res = await api.parties.createInvite(partyId.value, { label: inviteLabel.value.trim() || undefined, ttlHours: 24 });
    const token = res.invite.token;
    const link = res.link || partyShareLink(token);
    createdInvite.value = { token, link, code: party.value?.inviteCode || "" };
  } catch (err) {
    inviteError.value = formatApiError(err);
  } finally {
    inviteBusy.value = false;
  }
}

async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    copyNote.value = `${label} copied`;
  } catch {
    // fallback
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    copyNote.value = `${label} copied`;
  }
  if (copyTimer) window.clearTimeout(copyTimer);
  copyTimer = window.setTimeout(() => { copyNote.value = null; }, 1800);
}

function openInvite() {
  inviteOpen.value = true;
  inviteError.value = null;
  copyNote.value = null;
}
function closeInvite() { inviteOpen.value = false; }

/* ---------- leave / end ---------- */
const actionBusy = ref(false);
const actionError = ref<string | null>(null);

async function leaveParty() {
  if (actionBusy.value) return;
  actionBusy.value = true;
  actionError.value = null;
  try {
    await api.parties.leave(partyId.value);
    closeSocket();
    await router.push({ name: "lounge" });
  } catch (err) {
    actionError.value = formatApiError(err);
  } finally {
    actionBusy.value = false;
  }
}

async function endParty() {
  if (actionBusy.value || !isHost.value) return;
  actionBusy.value = true;
  actionError.value = null;
  try {
    const updated = await api.parties.setStatus(partyId.value, "ended");
    party.value = updated;
    sendFrame({ type: "typing", state: "away" });
    closeSocket();
  } catch (err) {
    actionError.value = formatApiError(err);
  } finally {
    actionBusy.value = false;
  }
}

/* ---------- lifecycle ---------- */
onMounted(async () => {
  await loadAll();
  manualClose = false;
  if (!isEnded.value) connectSocket();
  startPlaybackTicker();
});

onMounted(() => {
  expiryTicker = window.setInterval(() => { nowTick.value = Date.now(); }, 30_000);
});

onBeforeUnmount(() => {
  manualClose = true;
  clearTimers();
  stopPlaybackTicker();
  if (expiryTicker) window.clearInterval(expiryTicker);
  window.clearInterval(typingPruneTimer);
  if (typingTimer) window.clearTimeout(typingTimer);
  if (copyTimer) window.clearTimeout(copyTimer);
  closeSocket();
});

watch(partyId, async () => {
  closeSocket();
  manualClose = false;
  reconnectAttempts = 0;
  await loadAll();
  if (!isEnded.value) connectSocket();
});

watch(isEnded, (ended) => {
  if (ended) { closeSocket(); connNote.value = "The screening has ended."; }
});

/* ---------- derived ---------- */
const memberCount = computed(() => party.value?.memberCount ?? members.value.length);
const sortedMembers = computed(() => {
  const list = [...members.value];
  return list.sort((a, b) => {
    if (a.userId === party.value?.hostId) return -1;
    if (b.userId === party.value?.hostId) return 1;
    if (a.state === b.state) return displayNameFor(a).localeCompare(displayNameFor(b));
    return a.state === "here" ? -1 : 1;
  });
});
const chatEmpty = computed(() => messages.value.length === 0);
const roomAccent = computed(() => party.value?.movie?.accentHex || "#e9b44c");

function isOwn(m: ChatMessage): boolean { return m.author?.userId === me.value?.id; }
function messageTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function memberRoleLabel(m: PresenceMember): string {
  if (party.value?.hostId && m.userId === party.value.hostId) return "Host";
  return m.state === "away" ? "Away" : "Here";
}
function memberIsHost(m: PresenceMember): boolean { return !!party.value?.hostId && m.userId === party.value.hostId; }

function backToLounge() { router.push({ name: "lounge" }); }
</script>

<template>
  <div class="room-page" :style="{ '--accent': roomAccent }">
    <!-- Curtain intro -->
    <div v-if="showCurtains" class="curtain-overlay" aria-hidden="true">
      <div class="curtain-valance"></div>
      <div class="curtain-panel left"></div>
      <div class="curtain-panel right"></div>
    </div>

    <!-- Confetti layer -->
    <div class="confetti-layer" aria-hidden="true">
      <span
        v-for="c in confetti"
        :key="c.id"
        class="confetti-piece"
        :style="{ left: c.left + '%', animationDelay: c.delay + 'ms', animationDuration: c.duration + 'ms', fontSize: c.size + 'px', '--rot': c.rot + 'deg' }"
      >{{ c.glyph }}</span>
    </div>

    <!-- Reaction layer -->
    <div class="reaction-layer" aria-hidden="true">
      <span
        v-for="r in floatingReactions"
        :key="r.id"
        class="floating-reaction"
        :style="{ left: r.left + '%', '--drift': r.drift + 'px', animationDuration: r.duration + 'ms' }"
      >{{ r.emoji }}</span>
    </div>

    <header class="room-topbar">
      <div class="room-topbar-inner">
        <button class="back-link" @click="backToLounge">
          <span aria-hidden="true">←</span> Lounge
        </button>

        <div class="room-title-block">
          <div class="room-title-row">
            <span class="status-badge" :class="party?.status || 'scheduled'">
              <span class="dot" aria-hidden="true"></span>
              {{ isEnded ? 'Ended' : (party?.status === 'live' ? 'Live' : 'Scheduled') }}
            </span>
            <h1 class="room-title">{{ party?.title || "Screening room" }}</h1>
          </div>
          <p class="room-sub">
            <span v-if="party?.movie" class="room-movie">
              <span class="movie-dot" aria-hidden="true"></span>{{ party.movie.title }}
            </span>
            <span v-else class="room-movie muted">No film selected</span>
            <span class="sep" aria-hidden="true">·</span>
            <span class="room-code">Code <strong>{{ party?.inviteCode || "—" }}</strong></span>
            <template v-if="expiryLabel">
              <span class="sep" aria-hidden="true">·</span>
              <span class="room-expiry" :title="'Rooms close automatically 24 hours after opening unless the host extends them'">
                ⏳ {{ expiryLabel }}
              </span>
            </template>
          </p>
        </div>

        <div class="room-actions">
          <div class="conn-pill" :class="conn" :title="connNote || wsStatusLabel(conn)">
            <span class="conn-dot" aria-hidden="true"></span>
            <span class="conn-label">{{ wsStatusLabel(conn) }}</span>
          </div>
          <button class="vc-btn vc-btn--ghost vc-btn--sm" @click="openInvite">
            <span aria-hidden="true">✉</span> Invite
          </button>
          <button v-if="isHost && !isEnded" class="vc-btn vc-btn--ghost vc-btn--sm" @click="extendParty" :disabled="extending">
            {{ extending ? "…" : "Extend 24h" }}
          </button>
          <button v-if="isHost && !isEnded" class="vc-btn vc-btn--ghost vc-btn--sm danger-ghost" @click="endParty" :disabled="actionBusy">
            {{ actionBusy ? "…" : "End party" }}
          </button>
          <button v-else-if="!isHost" class="vc-btn vc-btn--ghost vc-btn--sm" @click="leaveParty" :disabled="actionBusy">
            {{ actionBusy ? "…" : "Leave" }}
          </button>
        </div>
      </div>
    </header>

    <main class="room-main">
      <div v-if="loading" class="room-loading">
        <div class="room-stage-skel skel"></div>
        <div class="room-chat-skel skel"></div>
      </div>

      <div v-else-if="loadError" class="room-error vc-card">
        <p class="vc-eyebrow">Something went wrong</p>
        <h2>Couldn’t open this room</h2>
        <p class="form-error" role="alert" style="margin-top:1rem;">{{ loadError }}</p>
        <div style="display:flex; gap:0.75rem; margin-top:1.25rem; flex-wrap:wrap;">
          <button class="vc-btn vc-btn--gold vc-btn--sm" @click="loadAll">Try again</button>
          <button class="vc-btn vc-btn--ghost vc-btn--sm" @click="backToLounge">Back to lounge</button>
        </div>
      </div>

      <div v-else class="room-grid">
        <!-- STAGE / LEFT -->
        <section class="stage-col">
          <div class="stage-card vc-card vc-vignette">
            <div class="stage-screen" :class="{ ended: isEnded, 'has-video': hasStream && !isEnded }">
              <div v-if="!hasStream || isEnded" class="stage-backdrop" aria-hidden="true">
                <div class="stage-backdrop-glow"></div>
                <div class="stage-backdrop-grid"></div>
              </div>

              <VideoStage
                v-if="hasStream && !isEnded"
                :src="streamSrc"
                :host="isHost"
                :playing="playback.playing"
                :position="playback.positionSeconds"
                @control="onVideoControl"
                @progress="onVideoProgress"
              />

              <button
                v-if="hasStream && !isEnded && !playback.playing"
                class="stage-big-play"
                type="button"
                :disabled="!isHost"
                :aria-label="isHost ? 'Play for everyone' : 'Waiting for the host to start'"
                @click="togglePlay"
              >
                <span class="big-play-glyph" aria-hidden="true">▶</span>
                <span class="big-play-label">{{ isHost ? 'Play for everyone' : 'Waiting for the host' }}</span>
              </button>

              <div class="stage-content">
                <p class="vc-eyebrow stage-eyebrow">{{ isEnded ? 'Screening ended' : 'Now showing' }}</p>
                <h2 v-if="!hasStream || isEnded" class="stage-title">
                  <span v-if="party?.movie">{{ party.movie.title }}</span>
                  <span v-else>{{ party?.title || "Your private screening" }}</span>
                </h2>
                <p
                  v-if="hasStream && !isEnded && party?.movie"
                  class="stage-now"
                >{{ party.movie.title }}{{ party.movie.streamUrl ? '' : ' · demo reel' }}</p>
                <p class="stage-tagline" v-if="(!hasStream || isEnded) && party?.movie?.tagline">{{ party.movie.tagline }}</p>
                <p class="stage-tagline muted" v-else-if="!party?.movie">The host can pick a film when creating the party.</p>

                <div v-if="isEnded" class="ended-banner">
                  <div class="ended-mark" aria-hidden="true">✦</div>
                  <p class="ended-title">That’s a wrap</p>
                  <p class="ended-sub">This screening has ended. Thanks for watching together.</p>
                  <button class="vc-btn vc-btn--gold vc-btn--sm" style="margin-top:1rem;" @click="backToLounge">Return to lounge</button>
                </div>

                <div v-else class="stage-live-indicator">
                  <span class="live-orb" :class="{ playing: playback.playing }" aria-hidden="true"></span>
                  <span class="live-text">{{ playback.playing ? 'Playing together' : 'Paused' }}</span>
                  <span class="live-time">{{ playbackLabel }}</span>
                </div>
              </div>
            </div>

            <!-- Playback controls -->
            <div class="playback-bar">
              <button
                class="play-btn"
                :class="{ playing: playback.playing }"
                @click="togglePlay"
                :disabled="!isHost || isEnded"
                :title="isHost ? (playback.playing ? 'Pause for everyone' : 'Play for everyone') : 'Only the host controls playback'"
                :aria-label="playback.playing ? 'Pause' : 'Play'"
              >
                <span v-if="playback.playing" aria-hidden="true">❚❚</span>
                <span v-else aria-hidden="true">▶</span>
              </button>
              <div class="playback-track">
                <input
                  class="seek-range"
                  type="range"
                  min="0"
                  :max="videoDuration ? Math.max(videoDuration, 1) : Math.max(3600, playback.positionSeconds + 600)"
                  v-model.number="seekDraft"
                  @mousedown="onSeekStart"
                  @touchstart="onSeekStart"
                  @mouseup="onSeekEnd"
                  @touchend="onSeekEnd"
                  @input="onSeekInput"
                  :disabled="!isHost || isEnded"
                  aria-label="Playback position"
                />
                <div class="playback-meta">
                  <span class="playback-time">{{ formatClock(seekDraft) }}</span>
                  <span class="playback-note">
                    <template v-if="isHost">You control playback for everyone</template>
                    <template v-else>Host controls playback</template>
                  </span>
                </div>
              </div>
            </div>

            <p v-if="actionError" class="form-error" style="margin: 0 1.25rem 1rem;" role="alert">{{ actionError }}</p>
            <p v-if="connNote && conn !== 'open'" class="conn-note">{{ connNote }}</p>
          </div>

          <!-- Audience / roster strip -->
          <div class="audience-strip vc-card">
            <div class="audience-head">
              <div>
                <p class="vc-eyebrow">In the room</p>
                <h3 class="audience-title">Audience <span class="count">({{ memberCount }})</span></h3>
              </div>
              <span class="audience-hint" v-if="members.length === 0">Presence updates live</span>
            </div>
            <div class="audience-list">
              <div
                v-for="m in sortedMembers"
                :key="m.userId"
                class="seat"
                :class="{ host: memberIsHost(m), away: m.state === 'away', pulsing: pulsingIds.has(m.userId), me: m.userId === me?.id }"
                :title="displayNameFor(m) + (memberIsHost(m) ? ' (host)' : '')"
              >
                <span class="avatar" aria-hidden="true">{{ initials(displayNameFor(m)) }}</span>
                <span class="seat-name">{{ displayNameFor(m) }}</span>
                <span class="seat-role" :class="{ host: memberIsHost(m), away: m.state === 'away' }">
                  {{ memberRoleLabel(m) }}
                </span>
              </div>
              <div v-if="sortedMembers.length === 0" class="seat empty-seat">
                <span class="avatar" aria-hidden="true">?</span>
                <span class="seat-name">Waiting for the room…</span>
                <span class="seat-role">—</span>
              </div>
            </div>
          </div>
        </section>
        <!-- CHAT / RIGHT -->
        <section class="chat-col vc-card">
          <div class="chat-head">
            <div>
              <p class="vc-eyebrow">Room chat</p>
              <h3 class="chat-title">Talk through it</h3>
            </div>
            <div class="chat-head-actions">
              <button class="btn-icon" @click="openGiftPanel" :class="{ active: giftOpen }" :aria-pressed="giftOpen" title="Send a gift">
                <span aria-hidden="true">🎁</span>
              </button>
            </div>
          </div>

          <!-- Gift panel -->
          <Transition name="panel">
            <div v-if="giftOpen" class="gift-panel">
              <div class="gift-panel-head">
                <div>
                  <p class="gift-panel-title">Send a gift</p>
                  <p class="vc-hint">Gifts use your box office wallet. Pick a recipient by handle.</p>
                </div>
              </div>
              <p v-if="giftError" class="form-error" role="alert" style="margin:0 0 0.75rem;">{{ giftError }}</p>
              <div class="gift-form">
                <label class="vc-field gift-target-field">
                  <span>To (handle)</span>
                  <input class="vc-input" v-model="giftTarget" placeholder="@handle" list="member-handles" />
                  <datalist id="member-handles">
                    <option v-for="m in members.filter(x => x.userId !== me?.id)" :key="m.userId" :value="m.handle" />
                  </datalist>
                </label>
                <label class="vc-field">
                  <span>Message (optional)</span>
                  <input class="vc-input" v-model="giftMessage" maxlength="140" placeholder="A little something…" />
                </label>
              </div>
              <div v-if="giftsLoading" class="gift-grid">
                <div v-for="n in 4" :key="n" class="gift-item skel" style="height:84px;"></div>
              </div>
              <div v-else class="gift-grid">
                <button
                  v-for="g in giftCatalog"
                  :key="g.sku"
                  class="gift-item"
                  :class="{ golden: g.isGolden }"
                  :disabled="!!giftBusySku"
                  @click="sendGift(g)"
                  :title="g.name + ' — ' + g.priceCents + '¢'"
                >
                  <span class="gift-glyph" aria-hidden="true">{{ g.glyph || '🎁' }}</span>
                  <span class="gift-name">{{ g.name }}</span>
                  <span class="gift-price">{{ g.priceCents }}¢</span>
                  <span v-if="giftBusySku === g.sku" class="gift-sending">Sending…</span>
                </button>
              </div>
              <p v-if="!giftsLoading && giftCatalog.length === 0" class="vc-hint">No giftable items found in the shop.</p>
            </div>
          </Transition>

          <div class="chat-body" ref="chatListEl" @scroll="onChatScroll">
            <div class="chat-load-earlier" v-if="nextBefore > 0">
              <button class="vc-link-btn" @click="loadEarlier" :disabled="loadingEarlier">
                {{ loadingEarlier ? "Loading…" : "↑ Load earlier messages" }}
              </button>
            </div>

            <div v-if="chatEmpty" class="chat-empty">
              <div class="empty-icon" aria-hidden="true">🕯️</div>
              <h4>It’s quiet in here</h4>
              <p>Say hello, drop a reaction, or send a gift to set the mood.</p>
            </div>

            <TransitionGroup name="msg" tag="div" class="message-list">
              <div
                v-for="m in messages"
                :key="m.id"
                class="msg"
                :class="[m.kind, { own: isOwn(m), system: m.kind === 'system', gift: m.kind === 'gift' }]"
              >
                <div v-if="m.kind === 'system'" class="msg-system">
                  <span class="msg-system-line"></span>
                  <span class="msg-system-text">{{ m.body }}</span>
                  <span class="msg-system-line"></span>
                </div>

                <template v-else>
                  <div class="msg-avatar" v-if="!isOwn(m)" aria-hidden="true">
                    <span class="avatar sm">{{ initials(displayNameFor(m.author)) }}</span>
                  </div>
                  <div class="msg-bubble" :class="{ 'gift-bubble': m.kind === 'gift' }">
                    <div class="msg-meta" v-if="!isOwn(m)">
                      <span class="msg-author">{{ displayNameFor(m.author) }}</span>
                      <span class="msg-time">{{ messageTime(m.createdAt) }}</span>
                    </div>
                    <div class="msg-meta own-meta" v-else>
                      <span class="msg-time">{{ messageTime(m.createdAt) }}</span>
                    </div>

                    <div v-if="m.kind === 'gift'" class="gift-card-in-chat">
                      <div class="gift-card-sparkle" aria-hidden="true">✦</div>
                      <div class="gift-card-glyph" aria-hidden="true">{{ m.gift?.glyph || '🎁' }}</div>
                      <div class="gift-card-body">
                        <p class="gift-card-kicker">Sent a gift</p>
                        <p class="gift-card-name">{{ m.gift?.name || 'A gift' }}</p>
                        <p v-if="m.body" class="gift-card-msg">“{{ m.body }}”</p>
                      </div>
                    </div>
                    <p v-else class="msg-text">{{ m.body }}</p>
                  </div>
                </template>
              </div>
            </TransitionGroup>
          </div>

          <div class="chat-footer">
            <div class="typing-indicator" :class="{ visible: !!typingLabel }" aria-live="polite">
              <span class="typing-dots" aria-hidden="true"><span></span><span></span><span></span></span>
              <span class="typing-text">{{ typingLabel }}</span>
            </div>

            <div class="reaction-bar" aria-label="Reactions">
              <button
                v-for="emoji in REACTION_EMOJIS"
                :key="emoji"
                class="reaction-btn"
                type="button"
                @click="sendReaction(emoji)"
                :disabled="conn !== 'open'"
                :title="`React with ${emoji}`"
              >{{ emoji }}</button>
            </div>

            <p v-if="sendError" class="form-error" style="margin:0 0 0.6rem;" role="alert">{{ sendError }}</p>
            <form class="composer" @submit.prevent="sendChat">
              <textarea
                class="vc-input composer-input"
                v-model="draft"
                rows="1"
                maxlength="2000"
                placeholder="Say something to the room…"
                @keydown="onDraftKeydown"
                @input="onDraftInput"
                :disabled="isEnded"
              ></textarea>
              <button class="vc-btn vc-btn--gold send-btn" type="submit" :disabled="!draft.trim() || conn !== 'open' || isEnded">
                Send
              </button>
            </form>
            <p class="composer-hint">
              <span v-if="isEnded">This room is read-only.</span>
              <span v-else>Enter to send · Shift+Enter for a new line</span>
            </p>
          </div>
        </section>
      </div>
    </main>
    <!-- Invite modal -->
    <Transition name="modal">
      <div v-if="inviteOpen" class="modal-backdrop" role="dialog" aria-modal="true" aria-label="Invite people" @click.self="closeInvite">
        <div class="modal-card vc-card">
          <div class="modal-head">
            <div>
              <p class="vc-eyebrow">Bring people in</p>
              <h2 class="modal-title">Invite to the room</h2>
            </div>
            <button class="btn-icon" @click="closeInvite" aria-label="Close">✕</button>
          </div>

          <div class="invite-share-block">
            <div class="invite-share-row">
              <div class="invite-share-label">Room code</div>
              <div class="invite-share-value code">{{ party?.inviteCode || "—" }}</div>
              <button class="vc-btn vc-btn--ghost vc-btn--sm" @click="copyText(party?.inviteCode || '', 'Code')" :disabled="!party?.inviteCode">Copy</button>
            </div>

            <div v-if="createdInvite" class="invite-created">
              <div class="invite-seal" aria-hidden="true">
                <span class="seal-inner">✦</span>
              </div>
              <p class="invite-created-kicker">Invite ready</p>
              <p class="invite-created-text">Share this link — it drops them right into the join screen.</p>
              <div class="invite-share-row" style="margin-top:0.85rem;">
                <div class="invite-share-label">Invite link</div>
                <div class="invite-share-value link">{{ createdInvite.link }}</div>
                <button class="vc-btn vc-btn--gold vc-btn--sm" @click="copyText(createdInvite.link, 'Link')">Copy link</button>
              </div>
            </div>

            <div v-else class="invite-create">
              <label class="vc-field">
                <span>Label (optional)</span>
                <input class="vc-input" v-model="inviteLabel" placeholder="e.g. For Maya" maxlength="60" />
              </label>
              <p v-if="inviteError" class="form-error" role="alert">{{ inviteError }}</p>
              <button class="vc-btn vc-btn--gold" style="margin-top:0.5rem;" @click="createInvite" :disabled="inviteBusy">
                <span v-if="inviteBusy" class="vc-spinner" aria-hidden="true"></span>
                {{ inviteBusy ? "Creating invite…" : "Create invite link" }}
              </button>
              <p class="vc-hint" style="margin-top:0.75rem;">Creates a personal invite link (expires in 24 hours). You can also share the room code above.</p>
            </div>

            <p v-if="copyNote" class="copy-note" aria-live="polite">{{ copyNote }}</p>
          </div>
        </div>
      </div>
    </Transition>
  </div>
</template>
<style scoped>
.room-page {
  min-height: 100vh;
  position: relative;
  overflow-x: hidden;
  background:
    radial-gradient(900px 500px at 30% -5%, color-mix(in srgb, var(--accent) 18%, transparent), transparent 70%),
    radial-gradient(700px 500px at 85% 10%, rgba(224,86,122,0.1), transparent 70%),
    linear-gradient(180deg, #0d0a14 0%, #08070c 45%, #050407 100%);
}

/* Top bar */
.room-topbar {
  position: sticky;
  top: 0;
  z-index: 30;
  backdrop-filter: blur(16px) saturate(120%);
  background: linear-gradient(180deg, rgba(8,7,12,0.94), rgba(8,7,12,0.78));
  border-bottom: 1px solid rgba(246,239,228,0.08);
}
.room-topbar-inner {
  width: min(1500px, calc(100% - 2rem));
  margin-inline: auto;
  min-height: 74px;
  display: grid;
  grid-template-columns: auto 1fr auto;
  align-items: center;
  gap: 1rem 1.5rem;
  padding: 0.75rem 0;
}
.back-link {
  display: inline-flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--vc-cream-dim);
  background: none;
  border: 0;
  font: inherit;
  font-size: 0.86rem;
  cursor: pointer;
  padding: 0.5rem 0;
  white-space: nowrap;
}
.back-link:hover { color: var(--vc-cream); }
.room-title-block { min-width: 0; }
.room-title-row { display: flex; align-items: center; gap: 0.75rem; min-width: 0; }
.room-title {
  font-family: var(--vc-font-display);
  font-size: clamp(1.25rem, 2.6vw, 1.9rem);
  font-weight: 700;
  margin: 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  line-height: 1.1;
}
.room-sub { display: flex; align-items: center; gap: 0.6rem; margin-top: 0.35rem; color: var(--vc-muted); font-size: 0.8rem; flex-wrap: wrap; }
.room-movie { display: inline-flex; align-items: center; gap: 0.45rem; color: var(--vc-cream-dim); }
.room-movie.muted { color: var(--vc-muted); }
.movie-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 20%, transparent); }
.sep { color: #5e574f; }
.room-code strong { color: var(--vc-cream-dim); font-family: var(--vc-font-mono); letter-spacing: 0.06em; font-weight: 500; }
.room-expiry { color: var(--vc-gold); font-size: 0.78rem; letter-spacing: 0.02em; }

.room-actions { display: flex; align-items: center; gap: 0.6rem; flex-wrap: wrap; justify-content: flex-end; }
.conn-pill {
  display: inline-flex; align-items: center; gap: 0.5rem;
  padding: 0.42rem 0.75rem; border-radius: 999px;
  border: 1px solid var(--vc-line); background: rgba(255,255,255,0.03);
  font-size: 0.72rem; font-weight: 600; color: var(--vc-muted);
}
.conn-dot { width: 7px; height: 7px; border-radius: 50%; background: #7a7268; transition: background 200ms; }
.conn-pill.open .conn-dot { background: #3fb68b; box-shadow: 0 0 0 4px rgba(63,182,139,0.14); animation: vc-pulse 1.8s ease-in-out infinite; }
.conn-pill.open { color: #a9e6cb; border-color: rgba(63,182,139,0.25); }
.conn-pill.connecting .conn-dot, .conn-pill.reconnecting .conn-dot { background: var(--vc-gold); animation: vc-pulse 1s ease-in-out infinite; }
.danger-ghost:hover { border-color: rgba(255,107,107,0.5) !important; color: #ffb0b0 !important; }

/* Layout */
.room-main { width: min(1500px, calc(100% - 2rem)); margin-inline: auto; padding: 1.25rem 0 2.5rem; }
.room-grid {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(380px, 0.75fr);
  gap: 1.25rem;
  align-items: stretch;
  min-height: calc(100vh - 140px);
}
.room-loading { display: grid; grid-template-columns: 1.4fr 0.8fr; gap: 1.25rem; min-height: 60vh; }
.room-stage-skel, .room-chat-skel { min-height: 420px; border-radius: var(--vc-radius); }
.room-error { max-width: 640px; margin: 4rem auto; padding: 2rem; }

/* Stage */
.stage-col { display: flex; flex-direction: column; gap: 1rem; min-width: 0; }
.stage-card { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
.stage-screen {
  position: relative;
  min-height: 420px;
  padding: 2rem;
  display: flex;
  align-items: flex-end;
  background: #0a090f;
  border-bottom: 1px solid var(--vc-line);
  overflow: hidden;
}
.stage-screen.ended { min-height: 360px; }
.stage-screen.has-video {
  min-height: 0;
  aspect-ratio: 16 / 9;
  padding: 1rem;
  align-items: flex-start;
}
.stage-screen.has-video .stage-content {
  max-width: none;
  width: 100%;
  display: flex;
  align-items: flex-start;
  gap: 0.75rem 1rem;
  flex-wrap: wrap;
  pointer-events: none;
}
.stage-screen.has-video .stage-live-indicator { margin-left: auto; }
.stage-screen.has-video .stage-eyebrow {
  margin: 0;
  padding: 0.3rem 0.6rem;
  border-radius: 999px;
  background: rgba(8, 7, 12, 0.66);
  backdrop-filter: blur(6px);
}
.stage-now {
  margin: 0;
  align-self: center;
  font-family: var(--vc-font-display);
  font-size: 1rem;
  color: var(--vc-cream);
  text-shadow: 0 2px 14px rgba(0, 0, 0, 0.8);
}

.stage-big-play {
  position: absolute;
  inset: 0;
  margin: auto;
  z-index: 2;
  width: max-content;
  height: max-content;
  display: grid;
  justify-items: center;
  gap: 0.45rem;
  padding: 0.85rem 1.25rem;
  border-radius: 999px;
  border: 1px solid rgba(233, 180, 76, 0.4);
  background: rgba(8, 7, 12, 0.62);
  color: var(--vc-cream);
  cursor: pointer;
  backdrop-filter: blur(8px);
  transition: transform var(--vc-base) var(--vc-ease), border-color var(--vc-base) var(--vc-ease);
}
.stage-big-play:hover:not(:disabled) { transform: scale(1.05); border-color: var(--vc-gold); }
.stage-big-play:disabled { opacity: 0.75; cursor: default; }
.big-play-glyph { font-size: 1.3rem; color: var(--vc-gold); }
.big-play-label { font-size: 0.68rem; letter-spacing: 0.09em; text-transform: uppercase; color: var(--vc-cream-dim); }
.stage-backdrop { position: absolute; inset: 0; }
.stage-backdrop-glow {
  position: absolute; inset: 0;
  background:
    radial-gradient(70% 80% at 50% 20%, color-mix(in srgb, var(--accent) 28%, transparent), transparent 70%),
    radial-gradient(40% 50% at 75% 60%, rgba(224,86,122,0.16), transparent 70%),
    linear-gradient(180deg, #1a1526 0%, #0c0a12 100%);
}
.stage-backdrop-grid {
  position: absolute; inset: 0;
  background-image: linear-gradient(rgba(246,239,228,0.02) 1px, transparent 1px), linear-gradient(90deg, rgba(246,239,228,0.02) 1px, transparent 1px);
  background-size: 48px 48px;
  mask-image: radial-gradient(80% 80% at 50% 40%, #000 30%, transparent 100%);
}
.stage-content { position: relative; z-index: 1; max-width: 720px; }
.stage-eyebrow { margin-bottom: 0.6rem; }
.stage-title { font-size: clamp(2rem, 4.5vw, 3.6rem); line-height: 1; margin: 0 0 0.6rem; text-wrap: balance; }
.stage-tagline { color: var(--vc-cream-dim); font-size: 1rem; max-width: 48ch; }
.stage-tagline.muted { color: var(--vc-muted); }

.stage-live-indicator {
  display: inline-flex; align-items: center; gap: 0.75rem;
  margin-top: 1.5rem; padding: 0.7rem 1rem;
  background: rgba(0,0,0,0.35); border: 1px solid rgba(246,239,228,0.1);
  border-radius: 999px; backdrop-filter: blur(8px);
}
.live-orb { width: 10px; height: 10px; border-radius: 50%; background: #8d8479; transition: all 200ms; }
.live-orb.playing { background: #3fb68b; box-shadow: 0 0 0 5px rgba(63,182,139,0.14); animation: vc-pulse 1.8s ease-in-out infinite; }
.live-text { font-size: 0.82rem; font-weight: 600; color: var(--vc-cream); }
.live-time { font-family: var(--vc-font-mono); font-size: 0.8rem; color: var(--vc-gold-soft); margin-left: 0.25rem; }

.ended-banner {
  margin-top: 1.5rem; padding: 1.25rem 1.25rem;
  background: rgba(8,7,12,0.55); border: 1px solid rgba(233,180,76,0.2);
  border-radius: 16px; max-width: 420px; backdrop-filter: blur(8px);
}
.ended-mark { width: 40px; height: 40px; border-radius: 12px; background: rgba(233,180,76,0.12); border: 1px solid rgba(233,180,76,0.28); color: var(--vc-gold); display: grid; place-items: center; margin-bottom: 0.75rem; font-size: 1.1rem; }
.ended-title { font-family: var(--vc-font-display); font-size: 1.4rem; margin-bottom: 0.25rem; }
.ended-sub { color: var(--vc-muted); font-size: 0.88rem; line-height: 1.6; }

/* Playback */
.playback-bar {
  display: flex; align-items: center; gap: 1rem;
  padding: 1rem 1.25rem;
}
.play-btn {
  width: 48px; height: 48px; border-radius: 50%;
  border: 1px solid rgba(233,180,76,0.4);
  background: linear-gradient(135deg, #f7d690, #e9b44c);
  color: #241a06; font-size: 1rem; cursor: pointer;
  display: grid; place-items: center;
  transition: transform var(--vc-fast) var(--vc-ease), box-shadow var(--vc-base) var(--vc-ease);
  flex-shrink: 0;
}
.play-btn:hover:not(:disabled) { transform: scale(1.05); box-shadow: 0 10px 28px -10px rgba(233,180,76,0.7); }
.play-btn:disabled { opacity: 0.45; cursor: not-allowed; filter: grayscale(0.5); }
.play-btn.playing { background: rgba(255,255,255,0.06); color: var(--vc-cream); border-color: var(--vc-line-strong); }
.playback-track { flex: 1; min-width: 0; }
.seek-range {
  -webkit-appearance: none; appearance: none;
  width: 100%; height: 6px; border-radius: 999px;
  background: linear-gradient(90deg, var(--vc-gold) 0%, var(--vc-gold) var(--pct, 0%), rgba(246,239,228,0.12) var(--pct, 0%));
  outline: none; cursor: pointer;
}
.seek-range::-webkit-slider-thumb {
  -webkit-appearance: none; width: 16px; height: 16px; border-radius: 50%;
  background: var(--vc-gold-soft); border: 2px solid #1a1408; box-shadow: 0 2px 8px rgba(0,0,0,0.4);
}
.seek-range::-moz-range-thumb {
  width: 16px; height: 16px; border-radius: 50%; background: var(--vc-gold-soft); border: 2px solid #1a1408;
}
.seek-range:disabled { opacity: 0.45; cursor: not-allowed; }
.playback-meta { display: flex; justify-content: space-between; gap: 1rem; margin-top: 0.55rem; font-size: 0.74rem; color: var(--vc-muted); }
.playback-time { font-family: var(--vc-font-mono); color: var(--vc-cream-dim); }
.conn-note { margin: 0 1.25rem 1rem; font-size: 0.78rem; color: var(--vc-gold-soft); }

/* Audience */
.audience-strip { padding: 1rem 1.25rem; }
.audience-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 0.9rem; flex-wrap: wrap; }
.audience-title { font-size: 1.2rem; margin-top: 0.25rem; }
.audience-title .count { color: var(--vc-muted); font-weight: 500; }
.audience-hint { font-size: 0.74rem; color: var(--vc-muted); }
.audience-list {
  display: flex; gap: 0.75rem; overflow-x: auto; padding-bottom: 0.25rem;
  scrollbar-width: thin;
}
.seat {
  min-width: 132px;
  padding: 0.8rem 0.75rem;
  border: 1px solid var(--vc-line);
  border-radius: 14px;
  background: rgba(255,255,255,0.025);
  display: flex; flex-direction: column; align-items: flex-start; gap: 0.45rem;
  transition: transform var(--vc-base) var(--vc-ease), border-color var(--vc-base) var(--vc-ease), background var(--vc-base) var(--vc-ease);
}
.seat.host { border-color: rgba(233,180,76,0.28); background: rgba(233,180,76,0.04); }
.seat.away { opacity: 0.62; }
.seat.me { box-shadow: inset 0 0 0 1px rgba(233,180,76,0.18); }
.seat.pulsing { animation: seat-pulse 1.2s ease-out; }
@keyframes seat-pulse {
  0% { transform: translateY(0); box-shadow: 0 0 0 0 rgba(63,182,139,0.0); }
  25% { transform: translateY(-4px); box-shadow: 0 0 0 6px rgba(63,182,139,0.18); border-color: rgba(63,182,139,0.5); }
  100% { transform: translateY(0); box-shadow: 0 0 0 0 rgba(63,182,139,0.0); }
}
.seat-name { font-size: 0.8rem; font-weight: 600; color: var(--vc-cream); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%; }
.seat-role { font-size: 0.64rem; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: var(--vc-muted); }
.seat-role.host { color: var(--vc-gold); }
.seat-role.away { color: #8a8278; }
.empty-seat { min-width: 180px; color: var(--vc-muted); }
</style>
<style scoped>
/* Chat */
.chat-col {
  display: flex; flex-direction: column;
  min-width: 0; min-height: 0;
  overflow: hidden;
}
.chat-head {
  padding: 1rem 1.25rem;
  border-bottom: 1px solid var(--vc-line);
  display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem;
  background: rgba(255,255,255,0.015);
}
.chat-title { font-size: 1.2rem; margin-top: 0.25rem; }
.chat-head-actions { display: flex; gap: 0.5rem; }
.btn-icon.active { border-color: var(--vc-gold); color: var(--vc-gold); background: rgba(233,180,76,0.08); }

/* Gift panel */
.gift-panel {
  padding: 1rem 1.25rem;
  border-bottom: 1px solid var(--vc-line);
  background: linear-gradient(180deg, rgba(233,180,76,0.06), rgba(255,255,255,0.01));
}
.gift-panel-title { font-weight: 700; color: var(--vc-cream); font-size: 0.9rem; margin-bottom: 0.15rem; }
.gift-form { display: grid; grid-template-columns: 1fr 1fr; gap: 0.75rem; margin: 0.75rem 0; }
.gift-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(130px, 1fr)); gap: 0.6rem; }
.gift-item {
  position: relative;
  display: flex; flex-direction: column; align-items: flex-start; gap: 0.25rem;
  padding: 0.8rem 0.75rem;
  background: rgba(8,7,12,0.45); border: 1px solid var(--vc-line);
  border-radius: 12px; color: var(--vc-cream); cursor: pointer;
  font: inherit; text-align: left; min-height: 84px;
  transition: all var(--vc-fast) var(--vc-ease);
}
.gift-item:hover:not(:disabled) { transform: translateY(-2px); border-color: rgba(233,180,76,0.35); background: rgba(233,180,76,0.06); }
.gift-item:disabled { opacity: 0.6; cursor: not-allowed; }
.gift-item.golden { border-color: rgba(233,180,76,0.3); box-shadow: 0 0 0 1px rgba(233,180,76,0.08) inset; }
.gift-glyph { font-size: 1.35rem; line-height: 1; margin-bottom: 0.2rem; }
.gift-name { font-size: 0.76rem; font-weight: 600; line-height: 1.3; }
.gift-price { font-size: 0.68rem; color: var(--vc-gold-soft); margin-top: auto; }
.gift-sending { position: absolute; inset: 0; background: rgba(8,7,12,0.72); border-radius: 12px; display: grid; place-items: center; font-size: 0.72rem; color: var(--vc-gold); }
.panel-enter-active, .panel-leave-active { transition: all 220ms var(--vc-ease); overflow: hidden; }
.panel-enter-from, .panel-leave-to { opacity: 0; max-height: 0; padding-top: 0; padding-bottom: 0; }
.panel-enter-to, .panel-leave-from { max-height: 420px; }

/* Chat body */
.chat-body {
  flex: 1 1 auto;
  min-height: 320px;
  max-height: calc(100vh - 340px);
  overflow-y: auto;
  padding: 1rem 1rem;
  scroll-behavior: smooth;
}
.chat-load-earlier { text-align: center; padding: 0.25rem 0 0.9rem; }
.chat-empty { padding: 2.5rem 1rem; text-align: center; color: var(--vc-muted); }
.chat-empty h4 { font-family: var(--vc-font-display); color: var(--vc-cream-dim); font-size: 1.15rem; margin-bottom: 0.3rem; }
.chat-empty p { font-size: 0.86rem; max-width: 28ch; margin-inline: auto; }
.message-list { display: flex; flex-direction: column; gap: 0.65rem; }

/* Messages */
.msg { display: flex; gap: 0.6rem; align-items: flex-end; }
.msg.own { justify-content: flex-end; }
.msg.system { justify-content: center; }
.msg-avatar { flex-shrink: 0; margin-bottom: 0.2rem; }
.msg-bubble {
  max-width: min(82%, 520px);
  padding: 0.7rem 0.85rem;
  border-radius: 16px 16px 16px 4px;
  background: rgba(255,255,255,0.05);
  border: 1px solid rgba(246,239,228,0.08);
}
.msg.own .msg-bubble {
  border-radius: 16px 16px 4px 16px;
  background: linear-gradient(180deg, rgba(233,180,76,0.16), rgba(233,180,76,0.08));
  border-color: rgba(233,180,76,0.2);
}
.msg-meta { display: flex; align-items: baseline; gap: 0.55rem; margin-bottom: 0.25rem; }
.msg-meta.own-meta { justify-content: flex-end; }
.msg-author { font-size: 0.72rem; font-weight: 700; color: var(--vc-gold-soft); }
.msg-time { font-size: 0.64rem; color: #7f776d; }
.msg-text { margin: 0; font-size: 0.9rem; line-height: 1.55; color: var(--vc-cream); white-space: pre-wrap; word-wrap: break-word; }

/* System message */
.msg-system { display: flex; align-items: center; gap: 0.75rem; width: 100%; padding: 0.35rem 0; }
.msg-system-line { flex: 1; height: 1px; background: rgba(246,239,228,0.08); }
.msg-system-text { font-size: 0.7rem; color: var(--vc-muted); letter-spacing: 0.02em; text-align: center; }

/* Gift in chat */
.gift-bubble {
  background: linear-gradient(180deg, rgba(233,180,76,0.12), rgba(140,90,30,0.08)) !important;
  border-color: rgba(233,180,76,0.28) !important;
  box-shadow: 0 10px 28px -16px rgba(233,180,76,0.35);
}
.gift-card-in-chat { display: flex; align-items: flex-start; gap: 0.75rem; position: relative; }
.gift-card-sparkle { position: absolute; top: -2px; right: -2px; color: var(--vc-gold); font-size: 0.8rem; opacity: 0.8; }
.gift-card-glyph {
  width: 42px; height: 42px; border-radius: 12px;
  background: rgba(233,180,76,0.12); border: 1px solid rgba(233,180,76,0.25);
  display: grid; place-items: center; font-size: 1.35rem; flex-shrink: 0;
}
.gift-card-kicker { font-size: 0.6rem; font-weight: 700; letter-spacing: 0.14em; text-transform: uppercase; color: var(--vc-gold); margin-bottom: 0.15rem; }
.gift-card-name { font-family: var(--vc-font-display); font-size: 1.05rem; color: var(--vc-cream); margin: 0; }
.gift-card-msg { margin-top: 0.35rem; font-size: 0.82rem; color: var(--vc-cream-dim); font-style: italic; }

/* Msg transitions */
.msg-enter-active { transition: all 260ms var(--vc-ease); }
.msg-enter-from { opacity: 0; transform: translateY(10px) scale(0.98); }
.msg-leave-active { transition: all 180ms ease; }
.msg-leave-to { opacity: 0; }

/* Footer / composer */
.chat-footer {
  padding: 0.75rem 1rem 1rem;
  border-top: 1px solid var(--vc-line);
  background: rgba(8,7,12,0.35);
}
.typing-indicator {
  min-height: 1.25rem;
  display: flex; align-items: center; gap: 0.5rem;
  padding: 0 0.25rem 0.4rem;
  font-size: 0.72rem; color: var(--vc-muted);
  opacity: 0; transform: translateY(4px); transition: all 180ms ease;
}
.typing-indicator.visible { opacity: 1; transform: translateY(0); }
.typing-dots { display: inline-flex; gap: 3px; }
.typing-dots span { width: 4px; height: 4px; border-radius: 50%; background: var(--vc-gold); opacity: 0.4; animation: typing-bounce 1s infinite; }
.typing-dots span:nth-child(2) { animation-delay: 0.15s; }
.typing-dots span:nth-child(3) { animation-delay: 0.3s; }
@keyframes typing-bounce { 0%, 80%, 100% { transform: translateY(0); opacity: 0.35; } 40% { transform: translateY(-4px); opacity: 1; } }

.reaction-bar { display: flex; gap: 0.35rem; flex-wrap: wrap; margin-bottom: 0.7rem; }
.reaction-btn {
  width: 36px; height: 36px; border-radius: 10px;
  border: 1px solid transparent; background: rgba(255,255,255,0.04);
  font-size: 1.05rem; cursor: pointer;
  transition: all var(--vc-fast) var(--vc-ease);
  display: grid; place-items: center;
}
.reaction-btn:hover:not(:disabled) { transform: translateY(-3px) scale(1.08); background: rgba(255,255,255,0.09); border-color: rgba(246,239,228,0.12); }
.reaction-btn:disabled { opacity: 0.45; cursor: not-allowed; }

.composer { display: flex; gap: 0.65rem; align-items: flex-end; }
.composer-input { resize: none; min-height: 48px; max-height: 140px; line-height: 1.45; padding-top: 0.72rem; padding-bottom: 0.72rem; }
.send-btn { min-width: 84px; align-self: stretch; }
.composer-hint { margin-top: 0.5rem; font-size: 0.68rem; color: #6f675f; padding-left: 0.25rem; }
</style>
<style scoped>
/* Floating reactions */
.reaction-layer { position: fixed; inset: 0; pointer-events: none; z-index: 50; overflow: hidden; }
.floating-reaction {
  position: absolute;
  bottom: 18%;
  font-size: 2rem;
  animation: float-up var(--vc-base) ease-out forwards;
  filter: drop-shadow(0 8px 18px rgba(0,0,0,0.5));
}
@keyframes float-up {
  0% { transform: translate(0, 0) scale(0.7); opacity: 0; }
  12% { opacity: 1; transform: translate(calc(var(--drift) * 0.1), -20px) scale(1.1); }
  100% { transform: translate(var(--drift), -55vh) scale(0.9); opacity: 0; }
}

/* Confetti / gift burst */
.confetti-layer { position: fixed; inset: 0; pointer-events: none; z-index: 55; overflow: hidden; }
.confetti-piece {
  position: absolute;
  top: 20%;
  color: var(--vc-gold-soft);
  animation: confetti-fall ease-in forwards;
  text-shadow: 0 4px 12px rgba(0,0,0,0.4);
}
@keyframes confetti-fall {
  0% { transform: translateY(-20px) rotate(0deg) scale(0.6); opacity: 0; }
  15% { opacity: 1; transform: translateY(0) rotate(calc(var(--rot) * 0.3)) scale(1); }
  100% { transform: translateY(55vh) rotate(var(--rot)) scale(0.8); opacity: 0; }
}

/* Modal */
.modal-backdrop {
  position: fixed; inset: 0; z-index: 80;
  background: rgba(5,4,8,0.66);
  backdrop-filter: blur(6px);
  display: grid; place-items: center;
  padding: 1.5rem;
}
.modal-card { width: min(680px, 100%); padding: 1.5rem; }
.modal-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; margin-bottom: 1.25rem; }
.modal-title { font-size: 1.8rem; margin-top: 0.25rem; }
.invite-share-block { display: grid; gap: 1rem; }
.invite-share-row {
  display: grid; grid-template-columns: 110px 1fr auto; gap: 0.75rem; align-items: center;
  padding: 0.85rem 0; border-bottom: 1px solid var(--vc-line);
}
.invite-share-label { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.1em; text-transform: uppercase; color: var(--vc-muted); }
.invite-share-value { font-size: 0.9rem; color: var(--vc-cream); word-break: break-word; }
.invite-share-value.code { font-family: var(--vc-font-mono); font-size: 1.1rem; letter-spacing: 0.12em; color: var(--vc-gold-soft); }
.invite-share-value.link { font-size: 0.8rem; color: var(--vc-cream-dim); line-height: 1.5; }

.invite-created {
  margin-top: 0.5rem; padding: 1.25rem;
  border: 1px solid rgba(233,180,76,0.25); border-radius: 16px;
  background: linear-gradient(180deg, rgba(233,180,76,0.07), rgba(255,255,255,0.015));
  position: relative; overflow: hidden;
}
.invite-seal {
  position: absolute; top: 14px; right: 16px;
  width: 52px; height: 52px; border-radius: 50%;
  background: radial-gradient(circle at 35% 35%, #f7d690, #d0922f 70%);
  color: #2a1a06; display: grid; place-items: center;
  box-shadow: 0 8px 20px -8px rgba(233,180,76,0.7);
  animation: seal-stamp 520ms cubic-bezier(0.2, 1.2, 0.4, 1) both;
}
.seal-inner { font-size: 1.2rem; font-weight: 700; }
@keyframes seal-stamp {
  0% { transform: scale(2.2) rotate(-18deg); opacity: 0; }
  60% { transform: scale(0.92) rotate(4deg); opacity: 1; }
  100% { transform: scale(1) rotate(-6deg); opacity: 1; }
}
.invite-created-kicker { font-size: 0.68rem; font-weight: 700; letter-spacing: 0.16em; text-transform: uppercase; color: var(--vc-gold); margin-bottom: 0.25rem; }
.invite-created-text { color: var(--vc-cream-dim); font-size: 0.9rem; }
.copy-note { color: var(--vc-jade); font-size: 0.8rem; margin-top: 0.25rem; min-height: 1.1em; }

.modal-enter-active, .modal-leave-active { transition: all 220ms var(--vc-ease); }
.modal-enter-from, .modal-leave-to { opacity: 0; }
.modal-enter-from .modal-card, .modal-leave-to .modal-card { transform: translateY(12px) scale(0.98); }
.modal-card { transition: transform 220ms var(--vc-ease); }

@media (max-width: 1180px) {
  .room-grid { grid-template-columns: 1fr; min-height: auto; }
  .chat-body { max-height: 52vh; }
}
@media (max-width: 800px) {
  .room-topbar-inner { grid-template-columns: 1fr; gap: 0.6rem; padding: 0.75rem 0; }
  .room-actions { justify-content: flex-start; }
  .stage-screen { min-height: 300px; padding: 1.25rem; }
  .playback-bar { padding: 0.9rem 1rem; }
  .gift-form { grid-template-columns: 1fr; }
  .invite-share-row { grid-template-columns: 1fr; gap: 0.4rem; }
}
@media (max-width: 560px) {
  .room-main { width: min(1500px, calc(100% - 1rem)); }
  .room-topbar-inner { width: min(1500px, calc(100% - 1rem)); }
  .composer { flex-direction: column; align-items: stretch; }
  .send-btn { width: 100%; }
  .msg-bubble { max-width: 92%; }
}

@media (prefers-reduced-motion: reduce) {
  .floating-reaction, .confetti-piece { animation: none; display: none; }
  .seat.pulsing { animation: none; }
  .invite-seal { animation: none; }
}
</style>
