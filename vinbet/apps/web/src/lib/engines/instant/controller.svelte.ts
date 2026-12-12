import { formatXof } from '@vinbet/shared/money';
import type { Bet, Rules, SeedInfo } from '@vinbet/shared/schemas';
import { ApiClientError, newIdempotencyKey } from '#lib/api/client.ts';
import { fetchBets, fetchRules, fetchSeed, placeBet, type PlaceBody } from '#lib/api/instant.ts';
import type { OpenBet } from '@vinbet/shared/schemas';
import { fetchWallet } from '#lib/api/wallet.ts';
import { parseAmountInput, shortcutsFor } from '#lib/deposit/amount.ts';
import { fr } from '#lib/i18n/fr.ts';

/**
 * Contrôleur commun des jeux instantanés (doc 11 § 2 septies). Il ne connaît AUCUNE règle de jeu : limites,
 * multiplicateurs, résultats et paiements viennent du serveur ; le front affiche et transmet des intentions.
 * Le solde n'est relu qu'APRÈS l'animation (jamais avant : il révélerait le résultat).
 */

export type Phase = 'idle' | 'sending' | 'animating' | 'result';

const ERROR_MESSAGES: Readonly<Record<string, string>> = fr.instant.errors;

export function errorMessage(err: unknown): string {
  if (err instanceof ApiClientError) {
    if (err.code === 'network_error') return fr.instant.retryNetwork;
    if (err.code === 'bet_out_of_range') {
      const { min, max } = err.details ?? {};
      if (typeof min === 'number' && typeof max === 'number') {
        return fr.instant.stakeRange(formatXof(min), formatXof(max));
      }
    }
    return ERROR_MESSAGES[err.code] ?? err.message;
  }
  return fr.instant.errors.internal_error;
}

/** Gain NET (paiement − mise) : négatif = perte. Une mise rendue vaut 0. */
export function netOf(bet: Bet): number {
  if (bet.status === 'REFUNDED') return 0;
  return (bet.payout ?? 0) - bet.stake;
}

export function resultText(bet: Bet): string {
  const net = netOf(bet);
  if (bet.status === 'REFUNDED' || net === 0) return fr.instant.returned;
  if (net > 0) return fr.instant.won(formatXof(net));
  return bet.status === 'WON'
    ? fr.instant.partial(formatXof(-net))
    : fr.instant.lost(formatXof(bet.stake));
}

export class InstantController {
  readonly slug: string;
  rules = $state<Rules | null>(null);
  loadFailed = $state(false);
  seed = $state<SeedInfo | null>(null);
  balance = $state<number | null>(null);
  history = $state<Bet[]>([]);
  stakeText = $state('1000');
  touched = $state(false);
  phase = $state<Phase>('idle');
  /** Pari terminé en cours d'affichage (animation, puis résultat). */
  bet = $state<Bet | null>(null);
  error = $state<string | null>(null);
  lastStake = $state<number | null>(null);
  readonly reducedMotion: boolean;

  /** Clé conservée tant que le résultat d'une demande est incertain (réseau coupé) : un rejeu ne débite pas deux fois. */
  private pendingKey: string | null = null;
  private pendingFingerprint = '';
  private skipFn: (() => void) | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(slug: string, reducedMotion: boolean) {
    this.slug = slug;
    this.reducedMotion = reducedMotion;
  }

  readonly stake = $derived(parseAmountInput(this.stakeText));
  readonly limits = $derived(this.rules?.limits ?? null);
  /** Plafond propre au choix du joueur (ex. nombre de pièges), fourni par le serveur ; sinon `limits.maxBet`. */
  maxOverride = $state<number | null>(null);
  readonly stakeValid = $derived(
    this.stake !== null &&
      this.limits !== null &&
      this.stake >= this.limits.minBet &&
      this.stake <= (this.maxOverride ?? this.limits.maxBet),
  );
  readonly shortcuts = $derived(
    this.limits ? shortcutsFor(this.limits.minBet, this.limits.maxBet) : ([] as number[]),
  );
  readonly busy = $derived(this.phase === 'sending' || this.phase === 'animating');

