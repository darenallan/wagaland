<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { formatXof } from '@vinbet/shared/money';
  import type {
    StartWithdrawalOtpResult,
    Withdrawal,
    WithdrawalOptions,
  } from '@vinbet/shared/schemas';
  import { ApiClientError, newIdempotencyKey } from '#lib/api/client.ts';
  import {
    createWithdrawal,
    fetchWithdrawalOptions,
    fetchWithdrawals,
    startWithdrawalOtp,
  } from '#lib/api/withdrawals.ts';
  import AmountField from '#lib/components/AmountField.svelte';
  import NetworkPicker from '#lib/components/NetworkPicker.svelte';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import { amountProblem, parseAmountInput } from '#lib/deposit/amount.ts';
  import { formatWait } from '#lib/format/duration.ts';
  import { formatDateTime } from '#lib/format/transaction.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { estimateFee } from '#lib/withdrawal/fee.ts';
  import { onMount, tick } from 'svelte';

  type OptionsView =
    | { state: 'loading' }
    | { state: 'ready'; options: WithdrawalOptions }
    | { state: 'error'; message: string };

  const SHORTCUTS = [2_000, 5_000, 10_000, 25_000] as const;
  const CODE_PATTERN = /^[0-9]{6}$/;

  let view = $state<OptionsView>({ state: 'loading' });
  let recent = $state<Withdrawal[] | null>(null);
  let network = $state<string | null>(null);
  let amountText = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let alertBox: HTMLParagraphElement | undefined = $state();

  // Étape 2 : défi envoyé pour (montant, réseau). Le code n'est JAMAIS conservé au-delà de l'envoi.
  let challenge = $state<StartWithdrawalOtpResult | null>(null);
  let challengeFor = '';
  let code = $state('');
  let now = $state(Date.now());

  // Clé d'idempotence : en MÉMOIRE seulement. Réutilisée tant que le corps ne change pas (double clic,
  // réponse perdue) ; renouvelée après une erreur définitive d'API.
  let key = newIdempotencyKey();
  let keySignature = '';

  const options = $derived(view.state === 'ready' ? view.options : null);
  const selected = $derived(options?.networks.find((n) => n.code === network) ?? null);
  const available = $derived(options?.available ?? 0);
  const min = $derived(selected?.min ?? options?.min ?? 0);
  // Plage du réseau choisi, plafonnée au solde disponible (doc 11 § 2 quinquies).
  const max = $derived(Math.min(selected?.max ?? options?.max ?? 0, available));
  const amount = $derived(parseAmountInput(amountText));
  const amountOk = $derived(amount !== null && amountProblem(amountText, min, max) === null);
  const fee = $derived(
    amountOk && amount !== null ? estimateFee(amount, selected?.feeEstimate ?? null) : null,
  );
  const formSignature = $derived(`${network ?? ''}|${amount ?? ''}`);
  const canStart = $derived(
    !busy && options !== null && !options.paused && selected !== null && amountOk,
  );
  const codeOk = $derived(CODE_PATTERN.test(code));
  const resendIn = $derived(
    challenge ? Math.max(0, (Date.parse(challenge.resendAvailableAt) - now) / 1000) : 0,
  );
  const noFunds = $derived(options !== null && available < options.min);

  // Modifier le montant ou le réseau remet à l'étape 1 (le défi est lié à ce couple).
  $effect(() => {
    if (challenge !== null && formSignature !== challengeFor) resetChallenge();
  });

  // Compte à rebours de renvoi : tourne seulement pendant l'étape 2.
  $effect(() => {
    if (challenge === null) return;
    now = Date.now();
    const timer = setInterval(() => {
      now = Date.now();
    }, 1_000);
    return () => clearInterval(timer);
  });

  function resetChallenge(): void {
    challenge = null;
    challengeFor = '';
    code = '';
  }

  async function loadOptions(): Promise<void> {
    view = { state: 'loading' };
    try {
      const loaded = await fetchWithdrawalOptions();
      view = { state: 'ready', options: loaded };
      // Un seul réseau (Niger) : présélectionné. Sinon aucun (jamais déduit du numéro).
      if (loaded.networks.length === 1) network = loaded.networks[0]?.code ?? null;
      else if (network !== null && !loaded.networks.some((n) => n.code === network)) network = null;
    } catch (err) {
      view = {
        state: 'error',
        message: err instanceof ApiClientError ? err.message : fr.errors.unknown,
      };
    }
  }

  async function loadRecent(): Promise<void> {
    try {
      recent = (await fetchWithdrawals()).items;
    } catch {
      recent = []; // la liste est un confort : jamais bloquante
    }
  }

  onMount(() => {
    void loadOptions();
    void loadRecent();
  });

  async function showError(message: string): Promise<void> {
    error = message;
    await tick();
    alertBox?.focus();
  }

  /** Étape 1 (et « Renvoyer le code ») : valide côté serveur puis envoie le code au numéro du compte. */
  async function sendCode(): Promise<void> {
    touched = true;
    if (!canStart || amount === null || network === null) return;
    busy = true;
    error = null;
    try {
      challenge = await startWithdrawalOtp({ amount, network });
      challengeFor = formSignature;
      code = '';
    } catch (err) {
      await handleError(err);
    } finally {
      busy = false;
    }
  }

  /** Étape 2 : un seul appel crée le retrait en vérifiant le code (doc 08 § 19). */
  async function submit(): Promise<void> {
    if (busy || challenge === null || amount === null || network === null || !codeOk) return;
    busy = true;
    error = null;
    const body = { amount, network, challengeId: challenge.challengeId, code };
    const signature = `${formSignature}|${challenge.challengeId}`;
    if (signature !== keySignature) {
      key = newIdempotencyKey();
      keySignature = signature;
    }
    // Le code n'est jamais conservé : le champ est vidé dès l'envoi, succès ou échec.
    code = '';
    try {
      const created = await createWithdrawal(body, key);
      await goto(resolve('/caisse/retrait/[id]', { id: created.id }), { replace: true });
    } catch (err) {
      // Une erreur définitive d'API : un nouvel essai part avec une nouvelle clé. Une coupure réseau garde
      // la clé : le rejeu ne peut pas doubler le retrait (et le code, déjà vidé, doit être ressaisi).
      if (!(err instanceof ApiClientError && err.code === 'network_error')) keySignature = '';
      await handleError(err);
    } finally {
      busy = false;
    }
  }

  async function handleError(err: unknown): Promise<void> {
    if (!(err instanceof ApiClientError)) {
      await showError(fr.errors.unknown);
      return;
    }
    if (err.code === 'otp_invalid') {
      const left = err.details?.attemptsLeft;
      await showError(
        typeof left === 'number' ? `${err.message} ${fr.retrait.attemptsLeft(left)}` : err.message,
      );
      return;
    }
    // Défi épuisé ou périmé : retour à l'étape 1 pour en demander un autre.
    if (err.code === 'otp_locked' || err.code === 'otp_expired') resetChallenge();
    // Solde ou état de la caisse changé : on relit les options (solde affiché, suspension).
    if (err.code === 'insufficient_funds' || err.code === 'withdrawals_paused') {
      resetChallenge();
      void loadOptions();
    }
    await showError(err.message);
  }

  function networkName(code: string): string {
    return options?.networks.find((n) => n.code === code)?.name ?? code;
  }
