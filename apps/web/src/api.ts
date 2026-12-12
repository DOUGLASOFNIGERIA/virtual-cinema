import { createApi } from "@contracts";

const env = import.meta.env as Record<string, string | undefined>;

export const API_BASE = {
  identity: env.VITE_IDENTITY_URL ?? "http://127.0.0.1:8000",
  boxoffice: env.VITE_BOXOFFICE_URL ?? "http://127.0.0.1:8081",
  realtime: env.VITE_REALTIME_URL ?? "http://127.0.0.1:8080",
};

export const APP_LINKS = {
  party: env.VITE_WATCHPARTY_URL ?? "http://localhost:5174",
  boxoffice: env.VITE_BOXOFFICE_APP_URL ?? "http://localhost:5175",
  web: env.VITE_WEB_URL ?? "http://localhost:5173",
};

/** One client for the whole app. Session persistence uses `vc.session`. */
export const api = createApi({
  identityUrl: API_BASE.identity,
  boxofficeUrl: API_BASE.boxoffice,
  realtimeUrl: API_BASE.realtime,
  storageKey: "vc.session",
});

export const DEMO = {
  email: "ada@virtualcinema.example",
  password: "Cinema!2345",
  handle: "ada",
};

export function money(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
  }).format(cents / 100);
}

/** The services emit "2026-12-11 22:57:15+00", which Safari will not parse. */
export function when(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalised = value.includes("T") ? value : value.replace(" ", "T");
  const date = new Date(normalised);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function dayLabel(value: string | null | undefined): string {
  const date = when(value);
  if (!date) return "Time to be announced";
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}
