/**
 * Compiled defaults for the local Virtual Cinema stack.
 *
 * These are only defaults: `public/config.js` is loaded before the bundle and
 * may override any field through `window.__VC_CONFIG__`. See `core/api.service.ts`.
 */
export interface VcRuntimeConfig {
  identityUrl: string;
  boxofficeUrl: string;
  realtimeUrl: string;
  watchPartyUrl: string;
  webUrl: string;
}

export const environment: VcRuntimeConfig = {
  identityUrl: 'http://127.0.0.1:8000',
  boxofficeUrl: 'http://127.0.0.1:8081',
  realtimeUrl: 'http://127.0.0.1:8080',
  watchPartyUrl: 'http://localhost:5174',
  webUrl: 'http://localhost:5173',
};
