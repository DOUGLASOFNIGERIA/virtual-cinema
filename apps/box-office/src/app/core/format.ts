/** Money, dates and small presentation helpers shared by every screen. */

const USD = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const USD_COMPACT = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 2,
});

/** All money on the wire is integer cents; never build currency from floats. */
export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return '—';
  return USD.format(cents / 100);
}

export function moneyShort(cents: number | null | undefined): string {
  if (cents === null || cents === undefined || Number.isNaN(cents)) return '—';
  return USD_COMPACT.format(cents / 100);
}

/** Signed ledger amount, for the wallet history. */
export function signedMoney(cents: number): string {
  const sign = cents >= 0 ? '+' : '−';
  return `${sign}${USD.format(Math.abs(cents) / 100)}`;
}

export function dollarsToCents(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = typeof value === 'number' ? value : Number(String(value).replace(/[^0-9.]/g, ''));
  if (!Number.isFinite(parsed)) return null;
  return Math.round(parsed * 100);
}

/**
 * The box office emits `2026-12-11 22:57:15.751272+00`, which Safari and older
 * engines refuse. Normalise the separator and fall back gracefully.
 */
export function parseApiDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const normalised = value.includes('T') ? value : value.replace(' ', 'T');
  const parsed = new Date(normalised);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

const TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short' });
const DATE = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' });
const DATE_FULL = new Intl.DateTimeFormat('en-US', {
  weekday: 'long',
  month: 'long',
  day: 'numeric',
});
const DATE_TIME = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

export interface ShowtimeStamp {
  valid: boolean;
  day: string;
  time: string;
  date: string;
  dateFull: string;
  raw: string;
  iso: string;
}

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

export function showtimeStamp(value: string | null | undefined): ShowtimeStamp {
  const raw = value ?? '';
  const date = parseApiDate(value);
  if (!date) {
    return { valid: false, day: raw || 'Time to be announced', time: '', date: '', dateFull: raw, raw, iso: '' };
  }
  const today = startOfDay(new Date());
  const day = startOfDay(date);
  const delta = Math.round((day - today) / 86_400_000);
  const label =
    delta === 0 ? 'Tonight' : delta === 1 ? 'Tomorrow' : delta > 1 && delta < 7 ? WEEKDAY.format(date) : DATE.format(date);
  return {
    valid: true,
    day: label,
    time: TIME.format(date),
    date: DATE.format(date),
    dateFull: DATE_FULL.format(date),
    raw,
    iso: date.toISOString(),
  };
}

export function dateTime(value: string | null | undefined): string {
  const date = parseApiDate(value);
  return date ? DATE_TIME.format(date) : (value ?? '—');
}

export function relativeDay(value: string | null | undefined): string {
  const date = parseApiDate(value);
  if (!date) return value ?? '—';
  const delta = Math.round((startOfDay(date) - startOfDay(new Date())) / 86_400_000);
  if (delta === 0) return 'Today';
  if (delta === 1) return 'Tomorrow';
  if (delta === -1) return 'Yesterday';
  if (delta > 1 && delta < 7) return WEEKDAY.format(date);
  return DATE.format(date);
}

/** "3d 4h left", "42m left", "closing". Defensive about bad timestamps. */
export function timeLeft(value: string | null | undefined, now = Date.now()): string {
  const date = parseApiDate(value);
  if (!date) return '—';
  const diff = date.getTime() - now;
  if (diff <= 0) return 'closed';
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m left`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h ${minutes % 60}m left`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h left`;
}

export function durationLabel(minutes: number | null | undefined): string {
  if (!minutes || minutes <= 0) return '—';
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (!hours) return `${rest}m`;
  return rest ? `${hours}h ${rest}m` : `${hours}h`;
}

export function titleCase(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function initials(value: string | null | undefined): string {
  if (!value) return 'VC';
  const parts = value.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part.charAt(0).toUpperCase()).join('') || 'VC';
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function newIdempotencyKey(scope: string): string {
  const random =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `vc-${scope}-${random}`;
}

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
}

/** Genre slugs come lowercase; chips want "Sci-Fi". */
const GENRE_LABELS: Record<string, string> = {
  'sci-fi': 'Sci-Fi',
  animation: 'Animation',
  documentary: 'Documentary',
};

export function genreLabel(slug: string): string {
  return GENRE_LABELS[slug] ?? titleCase(slug);
}
