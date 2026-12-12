<script lang="ts">
  import { formatXof } from '@vinbet/shared/money';
  import { fr } from '#lib/i18n/fr.ts';
  import type { InstantController } from './controller.svelte.ts';

  /** Champ de mise commun : bornes EFFECTIVES fournies par le serveur (`rules.limits`), aucune règle ici. */
  let {
    ctrl,
    maxBet = null,
    disabled = false,
  }: { ctrl: InstantController; maxBet?: number | null; disabled?: boolean } = $props();

  const limits = $derived(
    ctrl.limits ? { min: ctrl.limits.minBet, max: maxBet ?? ctrl.limits.maxBet } : null,
  );
  const valid = $derived(
    ctrl.stake !== null && limits !== null && ctrl.stake >= limits.min && ctrl.stake <= limits.max,
  );
  const shortcuts = $derived(
    limits ? ctrl.shortcuts.filter((v) => v >= limits.min && v <= limits.max) : [],
  );
  const id = $props.id();
</script>

<div class="stake">
  <label class="vb-label" for={`${id}-stake`}>{fr.instant.stakeLabel}</label>
  <input
    id={`${id}-stake`}
    class="vb-input"
    inputmode="numeric"
    autocomplete="off"
    bind:value={ctrl.stakeText}
    {disabled}
    aria-invalid={ctrl.touched && !valid}
    aria-describedby={`${id}-help`}
  />
  <p id={`${id}-help`} class="vb-help" class:vb-error={ctrl.touched && !valid}>
    {#if limits && ctrl.touched && !valid}
      {ctrl.stake === null
        ? fr.instant.stakeInvalid
        : fr.instant.stakeRange(formatXof(limits.min), formatXof(limits.max))}
    {:else if limits}
      {fr.instant.stakeRange(formatXof(limits.min), formatXof(limits.max))}
    {/if}
  </p>
  <div class="shortcuts">
    {#each shortcuts as value (value)}
      <button
        type="button"
        class="vb-btn vb-btn--ghost chip"
        {disabled}
        onclick={() => {
          ctrl.stakeText = String(value);
        }}
      >
        {formatXof(value)}
      </button>
    {/each}
    {#if ctrl.lastStake !== null && limits && ctrl.lastStake >= limits.min && ctrl.lastStake <= limits.max && !shortcuts.includes(ctrl.lastStake)}
      <button
        type="button"
        class="vb-btn vb-btn--ghost chip"
        {disabled}
        onclick={() => {
          ctrl.stakeText = String(ctrl.lastStake);
        }}
      >
        {formatXof(ctrl.lastStake)}
      </button>
    {/if}
  </div>
</div>

<style>
  .stake {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .stake p {
    margin: 0;
  }
  .shortcuts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .chip {
    min-height: 44px;
    padding: 0 14px;
  }
</style>
