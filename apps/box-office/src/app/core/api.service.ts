import { Injectable, computed, signal } from '@angular/core';
import { ApiClient, ApiError, createApi } from '@contracts/index';
import type { Session, User } from '@contracts/index';
import { environment, type VcRuntimeConfig } from '../../environments/environment';

declare global {
  interface Window {
    __VC_CONFIG__?: Partial<VcRuntimeConfig>;
  }
}

/** Compiled defaults, overridden by `public/config.js` at runtime. */
function runtimeConfig(): VcRuntimeConfig {
  const override =
    typeof window !== 'undefined' && window.__VC_CONFIG__ && typeof window.__VC_CONFIG__ === 'object'
      ? window.__VC_CONFIG__
      : {};
  return {
    identityUrl: override.identityUrl || environment.identityUrl,
    boxofficeUrl: override.boxofficeUrl || environment.boxofficeUrl,
    realtimeUrl: override.realtimeUrl || environment.realtimeUrl,
    watchPartyUrl: override.watchPartyUrl || environment.watchPartyUrl,
    webUrl: override.webUrl || environment.webUrl,
  };
}

/**
 * One API singleton for the whole app.
 *
 * The shared contract client owns token injection, single-flight refresh on
 * 401, session persistence and idempotency keys. Angular only needs to mirror
 * the session into a signal so templates react to sign-in and sign-out.
 */
@Injectable({ providedIn: 'root' })
export class ApiService {
  readonly config = runtimeConfig();
  readonly client: ApiClient;
  readonly session = signal<Session | null>(null);
  readonly user = computed<User | null>(() => this.session()?.user ?? null);
  readonly signedIn = computed<boolean>(() => Boolean(this.session()?.accessToken));
  readonly displayName = computed<string>(() => this.user()?.displayName ?? 'Guest');

  constructor() {
    this.client = createApi({
      identityUrl: this.config.identityUrl,
      boxofficeUrl: this.config.boxofficeUrl,
      realtimeUrl: this.config.realtimeUrl,
      storageKey: 'vc.session',
      onSessionChange: (session) => this.session.set(session),
    });
    this.session.set(this.client.session);
  }

  async signIn(email: string, password: string): Promise<Session> {
    const session = await this.client.auth.login({ email: email.trim(), password });
    this.session.set(session);
    return session;
  }

  async signOut(): Promise<void> {
    await this.client.auth.logout();
    this.session.set(null);
  }

  /** Re-read the profile so a renamed handle or display name shows up. */
  async me(): Promise<User> {
    const user = await this.client.auth.me();
    const session = this.session();
    if (session) this.client.setSession({ ...session, user });
    return user;
  }
}

/** Narrow an unknown throwable into the service error shape the UI renders. */
export interface UiError {
  code: string;
  message: string;
  status: number;
}

export function asUiError(error: unknown): UiError {
  if (error instanceof ApiError) {
    return { code: error.code, message: error.message, status: error.status };
  }
  if (error instanceof Error) {
    return { code: 'UNEXPECTED', message: error.message, status: 0 };
  }
  return { code: 'UNEXPECTED', message: 'Something in the projection booth misfired.', status: 0 };
}
