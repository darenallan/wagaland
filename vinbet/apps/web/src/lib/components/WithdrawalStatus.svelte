<script lang="ts">
  import { resolve } from '$app/paths';
  import { formatXof } from '@vinbet/shared/money';
  import type { Wallet, Withdrawal } from '@vinbet/shared/schemas';
  import { fr } from '#lib/i18n/fr.ts';
  import { onMount, tick } from 'svelte';

  /**
   * Un état du suivi d'un retrait (doc 11 § 2 quinquies). Le texte ne dépend QUE de `phase` : aucun motif,
   * aucun détail du relais. Le solde affiché est RELU de l'API (`wallet`), jamais calculé. Un changement de
   * phase est annoncé (`aria-live`) et le titre reçoit le focus.
   */
  let {
    withdrawal,
    wallet,
    unstable,
    cancelling,
    cancelError,
    onCancel,
  }: {
    withdrawal: Withdrawal;
    wallet: Wallet | null;
    unstable: boolean;
    cancelling: boolean;
    cancelError: string | null;
    onCancel: () => void;
  } = $props();

  let title: HTMLHeadingElement | undefined = $state();
  let confirmingCancel = $state(false);

  const heading = $derived(
    withdrawal.phase === 'awaiting_approval'
      ? fr.suiviRetrait.awaitingTitle
      : withdrawal.phase === 'sending'
        ? fr.suiviRetrait.sendingTitle
        : withdrawal.phase === 'paid'
          ? fr.suiviRetrait.paidTitle(
              formatXof(withdrawal.net ?? withdrawal.amount),
              withdrawal.beneficiaryMasked,
            )
          : withdrawal.phase === 'returned'
            ? fr.suiviRetrait.returnedTitle
            : fr.suiviRetrait.reviewTitle,
  );

  // Le focus suit le titre à chaque changement de phase (doc 11 § 7).
  $effect(() => {
    if (heading !== '') void tick().then(() => title?.focus());
  });
  // Une phase qui change referme la confirmation d'annulation.
  $effect(() => {
    if (withdrawal.phase !== 'awaiting_approval') confirmingCancel = false;
  });
  onMount(() => {
    title?.focus();
  });
</script>

<section class="status" aria-live="polite" data-phase={withdrawal.phase}>
  <h1 bind:this={title} tabindex="-1" class="title">{heading}</h1>

  {#if unstable}
    <p class="vb-muted unstable" role="status">{fr.suiviRetrait.unstable}</p>
  {/if}

  {#if withdrawal.phase === 'awaiting_approval'}
    <p>{fr.suiviRetrait.awaitingText(formatXof(withdrawal.amount))}</p>
    {#if withdrawal.canCancel}
      {#if confirmingCancel}
        <div class="confirm" role="group" aria-label={fr.suiviRetrait.cancel}>
          <p>{fr.suiviRetrait.cancelConfirmText}</p>
          <div class="actions">
            <button
              type="button"
              class="vb-btn vb-btn--primary"
              disabled={cancelling}
              aria-busy={cancelling}
              onclick={onCancel}
              data-testid="cancel-confirm"
            >
              {cancelling ? fr.suiviRetrait.cancelling : fr.suiviRetrait.cancelConfirm}
            </button>
            <button
              type="button"
              class="vb-btn vb-btn--ghost"
              disabled={cancelling}
              onclick={() => {
                confirmingCancel = false;
              }}
            >
              {fr.suiviRetrait.cancelKeep}
            </button>
          </div>
        </div>
      {:else}
        <button
          type="button"
          class="vb-btn vb-btn--ghost action"
          onclick={() => {
            confirmingCancel = true;
          }}
          data-testid="cancel-withdrawal"
        >
          {fr.suiviRetrait.cancel}
        </button>
      {/if}
      {#if cancelError}
        <p class="vb-error" role="alert">{cancelError}</p>
      {/if}
    {/if}
  {:else if withdrawal.phase === 'sending'}
    <p>{fr.suiviRetrait.sendingText(formatXof(withdrawal.amount), withdrawal.beneficiaryMasked)}</p>
    <p class="vb-muted waiting" role="status">
      <span class="dots" aria-hidden="true"></span>{fr.suiviRetrait.waiting}
    </p>
  {:else if withdrawal.phase === 'paid'}
    {#if withdrawal.fee !== null && withdrawal.fee > 0}
      <p class="vb-muted">{fr.suiviRetrait.fee(formatXof(withdrawal.fee))}</p>
    {/if}
    {#if wallet}
      <p class="balance">
        <span class="vb-muted">{fr.suiviRetrait.newBalance}</span>
        <strong data-testid="new-balance">{formatXof(wallet.available)}</strong>
      </p>
    {/if}
    <a class="vb-btn vb-btn--primary action" href={resolve('/portefeuille')}>
      {fr.suiviRetrait.seeWallet}
    </a>
  {:else if withdrawal.phase === 'returned'}
    <p>{fr.suiviRetrait.returnedText(formatXof(withdrawal.amount))}</p>
    <a class="vb-btn vb-btn--primary action" href={resolve('/caisse/retrait')}>
      {fr.suiviRetrait.newWithdrawal}
    </a>
  {:else}
    <p>{fr.suiviRetrait.reviewText}</p>
    <a class="vb-btn vb-btn--ghost action" href={resolve('/portefeuille')}>
      {fr.suiviRetrait.seeWallet}
    </a>
  {/if}
</section>

<style>
  .status {
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 14px;
  }
  .status p {
    margin: 0;
  }
  .title {
    margin: 0;
    font-size: 1.5rem;
    line-height: 1.25;
  }
  .title:focus {
    outline: none;
  }
  .title:focus-visible {
    outline: 3px solid var(--vb-focus);
    outline-offset: 4px;
  }
  .action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    text-decoration: none;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .confirm {
    display: flex;
    flex-direction: column;
    gap: 12px;
  }
  .balance {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .balance strong {
    font-size: 1.75rem;
    font-variant-numeric: tabular-nums;
  }
  .waiting {
    display: flex;
    align-items: center;
    gap: 4px;
  }
  .dots {
    width: 10px;
    height: 10px;
    border-radius: 50%;
    background: currentColor;
    animation: pulse 1.2s ease-in-out infinite;
  }
  @media (prefers-reduced-motion: reduce) {
    .dots {
      animation: none;
    }
  }
  @keyframes pulse {
    50% {
      opacity: 0.3;
    }
  }
  .unstable {
    font-size: 0.875rem;
  }
</style>
