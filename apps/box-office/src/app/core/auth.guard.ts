import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { ApiService } from './api.service';

/**
 * Commerce needs a signed-in member. Keep the attempted URL so the login page
 * can return the visitor to the exact seat map they were looking at.
 */
export const authGuard: CanActivateFn = (_route, state) => {
  const api = inject(ApiService);
  const router = inject(Router);
  if (api.signedIn()) return true;
  return router.createUrlTree(['/login'], { queryParams: { returnUrl: state.url } });
};

/** For /login: someone already holding a session does not need the form. */
export const guestGuard: CanActivateFn = () => {
  const api = inject(ApiService);
  const router = inject(Router);
  return api.signedIn() ? router.createUrlTree(['/']) : true;
};

/** Only allow same-origin paths as a post-login destination. */
export function safeReturnUrl(value: string | null | undefined): string {
  if (!value) return '/';
  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\')) return '/';
  return value;
}
