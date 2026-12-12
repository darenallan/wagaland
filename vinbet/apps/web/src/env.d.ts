/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** `fake` (local, tests) ou `cloudflare`. Par défaut : `fake` en `vite dev`, `cloudflare` au build. */
  readonly VITE_TURNSTILE_MODE?: 'fake' | 'cloudflare';
  /** Clé de site Turnstile (doc 14 § 3). Vide : clé de test Cloudflare (I-09 : à fournir pour staging/prod). */
  readonly PUBLIC_TURNSTILE_SITE_KEY?: string;
}

interface TurnstileApi {
  render(container: HTMLElement, options: Record<string, unknown>): string;
  reset(widgetId: string): void;
  remove(widgetId: string): void;
}

interface Window {
  turnstile?: TurnstileApi;
}
