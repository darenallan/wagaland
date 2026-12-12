<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as v from 'valibot';
  import { formatXof } from '@vinbet/shared/money';
  import { DiceRules, type Game } from '@vinbet/shared/schemas';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { InstantController, resultText } from './controller.svelte.ts';
  import FairnessPanel from './FairnessPanel.svelte';
  import RecentBets from './RecentBets.svelte';
  import ResultBanner from './ResultBanner.svelte';
  import StakeField from './StakeField.svelte';

  /** Moteur `dice` : deux dés contre deux dés. Les valeurs affichées sont celles du serveur. */
  let { game }: { game: Game } = $props();

  const ROLL_MS = 1500;
  const ctrl = new InstantController(
    untrack(() => game.slug),
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );

  onMount(() => {
    const abort = new AbortController();
    void ctrl.init(abort.signal);
    return () => {
      abort.abort();
      ctrl.dispose();
    };
  });

  const parsed = $derived(v.safeParse(DiceRules, ctrl.rules?.rules));

  function pair(value: unknown): [number, number] | null {
    return Array.isArray(value) &&
      value.length === 2 &&
      typeof value[0] === 'number' &&
      typeof value[1] === 'number'
      ? [value[0], value[1]]
      : null;
  }
  const player = $derived(ctrl.bet ? pair(ctrl.bet.result.player) : null);
  const bank = $derived(ctrl.bet ? pair(ctrl.bet.result.bank) : null);
  const outcome = $derived(
    ctrl.bet && typeof ctrl.bet.result.outcome === 'string' ? ctrl.bet.result.outcome : null,
  );

  // Pendant l'animation, des valeurs de passage (affichage seul) ; les vraies valeurs apparaissent à la fin.
  let scramble = $state<number[]>([1, 1, 1, 1]);
  $effect(() => {
    if (ctrl.phase !== 'animating' && ctrl.phase !== 'sending') return;
    if (ctrl.reducedMotion) return;
    const timer = setInterval(() => {
      scramble = Array.from({ length: 4 }, () => 1 + Math.floor(Math.random() * 6));
    }, 90);
    return () => {
      clearInterval(timer);
    };
  });

  const showing = $derived(ctrl.phase === 'result' && player && bank);
  const faces = $derived(
    showing && player && bank ? [player[0], player[1], bank[0], bank[1]] : scramble,
  );
  const labels: Record<string, string> = fr.dice.outcome;
  const announce = $derived(
    ctrl.phase === 'sending' || ctrl.phase === 'animating'
      ? fr.dice.rolling
      : ctrl.phase === 'result' && ctrl.bet && player && bank
        ? `${fr.dice.you} : ${fr.dice.pair(player[0], player[1])}, ${fr.dice.total(player[0] + player[1])}. ${fr.dice.bank} : ${fr.dice.pair(bank[0], bank[1])}, ${fr.dice.total(bank[0] + bank[1])}. ${outcome ? (labels[outcome] ?? '') : ''}. ${resultText(ctrl.bet)}`
        : '',
  );

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    void ctrl.play({}, ROLL_MS);
  }
</script>

<div class="game">
  <p class="vb-muted balance">
    {fr.instant.balance} : <strong>{ctrl.balance === null ? '…' : formatXof(ctrl.balance)}</strong>
  </p>

  {#if ctrl.loadFailed}
    <p class="vb-error" role="alert">{fr.instant.loadError}</p>
  {:else if ctrl.rules === null || !parsed.success}
    <p class="vb-muted" role="status">{fr.instant.loading}</p>
  {:else}
    <p class="vb-muted">
      {fr.dice.rule(formatM100(parsed.output.winM100), formatM100(parsed.output.tieM100))}
    </p>
    <p class="sr-only" aria-live="polite">{announce}</p>

    <div class="table" aria-hidden="true">
      {#each [{ title: fr.dice.you, from: 0 }, { title: fr.dice.bank, from: 2 }] as side (side.title)}
        <div class="side">
          <p class="who">{side.title}</p>
          <div class="dice">
            <span class="die" class:rolling={!showing && ctrl.busy}>{faces[side.from]}</span>
            <span class="die" class:rolling={!showing && ctrl.busy}>{faces[side.from + 1]}</span>
          </div>
          {#if showing}
            <p class="sum">
              {fr.dice.total((faces[side.from] ?? 0) + (faces[side.from + 1] ?? 0))}
            </p>
          {/if}
        </div>
      {/each}
    </div>
    {#if showing && outcome}
      <p class="outcome" aria-hidden="true">{labels[outcome] ?? ''}</p>
    {/if}

    <form onsubmit={submit} novalidate>
      <StakeField {ctrl} disabled={ctrl.busy} />
      {#if ctrl.error}<p class="vb-error" role="alert">{ctrl.error}</p>{/if}
      {#if ctrl.phase === 'animating'}
        <button type="button" class="vb-btn vb-btn--ghost wide" onclick={() => ctrl.skip()}>
          {fr.instant.skip}
        </button>
      {:else if ctrl.phase !== 'result'}
        <button
          type="submit"
          class="vb-btn vb-btn--primary wide"
          disabled={ctrl.busy || !ctrl.stakeValid}
        >
          {ctrl.phase === 'sending'
            ? fr.instant.sending
            : fr.dice.play(ctrl.stake === null ? '…' : formatXof(ctrl.stake))}
        </button>
      {/if}
    </form>

    <ResultBanner {ctrl} onAgain={() => ctrl.reset()} />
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
  .table {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 12px;
  }
  .side {
    border: 1.5px solid var(--vb-border);
    border-radius: 12px;
    padding: 12px;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 8px;
  }
  .who {
    font-weight: 700;
  }
  .dice {
    display: flex;
    gap: 10px;
  }
  .die {
    width: 52px;
    height: 52px;
    border-radius: 10px;
    border: 2px solid var(--vb-text);
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 1.75rem;
    font-weight: 800;
    font-variant-numeric: tabular-nums;
  }
  .die.rolling {
    animation: shake 0.18s linear infinite;
  }
  @keyframes shake {
    0% {
      transform: rotate(-6deg);
    }
    50% {
      transform: rotate(6deg);
    }
    100% {
      transform: rotate(-6deg);
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .die.rolling {
      animation: none;
    }
  }
  .sum {
    font-variant-numeric: tabular-nums;
  }
  .outcome {
    text-align: center;
    font-size: 1.25rem;
    font-weight: 700;
  }
  .wide {
    width: 100%;
    min-height: 56px;
    font-size: 1.125rem;
  }
</style>
