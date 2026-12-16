/**
 * Framework-agnostic API client shared by the React, Vue and Angular apps.
 *
 * Responsibilities kept here so the three frontends behave identically:
 *  - one place that knows every endpoint and its payload
 *  - bearer-token injection and single-flight refresh on 401
 *  - session persistence and change notification
 *  - idempotency keys for every mutating commerce call
 *  - typed errors carrying the service error code
 */

import type {
  ActivityItem,
  ChatPage,
  CreatePartyInput,
  InventoryItem,
  Invite,
  InvitePreview,
  LoginInput,
  MarketListing,
  MovieDetail,
  MoviePage,
  MyListing,
  Order,
  Party,
  PartyStatus,
  PresenceMember,
  ReceivedGift,
  Session,
  Showtime,
  ShowtimeDetail,
  SignupInput,
  SignupResult,
  ShopCard,
  Transaction,
  User,
  Wallet,
} from "./types";

export interface ApiConfig {
  identityUrl: string;
  boxofficeUrl: string;
  realtimeUrl: string;
  /** localStorage key for the session. Defaults to `vc.session`. */
  storageKey?: string;
  onSessionChange?: (session: Session | null) => void;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
  idempotencyKey?: string;
  signal?: AbortSignal;
  query?: Record<string, string | number | boolean | null | undefined>;
};

const JSON_HEADERS = { "Content-Type": "application/json", Accept: "application/json" };

