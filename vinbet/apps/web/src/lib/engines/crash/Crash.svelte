<script lang="ts">
  import { resolve } from '$app/paths';
  import { m100AtMs, MIN_M100, payoutFor, type ClientMessage } from '@vinbet/shared/games/crash';
  import { formatXof } from '@vinbet/shared/money';
  import type { Game } from '@vinbet/shared/schemas';
  import { fetchWallet } from '#lib/api/wallet.ts';
  import { parseAmountInput, shortcutsFor } from '#lib/deposit/amount.ts';
  import { formatM100, parseMultiplierInput } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { onMount, tick, untrack } from 'svelte';
  import { RoomConnection } from './connection.ts';
  import { INITIAL_VIEW, reduce, screenOf, withConnection, type RoomView } from './state.ts';

  /**
   * Moteur `crash` (doc 11 § 2 sexies). Le composant n'a AUCUNE règle de jeu : il affiche ce que le serveur annonce
   * (limites, phase, résultat) et lui transmet les intentions du joueur. Le multiplicateur affiché pendant le vol
   * est la courbe du serveur (`rateMicro`, heure de départ serveur) ; le paiement réel est celui de `cashed_out`.
   */
  let { game }: { game: Game } = $props();

  let view = $state<RoomView>(INITIAL_VIEW);
  let nowMs = $state(Date.now());
  let balance = $state<number | null>(null);
  let stakeText = $state('1000');
  let autoText = $state('');
  let touched = $state(false);
  let placing = $state(false);
  let cashing = $state(false);
  let lastStake = $state<number | null>(null);
  let reducedMotion = $state(false);
  let announcement = $state('');
  let heading: HTMLHeadingElement | undefined = $state();
  let cashButton: HTMLButtonElement | undefined = $state();

  let connection: RoomConnection | null = null;
  let clock: ReturnType<typeof setInterval> | null = null;

  const screen = $derived(screenOf(view));
  const limits = $derived(view.limits);
  const round = $derived(view.round);
  const online = $derived(view.connection === 'online');

  // --- Valeurs dérivées de l'affichage (jamais d'une règle) -----------------------------------------------

  const startedMs = $derived(round?.startedAt ? Date.parse(round.startedAt) : null);
  const m100Now = $derived(
    startedMs === null || view.rateMicro === 0 ? 100 : m100AtMs(nowMs - startedMs, view.rateMicro),
  );
  const shownM100 = $derived(
    round?.phase === 'ENDED' && round.resultM100 !== null ? round.resultM100 : m100Now,
  );
  const countdown = $derived(
    round ? Math.max(0, Math.ceil((Date.parse(round.bettingEndsAt) - nowMs) / 1000)) : 0,
  );
  const stake = $derived(parseAmountInput(stakeText));
  const autoM100 = $derived(parseMultiplierInput(autoText));
  const stakeValid = $derived(
    stake !== null && limits !== null && stake >= limits.minBet && stake <= limits.maxBet,
  );
  const autoValid = $derived(
    autoText.trim() === '' ||
      (autoM100 !== null &&
        limits !== null &&
        autoM100 >= limits.minAutoCashoutM100 &&
        autoM100 <= limits.capM100),
  );
  const canPlace = $derived(online && !placing && stakeValid && autoValid);
  const shortcuts = $derived(
    limits ? shortcutsFor(limits.minBet, limits.maxBet) : ([] as number[]),
  );
  const cashGain = $derived(
    view.myBet && limits ? payoutFor(view.myBet.stake, m100Now, limits.maxPayout) : 0,
  );
  const gainLost = $derived(view.myBet?.status === 'LOST' || view.myBet?.status === 'PLACED');

  // --- Connexion ------------------------------------------------------------------------------------------

  function onMessage(message: Parameters<typeof reduce>[1]): void {
    view = reduce(view, message);
    if (message.t === 'bet_accepted' || message.t === 'bet_rejected') placing = false;
    if (
      message.t === 'cashed_out' ||
      message.t === 'cashout_rejected' ||
      message.t === 'round_end' ||
      message.t === 'round_open'
    ) {
      cashing = false;
    }
    if (message.t === 'bet_accepted') lastStake = message.bet.stake;
  }

  function send(message: ClientMessage): boolean {
    return connection?.send(message) ?? false;
  }

  function start(): void {
    connection?.stop();
    view = INITIAL_VIEW;
    // http → ws, https → wss, même origine que la page.
    const url = `${window.location.origin.replace(/^http/, 'ws')}/api/games/${encodeURIComponent(game.slug)}/ws`;
    connection = new RoomConnection({
      url,
      createSocket: (u) => new WebSocket(u) as never,
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (h) => {
        clearTimeout(h as ReturnType<typeof setTimeout>);
      },
      now: () => Date.now(),
      onMessage,
      onStatus: (status) => {
        view = withConnection(view, status);
        // Une réponse perdue : on ne reste jamais bloqué en « envoi ».
        if (status !== 'online') {
          placing = false;
          cashing = false;
        }
      },
    });
    connection.start();
  }

  onMount(() => {
    reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    start();
    clock = setInterval(
      () => {
        nowMs = connection?.serverNow() ?? Date.now();
      },
      reducedMotion ? 250 : 50,
    );
    return () => {
      connection?.stop();
      if (clock !== null) clearInterval(clock);
    };
  });

  // Solde : relu par `GET /api/wallet` à l'ouverture et après chaque règlement (jamais porté par un message).
  function refreshBalance(): void {
    void fetchWallet()
      .then((w) => {
        balance = w.available;
      })
      .catch(() => undefined);
  }
  $effect(() => {
    const tickSeen = view.walletTick; // dépendance de l'effet : chaque règlement relit le solde
    untrack(() => {
      if (tickSeen >= 0) refreshBalance();
    });
  });

  // Annonce vocale : à chaque CHANGEMENT d'écran, jamais à chaque valeur du multiplicateur.
  $effect(() => {
    const s = screen;
    untrack(() => {
      announcement =
        s === 'betting'
          ? fr.envol.liveAnnounce.betting
          : s === 'placed'
            ? fr.envol.liveAnnounce.placed
            : s === 'flying'
              ? fr.envol.liveAnnounce.flying
              : s === 'cashed'
                ? fr.envol.liveAnnounce.cashed
                : s === 'crashed'
                  ? fr.envol.liveAnnounce.crashed
                  : '';
      void tick().then(() => {
        if (s === 'flying' && cashButton) cashButton.focus();
        else heading?.focus();
      });
    });
  });

  // --- Actions --------------------------------------------------------------------------------------------

  function place(event: SubmitEvent): void {
    event.preventDefault();
    touched = true;
    if (!canPlace || stake === null) return;
    const message: ClientMessage = {
      v: 1,
      t: 'place_bet',
      clientRef: crypto.randomUUID(),
      stake,
      ...(autoText.trim() !== '' && autoM100 !== null ? { autoCashoutM100: autoM100 } : {}),
    };
    view = { ...view, betError: null };
    placing = send(message);
  }

  function cashOut(): void {
    const bet = view.myBet;
    if (!bet || !online || cashing || m100Now <= MIN_M100) return;
    view = { ...view, cashoutError: null };
    cashing = send({ v: 1, t: 'cash_out', betId: bet.id });
  }

  function pillClass(m100: number): string {
    return m100 < 200 ? 'low' : m100 >= 1000 ? 'high' : 'mid';
  }

  const betMessage = $derived(view.betError ? fr.envol.errors[view.betError] : null);
  const cashMessage = $derived(view.cashoutError ? fr.envol.errors[view.cashoutError] : null);
