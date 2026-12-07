<script lang="ts">
  import type { DepositNetworkOption } from '@vinbet/shared/schemas';
  import { fr } from '#lib/i18n/fr.ts';

  /**
   * Choix de l'opérateur (doc 11 § 3) : groupe de boutons radio, nom de l'opérateur tel que fourni par
   * l'API. Jamais déduit du numéro saisi.
   */
  let {
    networks,
    value = $bindable(null),
  }: { networks: readonly DepositNetworkOption[]; value: string | null } = $props();
</script>

<fieldset class="group">
  <legend class="vb-label">{fr.depot.networkLegend}</legend>
  <div class="options">
    {#each networks as network (network.code)}
      <label class="option" class:selected={value === network.code}>
        <input type="radio" name="deposit-network" value={network.code} bind:group={value} />
        <span>{network.name}</span>
      </label>
    {/each}
  </div>
</fieldset>

<style>
  .group {
    border: 0;
    padding: 0;
    margin: 0;
    min-width: 0;
  }
  .options {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .option {
    display: flex;
    align-items: center;
    gap: 12px;
    min-height: 48px;
    padding: 0 14px;
    border: 1.5px solid var(--vb-field);
    border-radius: 12px;
    background: var(--vb-surface);
    cursor: pointer;
  }
  .option.selected {
    border: 2px solid var(--vb-text);
    font-weight: 700;
  }
  .option:focus-within {
    outline: 3px solid var(--vb-focus);
    outline-offset: 2px;
  }
  input {
    width: 20px;
    height: 20px;
    margin: 0;
    accent-color: var(--vb-text);
  }
</style>