function uid(): string {
  const cryptoAny = globalThis.crypto as Crypto | undefined;
  if (cryptoAny?.randomUUID) return cryptoAny.randomUUID();
  return `vc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function buildQuery(query?: RequestOptions["query"]): string {
  if (!query) return "";
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === "") continue;
    params.set(key, String(value));
  }
  const encoded = params.toString();
  return encoded ? `?${encoded}` : "";
}

export class ApiClient {
  readonly config: Required<Omit<ApiConfig, "onSessionChange">> & { onSessionChange?: (session: Session | null) => void };
  session: Session | null = null;

  private refreshInFlight: Promise<Session | null> | null = null;

  constructor(config: ApiConfig) {
    this.config = {
      storageKey: "vc.session",
      ...config,
    };
    this.session = this.readStoredSession();
  }

  // -------------------------------------------------------------------------
  // Session plumbing
  // -------------------------------------------------------------------------

  private get storage(): Storage | null {
    try {
      return typeof window !== "undefined" ? window.localStorage : null;
    } catch {
      return null;
    }
  }

  private readStoredSession(): Session | null {
    const raw = this.storage?.getItem(this.config.storageKey);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Session;
      if (!parsed?.accessToken || !parsed?.refreshToken) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  setSession(session: Session | null): void {
    this.session = session;
    if (session) this.storage?.setItem(this.config.storageKey, JSON.stringify(session));
    else this.storage?.removeItem(this.config.storageKey);
    this.config.onSessionChange?.(session);
  }

  get user(): User | null {
    return this.session?.user ?? null;
  }

  get isSignedIn(): boolean {
    return Boolean(this.session?.accessToken);
  }

  private async refreshSession(): Promise<Session | null> {
    if (!this.session?.refreshToken) return null;
    if (this.refreshInFlight) return this.refreshInFlight;

    this.refreshInFlight = (async () => {
      try {
        const response = await fetch(`${this.config.identityUrl}/api/v1/auth/refresh`, {
          method: "POST",
          headers: JSON_HEADERS,
          body: JSON.stringify({ refreshToken: this.session?.refreshToken }),
        });
        if (!response.ok) {
          this.setSession(null);
          return null;
        }
        const next = (await response.json()) as Session;
        this.setSession(next);
        return next;
      } catch {
        // Network failure: keep the session so a later retry can succeed.
        return null;
      } finally {
        this.refreshInFlight = null;
      }
    })();

    return this.refreshInFlight;
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  private async raw(base: string, path: string, options: RequestOptions, retry = true): Promise<Response> {
    const headers: Record<string, string> = { ...JSON_HEADERS };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";
    if (options.auth !== false && this.session?.accessToken) {
      headers.Authorization = `Bearer ${this.session.accessToken}`;
    }
    if (options.idempotencyKey) headers["Idempotency-Key"] = options.idempotencyKey;

    let response: Response;
    try {
      response = await fetch(`${base}${path}${buildQuery(options.query)}`, {
        method: options.method ?? "GET",
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
        signal: options.signal,
      });
    } catch (cause) {
      throw new ApiError(0, "NETWORK", "Cannot reach the cinema right now. Check your connection.", {
        cause: String(cause),
      });
    }

    if (response.status === 401 && options.auth !== false && retry && this.session?.refreshToken) {
      const refreshed = await this.refreshSession();
      if (refreshed) return this.raw(base, path, options, false);
      this.setSession(null);
    }

    return response;
  }

  private async request<T>(base: string, path: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.raw(base, path, options);

    if (response.status === 204) return undefined as T;

    const text = await response.text();
    let payload: unknown = null;
    if (text) {
      try {
        payload = JSON.parse(text);
      } catch {
        payload = { error: { code: "BAD_RESPONSE", message: text.slice(0, 200) } };
      }
    }

    if (!response.ok) {
      const envelope = payload as { error?: { code?: string; message?: string; details?: Record<string, unknown> } } | null;
      throw new ApiError(
        response.status,
        envelope?.error?.code ?? "HTTP_ERROR",
        envelope?.error?.message ?? `Request failed with status ${response.status}.`,
        envelope?.error?.details,
      );
    }

    return payload as T;
  }

  private identity<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>(this.config.identityUrl, path, options);
  }

  private boxoffice<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>(this.config.boxofficeUrl, path, options);
  }

  private realtime<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return this.request<T>(this.config.realtimeUrl, path, options);
  }

  // -------------------------------------------------------------------------
  // Identity
  // -------------------------------------------------------------------------

  readonly auth = {
    signup: (input: SignupInput) =>
      this.identity<SignupResult>("/api/v1/auth/signup", { method: "POST", body: input, auth: false }),

    verifyEmail: async (input: { userId?: string; email?: string; code: string }) => {
      const session = await this.identity<Session>("/api/v1/auth/verify-email", {
        method: "POST",
        body: input,
        auth: false,
      });
      this.setSession(session);
      return session;
    },

    resendCode: (email: string) =>
      this.identity<{ message: string; devCode?: string }>("/api/v1/auth/resend-code", {
        method: "POST",
        body: { email },
        auth: false,
      }),

    login: async (input: LoginInput) => {
      const session = await this.identity<Session>("/api/v1/auth/login", {
        method: "POST",
        body: input,
        auth: false,
      });
      this.setSession(session);
      return session;
    },

    logout: async () => {
      const refreshToken = this.session?.refreshToken;
      this.setSession(null);
      if (refreshToken) {
        await this.identity<void>("/api/v1/auth/logout", {
          method: "POST",
          body: { refreshToken },
          auth: false,
        }).catch(() => undefined);
      }
    },

    me: () => this.identity<User>("/api/v1/auth/me"),

    updateProfile: (input: { displayName?: string; timezone?: string; avatarKey?: string }) =>
      this.identity<User>("/api/v1/auth/me", { method: "PATCH", body: input }),

    forgotPassword: (email: string) =>
      this.identity<{ message: string; devCode?: string }>("/api/v1/auth/password/forgot", {
        method: "POST",
        body: { email },
        auth: false,
      }),

    resetPassword: (input: { email: string; code: string; newPassword: string }) =>
      this.identity<{ message: string }>("/api/v1/auth/password/reset", {
        method: "POST",
        body: input,
        auth: false,
      }),

    changePassword: (input: { currentPassword: string; newPassword: string }) =>
      this.identity<{ message: string }>("/api/v1/auth/password/change", { method: "POST", body: input }),

    handleAvailable: (handle: string) =>
      this.identity<{ handle: string; available: boolean }>(
        `/api/v1/auth/handle-available?handle=${encodeURIComponent(handle)}`,
        { auth: false },
      ),
  };

  // -------------------------------------------------------------------------
  // Catalog and screenings
  // -------------------------------------------------------------------------

  readonly movies = {
    list: (query: { query?: string; genre?: string; sort?: string; page?: number; limit?: number } = {}) =>
      this.boxoffice<MoviePage>("/api/v1/movies", { query, auth: false }),

    get: (idOrSlug: string) =>
      this.boxoffice<MovieDetail>(`/api/v1/movies/${encodeURIComponent(idOrSlug)}`, { auth: false }),
  };

  readonly showtimes = {
    list: (query: { limit?: number; movieId?: string } = {}) =>
      this.boxoffice<{ items: Showtime[] }>("/api/v1/showtimes", { query, auth: false }),

    get: (id: string) =>
      this.boxoffice<{ showtime: ShowtimeDetail }>(`/api/v1/showtimes/${encodeURIComponent(id)}`, {
        auth: false,
      }),
  };

  // -------------------------------------------------------------------------
  // Commerce
  // -------------------------------------------------------------------------

  readonly orders = {
    buyTickets: (input: { showtimeId: string; seats: Array<{ row: number; col: number }> }, key = uid()) =>
      this.boxoffice<{ order: Order; replayed: boolean }>("/api/v1/orders/tickets", {
        method: "POST",
        body: input,
        idempotencyKey: key,
      }),

    list: (limit = 25) => this.boxoffice<{ items: Order[] }>("/api/v1/orders", { query: { limit } }),

    get: (id: string) => this.boxoffice<{ order: Order }>(`/api/v1/orders/${encodeURIComponent(id)}`),
  };

  readonly wallet = {
    get: () => this.boxoffice<{ wallet: Wallet }>("/api/v1/wallet"),
    topup: (amountCents: number, key = uid()) =>
      this.boxoffice<{ wallet: Wallet }>("/api/v1/wallet/topup", {
        method: "POST",
        body: { amountCents },
        idempotencyKey: key,
      }),
    transactions: (limit = 25) =>
      this.boxoffice<{ items: Transaction[] }>("/api/v1/wallet/transactions", { query: { limit } }),
  };

  readonly shop = {
    catalog: () => this.boxoffice<{ items: ShopCard[] }>("/api/v1/shop", { auth: false }),
    buy: (input: { sku: string; quantity?: number }, key = uid()) =>
      this.boxoffice<{ orderId: string; wallet: Wallet }>("/api/v1/shop/buy", {
        method: "POST",
        body: { quantity: 1, ...input },
        idempotencyKey: key,
      }),
    inventory: () => this.boxoffice<{ items: InventoryItem[] }>("/api/v1/shop/inventory"),
  };

  readonly market = {
    listings: (limit = 50) => this.boxoffice<{ items: MarketListing[] }>("/api/v1/market", { query: { limit }, auth: false }),
    mine: () => this.boxoffice<{ items: MyListing[] }>("/api/v1/market/mine"),
    list: (input: { inventoryItemId: string; priceCents: number }) =>
      this.boxoffice<{ listingId: string; message: string }>("/api/v1/market/listings", {
        method: "POST",
        body: input,
      }),
    buy: (listingId: string, key = uid()) =>
      this.boxoffice<{ message: string }>(`/api/v1/market/listings/${encodeURIComponent(listingId)}/buy`, {
        method: "POST",
        idempotencyKey: key,
      }),
    cancel: (listingId: string) =>
      this.boxoffice<{ message: string }>(`/api/v1/market/listings/${encodeURIComponent(listingId)}`, {
        method: "DELETE",
      }),
  };

  readonly gifts = {
    received: () => this.boxoffice<{ items: ReceivedGift[] }>("/api/v1/gifts/received"),
    send: (input: { toHandle: string; sku?: string; inventoryItemId?: string; message?: string; partyId?: string }) =>
      this.boxoffice<{ giftId: string; message: string }>("/api/v1/gifts", {
        method: "POST",
        body: input,
      }),
  };

  // -------------------------------------------------------------------------
  // Watch parties
  // -------------------------------------------------------------------------

  readonly parties = {
    list: () => this.realtime<{ parties: Party[] }>("/api/v1/parties"),
    create: (input: CreatePartyInput) =>
      this.realtime<Party>("/api/v1/parties", { method: "POST", body: input }),
    get: (id: string) => this.realtime<Party>(`/api/v1/parties/${encodeURIComponent(id)}`),
    joinByCode: (code: string) =>
      this.realtime<Party>("/api/v1/parties/join", { method: "POST", body: { code } }),
    join: (id: string) =>
      this.realtime<Party>(`/api/v1/parties/${encodeURIComponent(id)}/join`, { method: "POST", body: {} }),
    leave: (id: string) =>
      this.realtime<void>(`/api/v1/parties/${encodeURIComponent(id)}/leave`, { method: "POST", body: {} }),
    setStatus: (id: string, status: PartyStatus) =>
      this.realtime<Party>(`/api/v1/parties/${encodeURIComponent(id)}/status`, {
        method: "POST",
        body: { status },
      }),
    extend: (id: string, hours = 24) =>
      this.realtime<Party>(`/api/v1/parties/${encodeURIComponent(id)}/extend`, {
        method: "POST",
        body: { hours },
      }),
    messages: (id: string, before = 0, limit = 50) =>
      this.realtime<ChatPage>(`/api/v1/parties/${encodeURIComponent(id)}/messages`, {
        query: { before, limit },
      }),
    presence: (id: string) =>
      this.realtime<{ members: PresenceMember[] }>(`/api/v1/parties/${encodeURIComponent(id)}/presence`),
    createInvite: (id: string, input: { email?: string; label?: string; ttlHours?: number } = {}) =>
      this.realtime<{ invite: Invite; link: string }>(`/api/v1/parties/${encodeURIComponent(id)}/invites`, {
        method: "POST",
        body: input,
      }),
  };

  readonly invites = {
    preview: (token: string) =>
      this.realtime<InvitePreview>(`/api/v1/invites/${encodeURIComponent(token)}`, { auth: false }),
    accept: (token: string) =>
      this.realtime<Party>(`/api/v1/invites/${encodeURIComponent(token)}/accept`, { method: "POST", body: {} }),
  };

  readonly me = {
    parties: () => this.realtime<{ parties: Party[] }>("/api/v1/me/parties"),
    activity: (limit = 30) =>
      this.realtime<{ items: ActivityItem[] }>("/api/v1/me/activity", { query: { limit } }),
  };

  // -------------------------------------------------------------------------
  // Live socket
  // -------------------------------------------------------------------------

  /**
   * Open the party socket. The access token travels in the query string
   * because browsers cannot set headers on a WebSocket handshake; the room is
   * still membership-checked server-side.
   */
  openPartySocket(partyId: string): WebSocket {
    if (!this.session?.accessToken) {
      throw new ApiError(401, "UNAUTHORIZED", "Sign in before joining a room.");
    }
    // A relative realtime URL (e.g. "/rt-api") resolves against this origin.
    const configured = this.config.realtimeUrl || "/";
    const absolute = /^https?:/i.test(configured)
      ? configured
      : new URL(configured, window.location.origin).toString();
    const base = absolute.replace(/^http/, "ws").replace(/\/+$/, "");
    return new WebSocket(
      `${base}/ws/parties/${encodeURIComponent(partyId)}?access_token=${encodeURIComponent(this.session.accessToken)}`,
    );
  }
}

export function createApi(config: ApiConfig): ApiClient {
  return new ApiClient(config);
}

export { };
