/**
 * Wire types for the Virtual Cinema platform.
 *
 * These mirror the three services exactly: identity (Django), boxoffice (PHP)
 * and realtime (Go). Field names stay camelCase because that is what the
 * services emit; there is no mapping layer in the browser.
 */

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

export type UserRole = "member" | "staff" | "admin";
export type UserStatus = "active" | "suspended" | "deleted";

export interface User {
  id: string;
  email: string;
  handle: string;
  displayName: string;
  role: UserRole;
  status: UserStatus;
  timezone: string;
  emailVerified: boolean;
  avatarKey: string | null;
  createdAt: string | null;
}

export interface Session {
  accessToken: string;
  accessTokenExpiresAt: string;
  accessTokenExpiresIn: number;
  refreshToken: string;
  refreshTokenExpiresAt: string;
  tokenType: "Bearer";
  user: User;
}

export interface SignupInput {
  email: string;
  password: string;
  displayName: string;
  handle?: string;
  timezone?: string;
}

export interface SignupResult {
  userId: string | null;
  email: string;
  emailSent: boolean;
  message: string;
  /** Present only while the identity service runs with DEV_EXPOSE_CODES. */
  devCode?: string;
}

export interface VerifyEmailInput {
  userId?: string;
  email?: string;
  code: string;
}

export interface LoginInput {
  email: string;
  password: string;
}

// ---------------------------------------------------------------------------
// Catalog and screenings
// ---------------------------------------------------------------------------

export interface MovieCard {
  id: string;
  slug: string;
  title: string;
  tagline: string;
  synopsis: string;
  releaseYear: number;
  runtimeMinutes: number;
  ageRating: string;
  criticScore: number | null;
  posterKey: string | null;
  backdropKey: string | null;
  accentHex: string;
  isFeatured: boolean;
  genres: string[];
  streamUrl?: string | null;
  director?: string | null;
  country?: string | null;
  language?: string | null;
  originalTitle?: string | null;
}

export interface MovieDetail {
  movie: MovieCard & { synopsisFull: string };
  showtimes: Showtime[];
}

export interface MoviePage {
  items: MovieCard[];
  hasMore: boolean;
  query: string;
  genre: string;
  sort: string;
  page: number;
  limit: number;
  cached: boolean;
}

export interface RoomRef {
  id: string;
  name: string;
  kind: string;
}

export interface MovieRef {
  id: string;
  slug: string;
  title: string;
  runtimeMinutes?: number;
  ageRating: string;
  accentHex: string;
  posterKey?: string | null;
  isFeatured?: boolean;
  tagline?: string;
  streamUrl?: string | null;
}

export interface Showtime {
  id: string;
  startsAt: string;
  priceCents: number;
  currency: string;
  seatsTotal: number;
  seatsSold: number;
  seatsRemaining: number;
  status: string;
  room: RoomRef;
  movie: MovieRef;
}

export interface Seat {
  row: number;
  col: number;
  label: string;
  blocked: boolean;
  aisleAfter: boolean;
}

export interface SeatRow {
  row: number;
  label: string;
  seats: Seat[];
}

export interface ShowtimeDetail extends Showtime {
  endsAt: string;
  seatMap: SeatRow[];
  streamUrl: string | null;
  movie: MovieRef & { tagline: string };
}

// ---------------------------------------------------------------------------
// Commerce
// ---------------------------------------------------------------------------

export interface Wallet {
  accountId: string;
  balanceCents: number;
  currency: string;
}

export interface Transaction {
  txId: string;
  kind: string;
  memo: string;
  amountCents: number;
  balanceAfterCents: number;
  createdAt: string;
}

export interface Ticket {
  id: string;
  seat: string;
  row: number;
  col: number;
  qrToken: string;
  status: string;
  movie: string;
  movieSlug: string;
  accentHex: string;
  room: string;
  roomKind: string;
  startsAt: string;
  streamUrl?: string | null;
}

export interface Order {
  id: string;
  kind: string;
  status: string;
  subtotalCents: number;
  feeCents: number;
  totalCents: number;
  currency: string;
  createdAt: string;
  ticketCount?: number;
  tickets?: Ticket[];
}

