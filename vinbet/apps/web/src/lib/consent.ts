/**
 * Consentement au test A/B des thèmes (décision du porteur du projet, 6/12/2026 : requis par défaut).
 * Le choix est mémorisé dans le cookie `vb_consent` ; le Worker ne pose `vb_theme` qu'avec `granted`.
 * L'interface de recueil (bandeau, textes) arrive avec les écrans de L1 : les textes relèvent du juridique (DF-04).
 */
export const CONSENT_COOKIE = 'vb_consent';
const MAX_AGE_SECONDS = 60 * 60 * 24 * 180;

export type ConsentChoice = 'granted' | 'denied';

export function consentCookie(choice: ConsentChoice, secure: boolean): string {
  return [
    `${CONSENT_COOKIE}=${choice}`,
    `Max-Age=${MAX_AGE_SECONDS}`,
    'Path=/',
    'SameSite=Lax',
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export function readConsent(cookieHeader: string): ConsentChoice | null {
  const match = new RegExp(`(?:^|; )${CONSENT_COOKIE}=([^;]*)`).exec(cookieHeader);
  return match?.[1] === 'granted' || match?.[1] === 'denied' ? match[1] : null;
}

interface AbState {
  grantConsent?: () => void;
}

/** À appeler quand le visiteur fait son choix. `denied` supprime aussi l'identifiant d'expérience. */
export function setConsent(choice: ConsentChoice): void {
  const secure = location.protocol === 'https:';
  document.cookie = consentCookie(choice, secure);
  if (choice === 'granted') {
    (window as unknown as { VB_AB?: AbState }).VB_AB?.grantConsent?.();
  } else {
    document.cookie = `vb_theme=; Max-Age=0; Path=/; SameSite=Lax${secure ? '; Secure' : ''}`;
  }
}
