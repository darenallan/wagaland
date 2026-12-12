<script lang="ts">
  import { formatXof } from '@vinbet/shared/money';
  import { amountProblem, shortcutsFor } from '#lib/deposit/amount.ts';
  import { fr } from '#lib/i18n/fr.ts';

  /**
   * Montant d'un dépôt (doc 11 § 3) : champ numérique, raccourcis filtrés par la plage du réseau choisi,
   * erreur de plage sous le champ, sans appel réseau. Les bornes viennent de l'API (`min`, `max`).
   */
  let {
    value = $bindable(''),
    min,
    max,
    touched = false,
    shortcutValues,
    fullAmount = null,
    fullLabel = '',
  }: {
    value: string;
    min: number;
    max: number;
    touched?: boolean;
    /** Raccourcis propres à l'écran (retrait) ; par défaut ceux du dépôt. */
    shortcutValues?: readonly number[];
    /** Raccourci « tout le solde » (retrait), affiché seulement s'il est dans la plage. */
    fullAmount?: number | null;
    fullLabel?: string;
  } = $props();

  const problem = $derived(amountProblem(value, min, max));
  // Le message « vide » n'apparaît qu'après une première tentative : pas d'erreur sur un champ intact.
  const message = $derived(
    problem === 'invalid'
      ? fr.depot.amountInvalid
      : problem === 'out_of_range'
        ? fr.depot.amountRange(formatXof(min), formatXof(max))
        : problem === 'empty' && touched
          ? fr.depot.amountEmpty
          : null,
  );
  const shortcuts = $derived(
    shortcutValues ? shortcutValues.filter((v) => v >= min && v <= max) : shortcutsFor(min, max),
  );
  const showFull = $derived(
    fullAmount !== null &&
      fullAmount >= min &&
      fullAmount <= max &&
      !shortcuts.includes(fullAmount),
  );
</script>

<div class="field">
  <label class="vb-label" for="deposit-amount">{fr.depot.amountLabel}</label>
  <input
    id="deposit-amount"
    class="vb-input amount"
    type="text"
    inputmode="numeric"
    autocomplete="off"
    maxlength="12"
    bind:value
    aria-invalid={message !== null}
    aria-describedby="deposit-amount-help{message ? ' deposit-amount-error' : ''}"
  />
  <p id="deposit-amount-help" class="vb-help">
    {fr.depot.amountHelp(formatXof(min), formatXof(max))}
  </p>
  {#if message}
    <p id="deposit-amount-error" class="vb-error" role="alert">{message}</p>
  {/if}
  {#if shortcuts.length > 0 || showFull}
    <div class="shortcuts" role="group" aria-label={fr.depot.amountShortcuts}>
      {#each shortcuts as shortcut (shortcut)}
        <button
          type="button"
          class="vb-btn vb-btn--ghost chip"
          onclick={() => {
            value = String(shortcut);
          }}
        >
          {formatXof(shortcut)}
        </button>
      {/each}
      {#if showFull && fullAmount !== null}
        <button
          type="button"
          class="vb-btn vb-btn--ghost chip"
          onclick={() => {
            value = String(fullAmount);
          }}
        >
          {fullLabel}
        </button>
      {/if}
    </div>
  {/if}
</div>

<style>
  .field p {
    margin: 0;
  }
  .amount {
    font-variant-numeric: tabular-nums;
  }
  .shortcuts {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .chip {
    min-height: 44px;
    padding: 0 14px;
    font-variant-numeric: tabular-nums;
  }
</style>
