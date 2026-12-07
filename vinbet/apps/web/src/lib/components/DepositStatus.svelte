<script lang="ts">
  import { resolve } from '$app/paths';
  import { formatXof } from '@vinbet/shared/money';
  import type { Deposit, Wallet } from '@vinbet/shared/schemas';
  import { fr } from '#lib/i18n/fr.ts';
  import { onMount, tick } from 'svelte';

  /**
   * Un état du suivi d'un dépôt (doc 11 § 2 quater). Le solde affiché est RELU de l'API (`wallet`),
   * jamais calculé. Un changement d'état est annoncé (`aria-live`) et le titre reçoit le focus.
   */
  let {
    deposit,
    wallet,
    longWait,
    unstable,
    checking,
    confirming,
    otpError,
    otpExceeded,
    onRefresh,
    onConfirmOtp,
  }: {
    deposit: Deposit;
    wallet: Wallet | null;
    longWait: boolean;
    unstable: boolean;
    checking: boolean;
    confirming: boolean;
    otpError: string | null;
    otpExceeded: boolean;
    onRefresh: () => void;
    onConfirmOtp: (otp: string) => void;
  } = $props();

  let otp = $state('');
  let title: HTMLHeadingElement | undefined = $state();

  type Kind = 'redirect' | 'confirm_otp' | 'wait' | 'credited' | 'failed' | 'expired' | 'review';
  const kind = $derived<Kind>(
    deposit.status === 'PENDING'
      ? deposit.nextAction === 'redirect' && deposit.redirectUrl !== null
        ? 'redirect'
        : deposit.nextAction === 'confirm_otp'
          ? 'confirm_otp'
          : 'wait'
      : deposit.status === 'CREDITED'
        ? 'credited'
        : deposit.status === 'FAILED'
          ? 'failed'
          : deposit.status === 'EXPIRED'
            ? 'expired'
            : 'review',
  );

  const heading = $derived(
    kind === 'redirect'
      ? fr.suivi.redirectTitle
      : kind === 'confirm_otp'
        ? fr.suivi.otpTitle
        : kind === 'wait'
          ? fr.suivi.waitTitle
          : kind === 'credited'
            ? fr.suivi.creditedTitle(formatXof(deposit.amount))
            : kind === 'failed'
              ? fr.suivi.failedTitle
              : kind === 'expired'
                ? fr.suivi.expiredTitle
                : fr.suivi.reviewTitle,
  );

  // Le focus suit le titre à chaque changement d'état (doc 11 § 7).
  $effect(() => {
    if (heading !== '') void tick().then(() => title?.focus());
  });
  onMount(() => {
    title?.focus();
  });

  function submitOtp(event: Event): void {
    event.preventDefault();
    if (confirming || !/^[0-9]{4,8}$/.test(otp)) return;
    const code = otp;
    otp = ''; // le code n'est jamais conservé
    onConfirmOtp(code);
  }
</script>

<section class="status" aria-live="polite">
  <h1 bind:this={title} tabindex="-1" class="title">{heading}</h1>

  {#if unstable}
    <p class="vb-muted unstable" role="status">{fr.suivi.unstable}</p>
  {/if}

  {#if kind === 'redirect' && deposit.redirectUrl !== null}
    <p>{fr.suivi.redirectText}</p>
    <!-- eslint-disable svelte/no-navigation-without-resolve -- lien externe https validé par l'API (doc 08 § 5.2) -->
    <a
      class="vb-btn vb-btn--primary action"
      href={deposit.redirectUrl}
      rel="noopener noreferrer"
      data-testid="continue-payment"
    >
      {fr.suivi.redirectButton}
    </a>
    <!-- eslint-enable svelte/no-navigation-without-resolve -->
  {:else if kind === 'confirm_otp'}
    <form class="otp" onsubmit={submitOtp} novalidate>
      <label class="vb-label" for="deposit-otp">{fr.suivi.otpLabel}</label>
      <input
        id="deposit-otp"
        class="vb-input code"
        type="text"
        inputmode="numeric"
        autocomplete="one-time-code"
        maxlength="8"
        pattern="[0-9]*"
        bind:value={otp}
        aria-invalid={otpError !== null}
      />
      {#if otpError}
        <p class="vb-error" role="alert">{otpError}</p>
      {/if}
      {#if otpExceeded}
        <a class="vb-btn vb-btn--ghost action" href={resolve('/caisse/depot')}>
          {fr.suivi.newDeposit}
        </a>
      {/if}
      <button
        type="submit"
        class="vb-btn vb-btn--primary"
        disabled={confirming || !/^[0-9]{4,8}$/.test(otp)}
        aria-busy={confirming}
      >
        {confirming ? fr.suivi.otpSending : fr.suivi.otpButton}
      </button>
    </form>
  {:else if kind === 'wait'}
    <p>{fr.suivi.waitText(deposit.phoneMasked)}</p>
    <p class="vb-muted waiting" role="status">{fr.suivi.waiting}</p>
    {#if longWait}
      <p class="vb-muted">{fr.suivi.longWait}</p>
    {/if}
    <button
      type="button"
      class="vb-btn vb-btn--ghost action"
      disabled={checking}
      aria-busy={checking}
      onclick={onRefresh}
    >
      {checking ? fr.suivi.checking : fr.suivi.checkButton}
    </button>
  {:else if kind === 'credited'}
    {#if deposit.fee !== null && deposit.fee > 0}
      <p class="vb-muted">{fr.suivi.fee(formatXof(deposit.fee))}</p>
    {/if}
    {#if wallet}
      <p class="balance">
        <span class="vb-muted">{fr.suivi.newBalance}</span>
        <strong data-testid="new-balance">{formatXof(wallet.available)}</strong>
      </p>
    {/if}
    <div class="actions">
      <a class="vb-btn vb-btn--primary action" href={resolve('/portefeuille')}>
        {fr.suivi.seeWallet}
      </a>
      <a class="vb-btn vb-btn--ghost action" href={resolve('/')}>{fr.suivi.play}</a>
    </div>
  {:else if kind === 'failed'}
    <p>{fr.suivi.failedText}</p>
    <a class="vb-btn vb-btn--primary action" href={resolve('/caisse/depot')}>{fr.suivi.retry}</a>
  {:else if kind === 'expired'}
    <p>{fr.suivi.expiredText}</p>
    <a class="vb-btn vb-btn--primary action" href={resolve('/caisse/depot')}>
      {fr.suivi.newDeposit}
    </a>
  {:else}
    <p>{fr.suivi.reviewText}</p>
    <a class="vb-btn vb-btn--ghost action" href={resolve('/portefeuille')}>{fr.suivi.seeWallet}</a>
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
  .otp {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: 100%;
  }
  .code {
    letter-spacing: 0.4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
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
    gap: 8px;
  }
  .unstable {
    font-size: 0.875rem;
  }
</style>
