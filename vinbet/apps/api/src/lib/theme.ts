/**
 * Attribution A/B 50/50 du thème, côté serveur (DF-34, doc brand 07).
 * Fonctions pures : le hasard est injectable pour les tests.
 */

export const THEMES = ['encre', 'indigo'] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = 'vb_theme';
/** Cookie de consentement (posé par le front après le choix du visiteur ; valeur `granted`). */
export const CONSENT_COOKIE = 'vb_consent';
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

export function hasConsent(header: string | null): boolean {
  return readCookie(header, CONSENT_COOKIE) === 'granted';
}

/** Bit aléatoire uniforme (2 divise 2^32 : aucun biais de modulo). */
export function cryptoBit(): 0 | 1 {
  const a = new Uint32Array(1);
  crypto.getRandomValues(a);
  return ((a[0] ?? 0) & 1) as 0 | 1;
}

export interface ThemeDecision {
  readonly theme: Theme;
  /** `true` si le visiteur participe à l'expérience (consentement donné et interrupteur actif). */
  readonly inExperiment: boolean;
  /** Valeur de l'en-tête `Set-Cookie` à poser, ou `null` si rien à poser. */
  readonly setCookie: string | null;
}

function cookieAttrs(secure: boolean, maxAge: number): string[] {
  return [`Max-Age=${maxAge}`, 'Path=/', 'SameSite=Lax', 'HttpOnly', ...(secure ? ['Secure'] : [])];
}

/**
 * Le consentement est requis PAR DÉFAUT (décision du porteur du projet, 6/12/2026) : sans cookie
 * `vb_consent=granted`, le visiteur voit le thème de contrôle, AUCUN cookie d'expérience n'est posé
 * et un éventuel `vb_theme` existant est supprimé (retrait du consentement).
 */
export function resolveTheme(input: {
  cookieHeader: string | null;
  abEnabled: boolean;
  secure: boolean;
  random?: () => 0 | 1;
}): ThemeDecision {
  const control = THEMES[0];
  const existing = readCookie(input.cookieHeader, THEME_COOKIE);

  // Interrupteur d'arrêt : tout le monde voit le thème de contrôle ; on nettoie un ancien cookie.
  if (!input.abEnabled || !hasConsent(input.cookieHeader)) {
    const clear =
      existing === null ? null : [`${THEME_COOKIE}=`, ...cookieAttrs(input.secure, 0)].join('; ');
    return { theme: control, inExperiment: false, setCookie: clear };
  }

  if (isTheme(existing)) return { theme: existing, inExperiment: true, setCookie: null };

  const theme = THEMES[(input.random ?? cryptoBit)()];
  const setCookie = [
    `${THEME_COOKIE}=${theme}`,
    ...cookieAttrs(input.secure, THEME_MAX_AGE_SECONDS),
  ].join('; ');
  return { theme, inExperiment: true, setCookie };
}
