<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import * as v from 'valibot';
  import { formatXof } from '@vinbet/shared/money';
  import { WheelRules, type Game } from '@vinbet/shared/schemas';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { InstantController, resultText } from './controller.svelte.ts';
  import FairnessPanel from './FairnessPanel.svelte';
  import RecentBets from './RecentBets.svelte';
  import ResultBanner from './ResultBanner.svelte';
  import StakeField from './StakeField.svelte';

  /**
   * Moteur `wheel` : la roue est dessinée à partir de `rules.segments` (aucun segment ni nombre de segments
   * n'est écrit ici). La rotation est décorative : elle s'arrête sur le segment annoncé par le serveur.
   */
  let { game }: { game: Game } = $props();

  const SPIN_MS = 4000;
  const R = 96;
  const ctrl = new InstantController(
    untrack(() => game.slug),
    typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  let rotation = $state(0);

  onMount(() => {
    const abort = new AbortController();
    void ctrl.init(abort.signal);
    return () => {
      abort.abort();
      ctrl.dispose();
    };
  });

  const parsed = $derived(v.safeParse(WheelRules, ctrl.rules?.rules));
  const segments = $derived(parsed.success ? parsed.output.segments : []);
  const step = $derived(segments.length > 0 ? 360 / segments.length : 0);
  const landedIndex = $derived(
    ctrl.bet && typeof ctrl.bet.result.index === 'number' ? ctrl.bet.result.index : null,
  );

  function point(angleDeg: number, radius: number): string {
    const a = (angleDeg * Math.PI) / 180;
    return `${(100 + radius * Math.sin(a)).toFixed(2)} ${(100 - radius * Math.cos(a)).toFixed(2)}`;
  }
  function slice(i: number): string {
    return `M100 100 L${point(i * step, R)} A${R} ${R} 0 0 1 ${point((i + 1) * step, R)} Z`;
  }
  function tier(m100: number): string {
    return m100 === 0
      ? 'zero'
      : m100 < 100
        ? 'half'
        : m100 === 100
          ? 'one'
          : m100 < 500
            ? 'win'
            : 'big';
  }

  // Le segment gagnant vient sous le repère (en haut) ; tours supplémentaires purement décoratifs.
  $effect(() => {
    if (ctrl.phase !== 'animating' || landedIndex === null) return;
    untrack(() => {
      const center = (landedIndex + 0.5) * step;
      const base = Math.ceil(rotation / 360) * 360;
      rotation = ctrl.reducedMotion ? base + 360 - center : base + 360 * 5 + (360 - center);
    });
  });

  const landedM100 = $derived(
    landedIndex !== null ? (segments[landedIndex] ?? 0) : (ctrl.bet?.m100 ?? null),
  );
  const announce = $derived(
    ctrl.phase === 'sending' || ctrl.phase === 'animating'
      ? fr.wheel.spinning
      : ctrl.phase === 'result' && ctrl.bet && landedM100 !== null
        ? `${fr.wheel.landed(formatM100(landedM100))} ${resultText(ctrl.bet)}`
        : '',
  );

  function submit(event: SubmitEvent): void {
    event.preventDefault();
    void ctrl.play({}, SPIN_MS);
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
    <p class="vb-muted">{fr.wheel.rule}</p>
    <p class="sr-only" aria-live="polite">{announce}</p>

    <div class="stage" role="img" aria-label={fr.wheel.wheelLabel}>
      <svg viewBox="0 0 200 200" class="wheel">
        <g
          style:transform={`rotate(${rotation}deg)`}
          style:transform-origin="100px 100px"
          style:transition={ctrl.phase === 'animating' && !ctrl.reducedMotion
            ? `transform ${SPIN_MS}ms cubic-bezier(0.1, 0.7, 0.1, 1)`
            : 'none'}
        >
          {#each segments as m100, i (i)}
            <path
              d={slice(i)}
              class={tier(m100)}
              class:landed={ctrl.phase === 'result' && landedIndex === i}
            />
            {#if m100 >= 150}
              <text
                x="100"
                y="24"
                class={`lbl ${tier(m100)}`}
                transform={`rotate(${(i + 0.5) * step} 100 100)`}
                text-anchor="middle"
              >
                ×{formatM100(m100)}
              </text>
            {/if}
          {/each}
        </g>
        <polygon points="92,2 108,2 100,18" class="pointer" />
      </svg>
    </div>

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
            : fr.wheel.play(ctrl.stake === null ? '…' : formatXof(ctrl.stake))}
        </button>
      {/if}
    </form>

    <ResultBanner {ctrl} onAgain={() => ctrl.reset()} />

    <section aria-labelledby="wheel-table-title" class="paytable">
      <h2 id="wheel-table-title">{fr.wheel.tableTitle}</h2>
      <table>
        <thead>
          <tr>
            <th scope="col">{fr.wheel.colMultiplier}</th>
            <th scope="col">{fr.wheel.colSegments}</th>
            <th scope="col">{fr.wheel.colChance}</th>
          </tr>
        </thead>
        <tbody>
          {#each parsed.output.table as row (row.m100)}
            <tr>
              <th scope="row">×{formatM100(row.m100)}</th>
              <td>{row.count}</td>
              <td>
                {(row.probabilityBp / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 })} %
              </td>
            </tr>
          {/each}
        </tbody>
      </table>
    </section>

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
  }
  .wheel {
    width: min(100%, 320px);
    height: auto;
  }
  path {
    stroke: var(--vb-bg);
    stroke-width: 0.6;
  }
  .zero {
    fill: var(--vb-field);
  }
  .half {
    fill: color-mix(in srgb, var(--vb-accent) 30%, var(--vb-surface));
  }
  .one {
    fill: color-mix(in srgb, var(--vb-accent) 55%, var(--vb-surface));
  }
  .win {
    fill: var(--vb-accent);
  }
  .big {
    fill: var(--vb-text);
  }
  path.landed {
    stroke: var(--vb-focus);
    stroke-width: 2.5;
  }
  .lbl {
    font-size: 6px;
    font-weight: 800;
    font-family: inherit;
  }
  .lbl.win {
    fill: var(--vb-on-accent);
  }
  .lbl.big {
    fill: var(--vb-bg);
  }
  .pointer {
    fill: var(--vb-danger);
    stroke: var(--vb-bg);
    stroke-width: 1;
  }
  .paytable h2 {
    margin: 0 0 8px;
    font-size: 1rem;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
  }
  th,
  td {
    text-align: left;
    padding: 6px 8px;
    border-bottom: 1px solid var(--vb-border);
  }
  .wide {
    width: 100%;
    min-height: 56px;
    font-size: 1.125rem;
  }
</style>
