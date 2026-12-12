<script lang="ts">
  import { formatXof } from '@vinbet/shared/money';
  import type { WalletTransaction } from '@vinbet/shared/schemas';
  import {
    formatDateTime,
    formatSignedXof,
    kindLabel,
    transactionAriaLabel,
  } from '#lib/format/transaction.ts';
  import { fr } from '#lib/i18n/fr.ts';

  /** Liste des opérations, de la plus récente à la plus ancienne (doc 11 § 2 ter). */
  let { items }: { items: readonly WalletTransaction[] } = $props();
</script>

<ul class="list">
  {#each items as tx (tx.id)}
    <li class="row vb-surface" aria-label={transactionAriaLabel(tx)}>
      <div class="main" aria-hidden="true">
        <span class="kind">{kindLabel(tx.kind)}</span>
        <span class="date vb-muted">{formatDateTime(tx.createdAt)}</span>
      </div>
      <div class="side" aria-hidden="true">
        <!-- Le signe (+ / −) est dans le texte : jamais la couleur seule. -->
        <span class="amount">{formatSignedXof(tx.amount)}</span>
        <span class="balance vb-muted">
          {fr.portefeuille.balanceAfter(formatXof(tx.balanceAfter))}
        </span>
      </div>
    </li>
  {/each}
</ul>

<style>
  .list {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .row {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 12px;
    padding: 12px;
    border-radius: 12px;
  }
  .main,
  .side {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .side {
    align-items: flex-end;
    text-align: right;
  }
  .kind,
  .amount {
    font-weight: 600;
  }
  .amount {
    font-variant-numeric: tabular-nums;
  }
  .date,
  .balance {
    font-size: 0.8125rem;
  }
</style>
