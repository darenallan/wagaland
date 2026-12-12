<script lang="ts">
  import { fr } from '#lib/i18n/fr.ts';
  import { onMount } from 'svelte';

  /**
   * Chargement, vide ou erreur (doc 11 § 3). L'erreur reçoit le focus (annonce par lecteur d'écran)
   * et propose « Réessayer ».
   */
  let {
    kind,
    message,
    onRetry,
  }: { kind: 'loading' | 'empty' | 'error'; message: string; onRetry?: () => void } = $props();

  let panel: HTMLDivElement | undefined = $state();
  onMount(() => {
    if (kind === 'error') panel?.focus();
  });
</script>

<div bind:this={panel} class="panel" role={kind === 'error' ? 'alert' : 'status'} tabindex="-1">
  <p class:vb-error={kind === 'error'} class:vb-muted={kind !== 'error'}>{message}</p>
  {#if kind === 'error' && onRetry}
    <button type="button" class="vb-btn vb-btn--ghost" onclick={onRetry}>{fr.common.retry}</button>
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 12px;
    padding: 16px 0;
  }
  p {
    margin: 0;
  }
</style>
