<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as v from 'valibot';
  import { formatXof } from '@vinbet/shared/money';
  import { MinesRules, type Bet, type Game, type OpenBet } from '@vinbet/shared/schemas';
  import { ApiClientError } from '#lib/api/client.ts';
  import { cashOutBet, fetchOpenBet, revealCell } from '#lib/api/instant.ts';
  import { formatWait } from '#lib/format/duration.ts';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { errorMessage, InstantController, resultText } from './controller.svelte.ts';
  import FairnessPanel from './FairnessPanel.svelte';
  import RecentBets from './RecentBets.svelte';
  import ResultBanner from './ResultBanner.svelte';
  import StakeField from './StakeField.svelte';

  /**
   * Moteur `mines` : grille de cases (trésor ou piège). La disposition des pièges n'existe pas côté navigateur
   * tant que la partie est ouverte : chaque case est révélée par le serveur. Reprise après rechargement par
   * `GET …/bets/open`.
   */
  let { game }: { game: Game } = $props();

  const ctrl = new InstantController(
    untrack(() => game.slug),
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  let open = $state<OpenBet | null>(null);
  let final = $state<Bet | null>(null);
  let minesChoice = $state<number | null>(null);
  let working = $state<'reveal' | 'cashout' | null>(null);
  let resumed = $state(false);
  let announcement = $state('');
  let gridError = $state<string | null>(null);

  onMount(() => {
    const abort = new AbortController();
    void (async () => {
      await ctrl.init(abort.signal);
      try {
        const res = await fetchOpenBet(game.slug, abort.signal);
        if (res.bet) {
          open = res.bet;
          minesChoice = res.bet.params.mines;
          resumed = true;
        }
      } catch {
        // pas de partie reprise : l'écran de mise reste utilisable
      }
    })();
    return () => {
      abort.abort();
      ctrl.dispose();
    };
  });

  const parsed = $derived(v.safeParse(MinesRules, ctrl.rules?.rules));
  const rules = $derived(parsed.success ? parsed.output : null);
  const mines = $derived(minesChoice ?? rules?.defaultMines ?? 0);
  const cells = $derived(rules?.cells ?? 0);
  const columns = $derived(rules?.columns ?? 1);
  const maxBet = $derived(rules ? (rules.maxBet[String(mines)] ?? null) : null);
  const table = $derived(rules ? (rules.table[String(mines)] ?? []) : []);

  $effect(() => {
    ctrl.maxOverride = open ? null : maxBet;
  });

  const picks = $derived(open ? open.state.picks : final ? numbers(final.result.picks) : []);
  const minePositions = $derived(final ? numbers(final.result.mines) : []);
  const hitCell = $derived(final && typeof final.result.hit === 'number' ? final.result.hit : null);

  function numbers(value: unknown): number[] {
    return Array.isArray(value) ? value.filter((x): x is number => typeof x === 'number') : [];
  }

  type CellState = 'hidden' | 'safe' | 'mine' | 'hit';
  function stateOf(index: number): CellState {
    if (picks.includes(index)) return 'safe';
    if (hitCell === index) return 'hit';
    if (minePositions.includes(index)) return 'mine';
    return 'hidden';
  }
  function labelOf(index: number, state: CellState): string {
    const n = index + 1;
    return state === 'safe'
      ? fr.mines.cellSafe(n)
      : state === 'hit' || state === 'mine'
        ? fr.mines.cellMine(n)
        : fr.mines.cellHidden(n);
  }

  async function finish(bet: Bet, auto = false): Promise<void> {
    open = null;
    final = bet;
    ctrl.bet = bet;
    ctrl.phase = 'result';
    announcement = [
      bet.status === 'LOST' ? fr.mines.hit : '',
      auto ? fr.mines.autoCashed : '',
      resultText(bet),
    ]
      .filter((part) => part !== '')
      .join(' ');
    await ctrl.refreshAll();
  }

  async function start(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    final = null;
    gridError = null;
    const res = await ctrl.submit({ mines });
    if (res === null) return;
    ctrl.phase = 'idle';
    if (res.status === 'PLACED') {
      open = res;
      resumed = false;
      announcement = fr.mines.pickPrompt;
      await ctrl.refreshBalance();
    } else {
      await finish(res);
    }
  }

  async function reveal(index: number): Promise<void> {
    if (!open || working !== null || stateOf(index) !== 'hidden') return;
    working = 'reveal';
    gridError = null;
    try {
      const res = await revealCell(game.slug, open.id, index);
      if (res.status === 'PLACED') {
        open = res;
        announcement = fr.mines.cellSafe(index + 1);
      } else {
        await finish(res, res.status === 'WON');
      }
    } catch (err) {
      gridError = errorMessage(err);
      if (err instanceof ApiClientError && err.status === 409) await resync();
    } finally {
      working = null;
    }
  }

  async function cashOut(): Promise<void> {
    if (!open || working !== null || !open.state.canCashOut) return;
    working = 'cashout';
    gridError = null;
    try {
      await finish(await cashOutBet(game.slug, open.id));
    } catch (err) {
      gridError = errorMessage(err);
      if (err instanceof ApiClientError && err.status === 409) await resync();
    } finally {
      working = null;
    }
  }

  /** Partie terminée ailleurs (autre onglet, reprise automatique) : on relit l'état réel. */
  async function resync(): Promise<void> {
    try {
      open = (await fetchOpenBet(game.slug)).bet;
      if (open === null) await ctrl.refreshAll();
    } catch {
      // l'état affiché reste celui connu
    }
  }

  function again(): void {
    final = null;
    ctrl.reset();
    gridError = null;
  }
</script>

<div class="game">
  <p class="vb-muted balance">
    {fr.instant.balance} : <strong>{ctrl.balance === null ? '…' : formatXof(ctrl.balance)}</strong>
  </p>

  {#if ctrl.loadFailed}
    <p class="vb-error" role="alert">{fr.instant.loadError}</p>
  {:else if ctrl.rules === null || rules === null}
    <p class="vb-muted" role="status">{fr.instant.loading}</p>
  {:else}
    <p class="vb-muted">{fr.mines.rule}</p>
    <p class="sr-only" aria-live="polite">{announcement}</p>
    {#if resumed && open}<p class="vb-notice" role="status">{fr.mines.resumed}</p>{/if}

    {#if open ?? final}
      <div
        class="grid"
        role="group"
        aria-label={fr.mines.boardLabel}
        style:grid-template-columns={`repeat(${columns}, 1fr)`}
      >
        {#each Array.from({ length: cells }, (_, i) => i) as index (index)}
          {@const state = stateOf(index)}
          <button
            type="button"
            class={`cell ${state}`}
            aria-label={labelOf(index, state)}
            disabled={!open || working !== null || state !== 'hidden'}
            onclick={() => void reveal(index)}
          >
            {#if state === 'safe'}<span aria-hidden="true">
                ◆
              </span>{:else if state === 'hit' || state === 'mine'}<span aria-hidden="true">
                ✕
              </span>{/if}
          </button>
        {/each}
      </div>
      <p class="legend vb-muted" aria-hidden="true">
        ◆ {fr.mines.safeMark} · ✕ {fr.mines.mineMark}
      </p>
    {/if}

    {#if open}
      <section class="vb-surface panel">
        <p class="big">
          {fr.mines.current(
            formatM100(open.state.currentM100),
            formatXof(open.state.currentPayout),
          )}
        </p>
        <p class="vb-muted">
          {open.state.nextM100 === null
            ? fr.mines.nextNone
            : fr.mines.next(formatM100(open.state.nextM100))}
        </p>
        {#if gridError}<p class="vb-error" role="alert">{gridError}</p>{/if}
        <button
          type="button"
          class="vb-btn vb-btn--primary wide"
          disabled={!open.state.canCashOut || working !== null}
          onclick={() => void cashOut()}
        >
          {working === 'cashout'
            ? fr.mines.cashing
            : working === 'reveal'
              ? fr.mines.revealing
              : fr.mines.cashOut(formatXof(open.state.currentPayout))}
        </button>
      </section>
    {:else}
      {#if final}
        <ResultBanner {ctrl} onAgain={again} />
      {/if}
      {#if !final}
        <form onsubmit={start} novalidate>
          <fieldset class="choice" disabled={ctrl.busy}>
            <legend class="vb-label">{fr.mines.minesLabel}</legend>
            {#each rules.mineChoices as choice (choice)}
              <button
                type="button"
                class="vb-btn side"
                class:vb-btn--primary={mines === choice}
                class:vb-btn--ghost={mines !== choice}
                aria-pressed={mines === choice}
                onclick={() => {
                  minesChoice = choice;
                }}
              >
                {fr.mines.minesOption(choice)}
              </button>
            {/each}
          </fieldset>
          {#if maxBet !== null}<p class="vb-help">{fr.mines.maxBet(formatXof(maxBet))}</p>{/if}
          <StakeField {ctrl} {maxBet} disabled={ctrl.busy} />
          {#if ctrl.error}<p class="vb-error" role="alert">{ctrl.error}</p>{/if}
          <button
            type="submit"
            class="vb-btn vb-btn--primary wide"
            disabled={ctrl.busy || !ctrl.stakeValid}
          >
            {ctrl.phase === 'sending'
              ? fr.instant.sending
              : fr.mines.open(ctrl.stake === null ? '…' : formatXof(ctrl.stake))}
          </button>
        </form>
      {/if}
    {/if}

    <p class="vb-help">{fr.mines.ttl(formatWait(rules.openTtlMs / 1000))}</p>

    <details class="vb-surface paliers">
      <summary>{fr.mines.tableTitle} · {fr.mines.minesOption(mines)}</summary>
      <ul>
        {#each table as m100, i (i)}
          <li>{fr.mines.tableRow(i + 1, formatM100(m100))}</li>
        {/each}
      </ul>
    </details>

    <FairnessPanel {ctrl} />
    <RecentBets {ctrl} />
  {/if}
</div>

<style>
  .game {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .game p,
  form {
    margin: 0;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 14px;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
  .grid {
    display: grid;
    gap: 8px;
  }
  .cell {
    aspect-ratio: 1;
    min-height: 52px;
    border-radius: 10px;
    border: 2px solid var(--vb-border);
    background: var(--vb-field);
    color: var(--vb-text);
    font: inherit;
    font-size: 1.5rem;
    font-weight: 800;
    cursor: pointer;
  }
  .cell:disabled {
    cursor: default;
  }
  .cell.hidden:not(:disabled):hover {
    border-color: var(--vb-accent);
  }
  .cell.safe {
    background: var(--vb-accent);
    color: var(--vb-on-accent);
    border-color: var(--vb-cta-border);
  }
  .cell.mine {
    border-style: dashed;
    border-color: var(--vb-danger);
    color: var(--vb-danger);
  }
  .cell.hit {
    background: var(--vb-danger);
    color: var(--vb-bg);
    border-color: var(--vb-danger);
  }
  .legend {
    text-align: center;
  }
  .panel {
    border-radius: 12px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 10px;
  }
  .big {
    font-size: 1.25rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  .choice {
    display: flex;
    flex-wrap: wrap;
    gap: 10px;
    border: 0;
    padding: 0;
    margin: 0;
  }
  .choice legend {
    padding: 0;
    margin-bottom: 6px;
  }
  .side {
    flex: 1 1 70px;
    min-height: 52px;
    padding: 0 12px;
  }
  .wide {
    width: 100%;
    min-height: 56px;
    font-size: 1.125rem;
  }
  .paliers {
    border-radius: 12px;
    padding: 8px 16px;
  }
  summary {
    cursor: pointer;
    min-height: 44px;
    display: flex;
    align-items: center;
    font-weight: 700;
  }
  .paliers ul {
    margin: 0;
    padding-left: 20px;
    font-variant-numeric: tabular-nums;
  }
</style>