</script>

<div class="room">
  <p class="sr-only" aria-live="polite">{announcement}</p>

  {#if view.connection === 'reconnecting'}
    <p class="banner vb-notice" role="status">{fr.envol.reconnecting}</p>
  {/if}

  <p class="balance vb-muted">
    {fr.envol.balance} : <strong>{balance === null ? '…' : formatXof(balance)}</strong>
  </p>

  {#if screen === 'connecting'}
    <p class="vb-muted" role="status">{fr.envol.connecting}</p>
  {:else if screen === 'failed'}
    <section class="vb-notice" role="alert">
      <h2 bind:this={heading} tabindex="-1">
        {view.connection === 'replaced' ? fr.envol.replaced : fr.envol.connectFailed}
      </h2>
      <button type="button" class="vb-btn vb-btn--primary" onclick={start}>
        {view.connection === 'replaced' ? fr.envol.resume : fr.common.retry}
      </button>
    </section>
  {:else if screen === 'maintenance'}
    <section class="vb-notice" role="status">
      <h2 bind:this={heading} tabindex="-1">{fr.envol.maintenanceTitle}</h2>
      <p>{fr.envol.maintenanceText}</p>
    </section>
  {:else if screen === 'waiting'}
    <section class="vb-notice" role="status">
      <h2 bind:this={heading} tabindex="-1">{fr.envol.waiting}</h2>
    </section>
  {:else}
    {#if round}
      <p class="vb-muted round">{fr.envol.round(round.nonce)}</p>
    {/if}

    {#if screen === 'betting'}
      <section class="panel vb-surface" aria-labelledby="state-title">
        <h2 id="state-title" bind:this={heading} tabindex="-1">{fr.envol.bettingTitle}</h2>
        <p class="countdown" aria-hidden="true">{fr.envol.countdown(countdown)}</p>
        <form onsubmit={place} novalidate>
          <label class="vb-label" for="stake">{fr.envol.stakeLabel}</label>
          <input
            id="stake"
            class="vb-input"
            inputmode="numeric"
            autocomplete="off"
            bind:value={stakeText}
            aria-invalid={touched && !stakeValid}
            aria-describedby="stake-help"
          />
          <p id="stake-help" class="vb-help" class:vb-error={touched && !stakeValid}>
            {#if limits && touched && !stakeValid}
              {stake === null
                ? fr.envol.stakeInvalid
                : fr.envol.stakeRange(formatXof(limits.minBet), formatXof(limits.maxBet))}
            {:else if limits}
              {fr.envol.stakeRange(formatXof(limits.minBet), formatXof(limits.maxBet))}
            {/if}
          </p>
          <div class="shortcuts">
            {#each shortcuts as value (value)}
              <button
                type="button"
                class="vb-btn vb-btn--ghost chip"
                onclick={() => {
                  stakeText = String(value);
                }}
              >
                {formatXof(value)}
              </button>
            {/each}
            {#if lastStake !== null && limits && lastStake >= limits.minBet && lastStake <= limits.maxBet && !shortcuts.includes(lastStake)}
              <button
                type="button"
                class="vb-btn vb-btn--ghost chip"
                onclick={() => {
                  stakeText = String(lastStake);
                }}
              >
                {formatXof(lastStake)}
              </button>
            {/if}
          </div>

          <label class="vb-label" for="auto">{fr.envol.autoLabel}</label>
          <input
            id="auto"
            class="vb-input"
            inputmode="decimal"
            autocomplete="off"
            placeholder="×"
            bind:value={autoText}
            aria-invalid={!autoValid}
            aria-describedby="auto-help"
          />
          <p id="auto-help" class="vb-help" class:vb-error={!autoValid}>
            {#if limits}
              {autoValid
                ? fr.envol.autoHelp(
                    formatM100(limits.minAutoCashoutM100),
                    formatM100(limits.capM100),
                  )
                : fr.envol.autoInvalid(
                    formatM100(limits.minAutoCashoutM100),
                    formatM100(limits.capM100),
                  )}
            {/if}
          </p>

          <p class="vb-help">{fr.envol.leaveWarning}</p>
          {#if betMessage}
            <p class="vb-error" role="alert">{betMessage}</p>
          {/if}
          <button type="submit" class="vb-btn vb-btn--primary wide" disabled={!canPlace}>
            {placing ? fr.envol.placing : fr.envol.place(stake === null ? '…' : formatXof(stake))}
          </button>
        </form>
        <p class="vb-muted">{fr.envol.betsCount(view.bets.count, formatXof(view.bets.total))}</p>
      </section>
    {:else if screen === 'placed'}
      <section class="panel vb-surface" aria-labelledby="state-title">
        <h2 id="state-title" bind:this={heading} tabindex="-1">{fr.envol.placedTitle}</h2>
        {#if view.myBet}
          <p>{fr.envol.placed(formatXof(view.myBet.stake))}</p>
          {#if view.myBet.autoCashoutM100 !== null}
            <p class="vb-muted">{fr.envol.placedAuto(formatM100(view.myBet.autoCashoutM100))}</p>
          {/if}
        {/if}
        <p class="countdown">{fr.envol.waitingStart} {fr.envol.countdown(countdown)}</p>
        <p class="vb-help">{fr.envol.leaveWarning}</p>
        <p class="vb-muted">{fr.envol.betsCount(view.bets.count, formatXof(view.bets.total))}</p>
      </section>
    {:else if screen === 'flying'}
      <section class="panel vb-surface" aria-labelledby="state-title">
        <h2 id="state-title" bind:this={heading} tabindex="-1">{fr.envol.flyingTitle}</h2>
        <p class="multiplier" aria-hidden="true">×{formatM100(shownM100)}</p>
        {#if view.myBet?.status === 'PLACED'}
          {#if view.myBet.autoCashoutM100 !== null}
            <p class="vb-muted">{fr.envol.placedAuto(formatM100(view.myBet.autoCashoutM100))}</p>
          {/if}
          {#if cashMessage}
            <p class="vb-error" role="alert">{cashMessage}</p>
          {/if}
          <button
            bind:this={cashButton}
            type="button"
            class="vb-btn vb-btn--primary cash"
            disabled={!online || cashing || m100Now <= MIN_M100}
            onclick={cashOut}
          >
            {cashing
              ? fr.envol.cashing
              : fr.envol.cashOut(formatM100(m100Now), formatXof(cashGain))}
          </button>
          <p class="vb-help">{fr.envol.helpLatency}</p>
        {:else}
          <p class="vb-muted">{fr.envol.notPlaying}</p>
        {/if}
      </section>
    {:else if screen === 'cashed'}
      <section class="panel vb-surface" aria-labelledby="state-title">
        <h2 id="state-title" bind:this={heading} tabindex="-1">{fr.envol.cashedTitle}</h2>
        {#if view.myBet?.cashedM100 != null && view.myBet.payout != null}
          <p class="result">
            {fr.envol.cashed(formatM100(view.myBet.cashedM100), formatXof(view.myBet.payout))}
          </p>
        {/if}
        {#if round?.phase === 'ENDED' && round.resultM100 !== null}
          <p class="vb-muted">{fr.envol.crashed(formatM100(round.resultM100))}</p>
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() + identifiant de manche fourni par le serveur -->
          <a class="vb-btn vb-btn--ghost" href={`${resolve('/verifier')}?round=${round.id}`}>
            {fr.envol.verify}
          </a>
        {:else}
          <p class="multiplier" aria-hidden="true">×{formatM100(shownM100)}</p>
        {/if}
      </section>
    {:else}
      <section class="panel vb-surface" aria-labelledby="state-title">
        <h2 id="state-title" bind:this={heading} tabindex="-1">{fr.envol.crashedTitle}</h2>
        {#if round?.resultM100 != null}
          <p class="multiplier">×{formatM100(round.resultM100)}</p>
          <p class="result">{fr.envol.crashed(formatM100(round.resultM100))}</p>
        {/if}
        {#if view.myBet && gainLost}
          <p class="result vb-error">{fr.envol.lost(formatXof(view.myBet.stake))}</p>
        {/if}
        {#if round}
          <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() + identifiant de manche fourni par le serveur -->
          <a class="vb-btn vb-btn--ghost" href={`${resolve('/verifier')}?round=${round.id}`}>
            {fr.envol.verify}
          </a>
        {/if}
      </section>
    {/if}

    <section aria-labelledby="history-title">
      <h2 id="history-title" class="small">{fr.envol.historyTitle}</h2>
      <ul class="history">
        {#each view.history as item (item.id)}
          <li class={pillClass(item.resultM100)}>
            <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- resolve() + identifiant de manche fourni par le serveur -->
            <a href={`${resolve('/verifier')}?round=${item.id}`}>
              {fr.envol.historyItem(formatM100(item.resultM100))}
            </a>
          </li>
        {/each}
      </ul>
    </section>
  {/if}
</div>

<style>
  .room {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .banner {
    margin: 0;
  }
  .balance,
  .round {
    margin: 0;
  }
  .panel {
    border-radius: 12px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .panel h2,
  .vb-notice h2 {
    margin: 0;
    font-size: 1.25rem;
  }
  h2.small {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  .panel p {
    margin: 0;
  }
  .countdown {
    font-variant-numeric: tabular-nums;
  }
  .multiplier {
    font-size: clamp(3rem, 18vw, 5rem);
    font-weight: 800;
    line-height: 1.05;
    font-variant-numeric: tabular-nums;
    text-align: center;
  }
  .result {
    font-size: 1.25rem;
    font-weight: 700;
  }
  .shortcuts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin: 4px 0 12px;
  }
  .chip {
    min-height: 44px;
    padding: 0 14px;
  }
  .wide,
  .cash {
    width: 100%;
    min-height: 56px;
    font-size: 1.125rem;
  }
  .cash {
    min-height: 88px;
    font-size: 1.375rem;
  }
  a.vb-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    align-self: flex-start;
  }
  .history {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .history li {
    border: 1.5px solid var(--vb-field);
    border-radius: 999px;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    font-variant-numeric: tabular-nums;
  }
  .history a {
    padding: 0 12px;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
    color: var(--vb-text);
    text-decoration: none;
    font-weight: 600;
  }
  /* Couleur ET valeur : la couleur ne porte jamais seule l'information. */
  .history li.low {
    border-color: var(--vb-danger);
  }
  .history li.high {
    border-color: var(--vb-accent);
    box-shadow: inset 0 0 0 1px var(--vb-accent);
  }
</style>
