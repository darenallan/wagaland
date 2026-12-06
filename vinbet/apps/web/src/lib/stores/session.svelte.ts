import type { Me } from '@vinbet/shared/schemas';
import { ApiClientError } from '#lib/api/client.ts';
import { fetchMe, logout as apiLogout } from '#lib/api/auth.ts';
import type { GuardState } from '#lib/auth/guard.ts';

/**
 * État de session côté navigateur : en MÉMOIRE uniquement (jamais localStorage ni sessionStorage,
 * DF-31). La vérité reste le cookie HttpOnly côté serveur ; ce store n'en est que le reflet.
 */
class SessionStore {
  status = $state<'loading' | 'anonymous' | 'authenticated'>('loading');
  user = $state<Me | null>(null);

  get guard(): GuardState {
    if (this.status === 'authenticated' && this.user) {
      return { status: 'authenticated', profile: this.user.status };
    }
    return this.status === 'authenticated' ? { status: 'loading' } : { status: this.status };
  }

  /** Charge la session depuis `GET /api/me` (401 = anonyme ; autre erreur = anonyme, sans bloquer l'accès). */
  async load(): Promise<void> {
    try {
      this.setUser(await fetchMe());
    } catch (err) {
      if (!(err instanceof ApiClientError)) throw err;
      this.clear();
    }
  }

  setUser(user: Me): void {
    this.user = user;
    this.status = 'authenticated';
  }

  clear(): void {
    this.user = null;
    this.status = 'anonymous';
  }

  async logout(): Promise<void> {
    try {
      await apiLogout();
    } finally {
      this.clear();
    }
  }
}

export const session = new SessionStore();
