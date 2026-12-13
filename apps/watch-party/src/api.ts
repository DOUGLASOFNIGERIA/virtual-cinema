import { shallowRef } from "vue";
import { ApiError, createApi, type Session } from "@contracts";

const STORAGE_KEY = "vc.session";

function readUrl(key: string, fallback: string): string {
  const raw = (import.meta.env[key] as string | undefined)?.trim();
  if (!raw) return fallback;
  const trimmed = raw.replace(/\/+$/, "");
  // "/" means same origin; keep it meaningful instead of trimming to "".
  return trimmed === "" ? "/" : trimmed;
}

export const config = {
  identityUrl: readUrl("VITE_IDENTITY_URL", "http://127.0.0.1:8000"),
  boxofficeUrl: readUrl("VITE_BOXOFFICE_URL", "http://127.0.0.1:8081"),
  realtimeUrl: readUrl("VITE_REALTIME_URL", "http://127.0.0.1:8080"),
  webUrl: readUrl("VITE_WEB_URL", "http://localhost:5173"),
  boxofficeAppUrl: readUrl("VITE_BOXOFFICE_APP_URL", "http://localhost:5175"),
};

export const session = shallowRef<Session | null>(null);

export const api = createApi({
  identityUrl: config.identityUrl,
  boxofficeUrl: config.boxofficeUrl,
  realtimeUrl: config.realtimeUrl,
  storageKey: STORAGE_KEY,
  onSessionChange(next) {
    session.value = next;
  },
});

// sync initial value from storage (constructor already read it)
session.value = api.session;

export function isSignedIn(): boolean {
  return Boolean(session.value?.accessToken);
}

export function currentUser() {
  return session.value?.user ?? null;
}

export function formatApiError(err: unknown): string {
  if (err instanceof ApiError) {
    // Prefer a friendly mapping for known codes; fall back to service message.
    const friendly: Record<string, string> = {
      party_full: "This room is full.",
      not_member: "You’re not in this room (yet).",
      not_host: "Only the host can do that.",
      invalid_invite: "That invite is no longer valid.",
      invite_expired: "That invite has expired.",
      already_member: "You’re already in this party.",
      email_not_verified: "Verify your email before signing in.",
      invalid_credentials: "Email or password didn’t match.",
      UNAUTHORIZED: "Please sign in to continue.",
      NETWORK: "Cannot reach the cinema right now. Check your connection.",
    };
    return friendly[err.code] || err.message || "Something went wrong.";
  }
  if (err instanceof Error) return err.message;
  return "Something unexpected happened.";
}

export function displayNameFor(user: { displayName?: string; handle?: string } | null | undefined): string {
  if (!user) return "Guest";
  return user.displayName || (user.handle ? `@${user.handle}` : "Guest");
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[1][0]).toUpperCase();
}

export function timeAgo(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const diff = Date.now() - t;
  const s = Math.floor(diff / 1000);
  if (s < 45) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export function formatClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  return `${m}:${String(sec).padStart(2, "0")}`;
}

export function partyShareLink(inviteToken: string): string {
  const origin = window.location.origin;
  return `${origin}/join/${encodeURIComponent(inviteToken)}`;
}