</script>

<svelte:head>
  <title>{fr.retrait.title} · {fr.brand.name}</title>
</svelte:head>

<main class="withdraw" data-surface="light">
  <a class="back" href={resolve('/portefeuille')}>{fr.retrait.back}</a>
  <h1 class="title">{fr.retrait.heading}</h1>

  {#if view.state === 'loading'}
    <p class="vb-muted" role="status">{fr.retrait.loading}</p>
  {:else if view.state === 'error'}
    <StatePanel kind="error" message={view.message} onRetry={() => void loadOptions()} />
  {:else}
    {@const loaded = view.options}
    {#if loaded.paused}
      <p class="vb-muted" role="status" data-testid="withdrawals-paused">{fr.retrait.paused}</p>
    {:else if noFunds}
      <section aria-labelledby="no-funds-title" data-testid="no-funds">
        <h2 id="no-funds-title" class="section">{fr.retrait.noFunds}</h2>
        <p class="vb-muted">{fr.retrait.noFundsText(formatXof(loaded.min))}</p>
      </section>
    {:else if loaded.networks.length === 0}
      <p class="vb-muted" role="status">{fr.retrait.noNetwork}</p>
    {:else}
      <form
        onsubmit={(event) => {
          event.preventDefault();
          void (challenge === null ? sendCode() : submit());
        }}
        novalidate
      >
        <p class="vb-muted" data-testid="beneficiary">
          {fr.retrait.beneficiary(loaded.beneficiaryMasked)}
        </p>

        <NetworkPicker networks={loaded.networks} bind:value={network} />

        <div class="amount">
          <p class="vb-help" data-testid="available">
            {fr.retrait.available(formatXof(loaded.available))}
          </p>
          <AmountField
            bind:value={amountText}
            {min}
            {max}
            {touched}
            shortcutValues={SHORTCUTS}
            fullAmount={available}
            fullLabel={fr.retrait.withdrawAll}
          />
        </div>

        {#if fee !== null && amount !== null}
          <p class="vb-help" data-testid="fee-estimate">
            {fr.retrait.feeEstimate(formatXof(fee), formatXof(amount - fee))}
          </p>
        {/if}

        {#if challenge === null}
          <button
            type="submit"
            class="vb-btn vb-btn--primary"
            disabled={!canStart}
            aria-busy={busy}
          >
            {busy ? fr.retrait.sendingCode : fr.retrait.getCode}
          </button>
        {:else}
          <div class="field step">
            <p data-testid="code-sent">{fr.retrait.codeSent(loaded.beneficiaryMasked)}</p>
            <label class="vb-label" for="withdrawal-code">{fr.retrait.codeLabel}</label>
            <input
              id="withdrawal-code"
              class="vb-input code"
              type="text"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="6"
              pattern="[0-9]*"
              bind:value={code}
            />
            <p class="vb-help">{fr.retrait.codeHelp}</p>
          </div>
        {/if}

        {#if error}
          <p class="vb-error" role="alert" tabindex="-1" bind:this={alertBox}>{error}</p>
        {/if}

        {#if challenge !== null}
          <button
            type="submit"
            class="vb-btn vb-btn--primary"
            disabled={busy || !codeOk || amount === null}
            aria-busy={busy}
          >
            {busy
              ? fr.retrait.confirming
              : amount !== null
                ? fr.retrait.confirm(formatXof(amount))
                : fr.retrait.getCode}
          </button>
          <div class="secondary">
            <button
              type="button"
              class="vb-btn vb-btn--ghost"
              disabled={busy || resendIn > 0}
              onclick={() => void sendCode()}
            >
              {resendIn > 0 ? fr.retrait.resendIn(formatWait(resendIn)) : fr.retrait.resend}
            </button>
            <button type="button" class="vb-btn vb-btn--ghost" onclick={resetChallenge}>
              {fr.retrait.changeAmount}
            </button>
          </div>
        {/if}
      </form>
    {/if}

    <section aria-labelledby="mine-title" class="mine">
      <h2 id="mine-title" class="section">{fr.retrait.myWithdrawals}</h2>
      {#if recent === null}
        <p class="vb-muted" role="status">{fr.retrait.myWithdrawalsLoading}</p>
      {:else if recent.length === 0}
        <p class="vb-muted">{fr.retrait.myWithdrawalsEmpty}</p>
      {:else}
        <ul class="list">
          {#each recent as item (item.id)}
            <li>
              <a
                class="row"
                href={resolve('/caisse/retrait/[id]', { id: item.id })}
                aria-label={fr.retrait.rowLabel(
                  formatXof(item.amount),
                  networkName(item.network),
                  formatDateTime(item.createdAt),
                  fr.retrait.phase[item.phase],
                )}
              >
                <span class="row-main">
                  <strong>{formatXof(item.amount)}</strong>
                  <span class="vb-muted">{networkName(item.network)}</span>
                </span>
                <span class="row-side">
                  <span class="vb-muted">{formatDateTime(item.createdAt)}</span>
                  <span>{fr.retrait.phase[item.phase]}</span>
                </span>
              </a>
            </li>
          {/each}
        </ul>
      {/if}
    </section>
  {/if}
</main>

<style>
  .withdraw {
    flex: 1;
    width: 100%;
    max-width: 520px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 20px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .back {
    align-self: flex-start;
    color: inherit;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .title {
    margin: 0;
    font-size: 1.5rem;
  }
  .section {
    margin: 0 0 12px;
    font-size: 1.125rem;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  p {
    margin: 0;
  }
  .amount {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .step {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .code {
    letter-spacing: 0.4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
  .secondary {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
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
    gap: 12px;
    min-height: 48px;
    padding: 10px 14px;
    box-sizing: border-box;
    border: 1.5px solid var(--vb-field);
    border-radius: 12px;
    background: var(--vb-surface);
    color: inherit;
    text-decoration: none;
    font-variant-numeric: tabular-nums;
  }
  .row:focus-visible {
    outline: 3px solid var(--vb-focus);
    outline-offset: 2px;
  }
  .row-main,
  .row-side {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .row-side {
    align-items: flex-end;
    text-align: right;
  }
</style>