export interface ShopCard {
  id: string;
  sku: string;
  name: string;
  kind: "popcorn" | "drink" | "flower" | "ring" | string;
  description: string;
  glyph: string;
  rarity: string;
  priceCents: number;
  isGolden: boolean;
  isGiftable: boolean;
  isResellable: boolean;
  resaleFloorCents: number;
  stock: number | null;
}

export interface InventoryItem {
  id: string;
  serial: string;
  status: "owned" | "listed" | "gifted" | string;
  acquiredVia: string;
  acquiredForCents: number;
  createdAt: string;
  catalog: ShopCard;
}

export interface MarketListing {
  id: string;
  priceCents: number;
  seller: { handle: string; displayName: string };
  createdAt: string;
  expiresAt: string;
  serial: string;
  catalog: ShopCard;
}

export interface MyListing {
  id: string;
  priceCents: number;
  status: string;
  serial: string;
  name: string;
  kind: string;
  glyph: string;
  createdAt: string;
  soldAt: string | null;
}

export interface ReceivedGift {
  id: string;
  message: string;
  partyId: string | null;
  createdAt: string;
  catalog: { name: string; kind: string; glyph: string; rarity: string };
  from: { handle: string; displayName: string };
}

// ---------------------------------------------------------------------------
// Watch parties
// ---------------------------------------------------------------------------

export type PartyStatus = "scheduled" | "live" | "ended" | "cancelled";

export interface PartyMember {
  userId: string;
  handle: string;
  displayName: string;
  role: "host" | "guest" | string;
  joinedAt: string;
  lastSeenAt: string;
}

export interface Party {
  id: string;
  title: string;
  inviteCode: string;
  visibility: string;
  status: PartyStatus;
  maxGuests: number;
  hostId: string;
  hostName?: string;
  movie?: MovieRef;
  showtimeId?: string | null;
  startsAt?: string | null;
  endedAt?: string | null;
  expiresAt?: string;
  createdAt: string;
  role?: string;
  memberCount: number;
  members?: PartyMember[];
}

export interface CreatePartyInput {
  title: string;
  movieId?: string | null;
  showtimeId?: string | null;
  visibility?: "private" | "friends" | string;
  maxGuests?: number;
  startsAt?: string | null;
}

export interface Invite {
  token: string;
  partyId: string;
  inviterId: string;
  email?: string | null;
  label?: string | null;
  maxUses: number;
  uses: number;
  expiresAt: string;
  createdAt: string;
}

export interface InvitePreview {
  partyId: string;
  title: string;
  hostName: string;
  status: PartyStatus;
  movie?: MovieRef;
  expiresAt: string;
  valid: boolean;
}

export interface ChatMessage {
  id: string;
  partyId: string;
  seq: number;
  author: { userId: string; handle: string; displayName: string };
  kind: "text" | "gift" | "system" | string;
  body: string;
  gift?: GiftRef | null;
  createdAt: string;
}

export interface GiftRef {
  sku?: string;
  name: string;
  glyph: string;
  rarity?: string;
  priceCents?: number;
}

export interface PresenceMember {
  userId: string;
  handle: string;
  displayName: string;
  state: "here" | "away" | string;
  lastSeenAt: string;
}

export interface ActivityItem {
  id: string;
  userId: string;
  kind: string;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface ChatPage {
  messages: ChatMessage[];
  nextBefore: number;
}

/** Frames a client may send on a party socket. */
export type ClientFrame =
  | { type: "chat"; body: string }
  | { type: "gift"; gift: GiftRef; body?: string }
  | { type: "reaction"; emoji: string }
  | { type: "typing"; state: "typing" | "here" | "away" }
  | { type: "playback"; positionSeconds: number; playing: boolean }
  | { type: "ping" };

/** Frames the server may send. Treat unknown types as ignorable. */
export type ServerFrame =
  | { type: "ready"; party: Party; cursor?: number }
  | { type: "presence"; event: "snapshot" | "join" | "leave" | "update"; members?: PresenceMember[]; member?: PresenceMember; event_seq?: number }
  | { type: "chat"; message: ChatMessage }
  | { type: "reaction"; emoji: string; userId: string; handle: string }
  | { type: "playback"; positionSeconds: number; playing: boolean; userId: string }
  | { type: "cursor"; seq: number }
  | { type: "pong"; at: string }
  | { type: "error"; code: string; error: string };

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

export interface ErrorBody {
  error: {
    code: string;
    message: string;
    details?: Record<string, unknown>;
  };
}
