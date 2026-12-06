/**
 * Attribution A/B 50/50 du thème, côté serveur (DF-34, doc brand 07).
 * Fonctions pures : le hasard est injectable pour les tests.
 */

export const THEMES = ['encre', 'indigo'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = 'vb_theme';
export const THEME_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

export function isTheme(value: unknown): value is Theme {
  return typeof value === 'string' && (THEMES as readonly string[]).includes(value);
}

export function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Bit aléatoire uniforme (2 divise 2^32 : aucun biais de modulo). */
export function cryptoBit(): 0 | 1 {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return ((a[0] ?? 0) & 1) as 0 | 1;
}

export interface ThemeDecision {
  readonly theme: Theme;
  /** Valeur de l'en-tête `Set-Cookie` à poser, ou `null` si rien à poser. */
  readonly setCookie: string | null;
}

export function resolveTheme(input: {
  cookieHeader: string | null;
  abEnabled: boolean;
  secure: boolean;
  random?: () => 0 | 1;
}): ThemeDecision {
  // Interrupteur d'arrêt : tout le monde voit le thème de contrôle, sans cookie.
  if (!input.abEnabled) return { theme: THEMES[0], setCookie: null };

  const existing = readCookie(input.cookieHeader, THEME_COOKIE);
  if (isTheme(existing)) return { theme: existing, setCookie: null };

  const theme = THEMES[(input.random ?? cryptoBit)()];
  const attrs = [
    `${THEME_COOKIE}=${theme}`,
    `Max-Age=${THEME_MAX_AGE_SECONDS}`,
    'Path=/',
    'SameSite=Lax',
    'HttpOnly',
    ...(input.secure ? ['Secure'] : []),
  ];
  return { theme, setCookie: attrs.join('; ') };
}
