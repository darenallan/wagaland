<script lang="ts">
  import { formatXof } from '@vinbet/shared/money';
  import type { Wallet } from '@vinbet/shared/schemas';
  import { fr } from '#lib/i18n/fr.ts';

  /** Bloc solde (doc 11 § 2 ter). Montants tels que le serveur les renvoie : aucun calcul côté client. */
  let { wallet, busy, onRefresh }: { wallet: Wallet; busy: boolean; onRefresh: () => void } =
    $props();
</script>

<section class="card vb-surface" aria-labelledby="balance-label">
  <p id="balance-label" class="label vb-muted">{fr.portefeuille.balanceLabel}</p>
  <!-- Région vivante : une actualisation du solde est annoncée. -->
  <p class="amount" aria-live="polite">{formatXof(wallet.available)}</p>
  {#if wallet.onHold > 0}
    <p class="hold vb-muted">{fr.portefeuille.onHold(formatXof(wallet.onHold))}</p>
  {/if}
  <button type="button" class="vb-btn vb-btn--ghost" disabled={busy} onclick={onRefresh}>
    {busy ? fr.portefeuille.refreshing : fr.portefeuille.refresh}
  </button>
</section>

<style>
  .card {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 6px;
    padding: 20px 16px;
    border-radius: 12px;
  }
  .label,
  .hold {
    margin: 0;
    font-size: 0.9375rem;
  }
  .amount {
    margin: 0 0 6px;
    font-size: 2rem;
    font-weight: 700;
    line-height: 1.15;
    font-variant-numeric: tabular-nums;
  }
</style>