  dispose(): void {
    this.disposed = true;
    this.skip();
  }

  async init(signal?: AbortSignal): Promise<void> {
    try {
      this.rules = await fetchRules(this.slug, signal);
    } catch {
      this.loadFailed = true;
      return;
    }
    await this.refreshAll();
  }

  async refreshBalance(): Promise<void> {
    try {
      this.balance = (await fetchWallet()).available;
    } catch {
      // le solde reste celui d'avant ; jamais bloquant
    }
  }

  async refreshSeed(): Promise<void> {
    try {
      this.seed = await fetchSeed();
    } catch {
      // idem
    }
  }

  async refreshHistory(): Promise<void> {
    try {
      this.history = (await fetchBets(this.slug, { limit: 10 })).items;
    } catch {
      // idem
    }
  }

  /** Relit les limites (elles ont pu changer côté serveur) après un refus de mise. */
  async refreshRules(): Promise<void> {
    try {
      this.rules = await fetchRules(this.slug);
    } catch {
      // on garde les règles connues
    }
  }

  /** Attend la fin de l'animation, ou le clic sur « Passer ». Aucune attente en `prefers-reduced-motion`. */
  animate(ms: number): Promise<void> {
    if (this.reducedMotion || ms <= 0 || this.disposed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = () => {
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = null;
        this.skipFn = null;
        resolve();
      };
      this.skipFn = done;
      this.timer = setTimeout(done, ms);
    });
  }

  skip(): void {
    this.skipFn?.();
  }

  /**
   * Envoie un pari. Retourne la réponse (pari terminé ou partie ouverte) ou `null` en cas d'erreur (message dans
   * `error`). La clé d'idempotence est conservée tant que le résultat est incertain (réseau coupé) ; elle change
   * dès que le contenu de la demande change.
   */
  async submit(extra: Omit<PlaceBody, 'stake'>): Promise<Bet | OpenBet | null> {
    this.touched = true;
    if (this.busy || !this.stakeValid || this.stake === null) return null;
    const body: PlaceBody = { stake: this.stake, ...extra };
    const fingerprint = JSON.stringify(body);
    if (this.pendingKey === null || this.pendingFingerprint !== fingerprint) {
      this.pendingKey = newIdempotencyKey();
      this.pendingFingerprint = fingerprint;
    }
    this.error = null;
    this.bet = null;
    this.phase = 'sending';
    try {
      const res = await placeBet(this.slug, body, this.pendingKey);
      this.pendingKey = null;
      this.lastStake = body.stake;
      return res;
    } catch (err) {
      // Un refus définitif (4xx) abandonne la clé ; une coupure réseau la conserve pour le rejeu.
      if (!(err instanceof ApiClientError && err.code === 'network_error')) this.pendingKey = null;
      this.error = errorMessage(err);
      this.phase = 'idle';
      if (err instanceof ApiClientError && err.code === 'bet_out_of_range')
        void this.refreshRules();
      if (err instanceof ApiClientError && err.code === 'insufficient_funds') {
        void this.refreshBalance();
      }
      return null;
    }
  }

  /** Montre un pari terminé : animation (`animationMs`), puis résultat, puis relecture du solde et de l'historique. */
  async present(bet: Bet, animationMs: number): Promise<void> {
    this.bet = bet;
    this.phase = 'animating';
    await this.animate(animationMs);
    if (this.disposed) return;
    this.phase = 'result';
    await this.refreshAll();
  }

  async refreshAll(): Promise<void> {
    await Promise.all([this.refreshBalance(), this.refreshSeed(), this.refreshHistory()]);
  }

  /** Pari à règlement immédiat : envoi puis animation. Le solde n'est relu qu'APRÈS l'animation. */
  async play(extra: Omit<PlaceBody, 'stake'>, animationMs: number): Promise<void> {
    const res = await this.submit(extra);
    if (res === null) return;
    if (res.status === 'PLACED') {
      this.error = fr.instant.errors.internal_error;
      this.phase = 'idle';
      return;
    }
    await this.present(res, animationMs);
  }

  reset(): void {
    this.phase = 'idle';
    this.bet = null;
    this.error = null;
  }
}
