<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as v from 'valibot';
  import { formatXof } from '@vinbet/shared/money';
  import { CoinflipRules, type Game } from '@vinbet/shared/schemas';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { InstantController, resultText } from './controller.svelte.ts';
  import FairnessPanel from './FairnessPanel.svelte';
  import RecentBets from './RecentBets.svelte';
  import ResultBanner from './ResultBanner.svelte';
  import StakeField from './StakeField.svelte';

  /** Moteur `coinflip` : un tirage, deux issues. Aucune règle ici : le multiplicateur vient de `rules`. */
  let { game }: { game: Game } = $props();

  const FLIP_MS = 1200;
  const ctrl = new InstantController(
    untrack(() => game.slug),
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  let choice = $state<'pile' | 'face'>('pile');

  onMount(() => {
    const abort = new AbortController();
    void ctrl.init(abort.signal);
    return () => {
      abort.abort();
      ctrl.dispose();
    };
  });

  const parsed = $derived(v.safeParse(CoinflipRules, ctrl.rules?.rules));
  const winM100 = $derived(parsed.success ? parsed.output.winM100 : null);
  const landed = $derived(
    ctrl.bet && typeof ctrl.bet.result.side === 'string' ? ctrl.bet.result.side : null,
  );
  // Face « pile » visible à 0° (mod 360), face « face » à 180° ; tours supplémentaires purement décoratifs.
  const angle = $derived(
    ctrl.phase === 'animating' || ctrl.phase === 'result' ? (landed === 'face' ? 1980 : 1800) : 0,
  );
  const sideLabel = (side: string) => (side === 'face' ? fr.coinflip.face : fr.coinflip.pile);
  const announce = $derived(
    ctrl.phase === 'sending' || ctrl.phase === 'animating'
      ? fr.coinflip.flipping
      : ctrl.phase === 'result' && ctrl.bet && landed
        ? `${fr.coinflip.landed(sideLabel(landed))} ${resultText(ctrl.bet)}`
        : '',
  );

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    void ctrl.play({ side: choice }, FLIP_MS);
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
    <p class="vb-muted">{winM100 === null ? '' : fr.coinflip.rule(formatM100(winM100))}</p>
    <p class="sr-only" aria-live="polite">{announce}</p>

    <div class="stage" aria-hidden="true">
      <div
        class="coin"
        style:transform={`rotateY(${angle}deg)`}
        style:transition={ctrl.phase === 'animating' ? `transform ${FLIP_MS}ms ease-out` : 'none'}
      >
        <span class="face front">{fr.coinflip.pile}</span>
        <span class="face back">{fr.coinflip.face}</span>
      </div>
    </div>

    <form onsubmit={submit} novalidate>
      <fieldset class="choice" disabled={ctrl.busy}>
        <legend class="vb-label">{fr.coinflip.choose}</legend>
        {#each ['pile', 'face'] as const as side (side)}
          <button
            type="button"
            class="vb-btn side"
            class:vb-btn--primary={choice === side}
            class:vb-btn--ghost={choice !== side}
            aria-pressed={choice === side}
            onclick={() => {
              choice = side;
            }}
          >
            {sideLabel(side)}
          </button>
        {/each}
      </fieldset>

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
            : fr.coinflip.play(ctrl.stake === null ? '…' : formatXof(ctrl.stake))}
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
  .stage {
    display: flex;
    justify-content: center;
    perspective: 700px;
    padding: 8px 0;
  }
  .coin {
    position: relative;
    width: 128px;
    height: 128px;
    transform-style: preserve-3d;
  }
  .face {
    position: absolute;
    inset: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    font-weight: 800;
    font-size: 1.5rem;
    border: 4px solid var(--vb-cta-border);
    background: var(--vb-accent);
    color: var(--vb-on-accent);
    backface-visibility: hidden;
  }
  .back {
    transform: rotateY(180deg);
  }
  .choice {
    display: flex;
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
    flex: 1;
    min-height: 56px;
  }
  .wide {
    width: 100%;
    min-height: 56px;
    font-size: 1.125rem;
  }
</style>
