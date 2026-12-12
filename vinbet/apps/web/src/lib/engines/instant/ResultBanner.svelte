<script lang="ts">
  import { fr } from '#lib/i18n/fr.ts';
  import { resultText, type InstantController } from './controller.svelte.ts';

  /** Résultat d'un pari terminé : texte clair, jamais la couleur seule (le signe + / − est dans le texte). */
  let { ctrl, onAgain }: { ctrl: InstantController; onAgain: () => void } = $props();
  const bet = $derived(ctrl.bet);
  const net = $derived(bet?.status === 'WON' ? (bet.payout ?? 0) - bet.stake : 0);
  let heading: HTMLParagraphElement | undefined = $state();

  $effect(() => {
    if (ctrl.phase === 'result') heading?.focus();
  });
</script>

{#if bet && ctrl.phase === 'result'}
  <div class="vb-notice banner" role="status">
    <p
      bind:this={heading}
      tabindex="-1"
      class="headline"
      class:vb-error={bet.status === 'LOST' || net < 0}
    >
      {resultText(bet)}
    </p>
    <button type="button" class="vb-btn vb-btn--primary" onclick={onAgain}>
      {fr.instant.playAgain}
    </button>
  </div>
{/if}

<style>
  .banner {
    display: flex;
    flex-direction: column;
    gap: 10px;
    align-items: stretch;
  }
  .headline {
    margin: 0;
    font-size: 1.25rem;
    font-weight: 700;
  }
</style>
