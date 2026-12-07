<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { formatXof } from '@vinbet/shared/money';
  import { getCountry } from '@vinbet/shared/countries';
  import type { CreateDepositBody, DepositOptions } from '@vinbet/shared/schemas';
  import { createDeposit, fetchDepositOptions } from '#lib/api/deposits.ts';
  import { ApiClientError, newIdempotencyKey } from '#lib/api/client.ts';
  import AmountField from '#lib/components/AmountField.svelte';
  import NetworkPicker from '#lib/components/NetworkPicker.svelte';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import { amountProblem, parseAmountInput } from '#lib/deposit/amount.ts';
  import { nationalFromE164 } from '#lib/deposit/phone.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';
  import { onMount, tick } from 'svelte';

  type OptionsView =
    | { state: 'loading' }
    | { state: 'ready'; options: DepositOptions }
    | { state: 'error'; message: string };

  let view = $state<OptionsView>({ state: 'loading' });
  let network = $state<string | null>(null);
  let amountText = $state('');
  let phone = $state('');
  let otp = $state('');
  let touched = $state(false);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let phoneError = $state<string | null>(null);
  let alertBox: HTMLParagraphElement | undefined = $state();

  // Clé d'idempotence : en MÉMOIRE seulement. Réutilisée tant que le corps ne change pas (double clic,
  // réponse perdue) ; renouvelée si le joueur modifie montant, réseau ou numéro, ou après une erreur d'API.
  let key = newIdempotencyKey();
  let keySignature = '';

  const options = $derived(view.state === 'ready' ? view.options : null);
  const selected = $derived(options?.networks.find((n) => n.code === network) ?? null);
  const min = $derived(selected?.min ?? options?.min ?? 0);
  const max = $derived(selected?.max ?? options?.max ?? 0);
  const amount = $derived(parseAmountInput(amountText));
  const needsOtp = $derived(selected?.otp === 'before_payment');
  const otpOk = $derived(!needsOtp || /^[0-9]{4,8}$/.test(otp));
  const phoneOk = $derived(phone.trim() !== '');
  const amountOk = $derived(amount !== null && amountProblem(amountText, min, max) === null);
  const canPay = $derived(!busy && amountOk && selected !== null && phoneOk && otpOk);
  const canPayOnSecurePage = $derived(
    !busy &&
      options !== null &&
      options.checkoutFallback &&
      amount !== null &&
      amountProblem(amountText, options.min, options.max) === null &&
      phoneOk,
  );
  const country = $derived(session.user ? getCountry(session.user.country) : null);

  async function loadOptions(): Promise<void> {
    view = { state: 'loading' };
    try {
      const loaded = await fetchDepositOptions();
      view = { state: 'ready', options: loaded };
      // Un seul réseau (Niger) : présélectionné. Sinon aucun (jamais déduit du numéro).
      if (loaded.networks.length === 1) network = loaded.networks[0]?.code ?? null;
    } catch (err) {
      view = {
        state: 'error',
        message: err instanceof ApiClientError ? err.message : fr.errors.unknown,
      };
    }
  }

  onMount(() => {
    if (session.user) phone = nationalFromE164(session.user.phone, session.user.country);
    void loadOptions();
  });

  async function showError(message: string): Promise<void> {
    error = message;
    await tick();
    alertBox?.focus();
  }

  async function submit(mode: 'softpay' | 'checkout'): Promise<void> {
    touched = true;
    if (busy || amount === null) return;
    if (mode === 'softpay' ? !canPay : !canPayOnSecurePage) return;
    busy = true;
    error = null;
    phoneError = null;
    const body: CreateDepositBody = {
      amount,
      phone: phone.trim(),
      ...(mode === 'softpay' && network !== null ? { network } : {}),
      ...(mode === 'softpay' && needsOtp ? { otp } : {}),
    };
    const signature = `${mode}|${network ?? ''}|${amount}|${body.phone}`;
    if (signature !== keySignature) {
      key = newIdempotencyKey();
      keySignature = signature;
    }
    // Le code de pré-paiement n'est jamais conservé : le champ est vidé dès l'envoi, succès ou échec.
    otp = '';
    try {
      const deposit = await createDeposit(body, key);
      await goto(resolve('/caisse/depot/[id]', { id: deposit.id }), { replace: true });
    } catch (err) {
      if (!(err instanceof ApiClientError)) {
        await showError(fr.errors.unknown);
      } else {
        // Une erreur définitive d'API : un nouvel essai part avec une nouvelle clé (sinon il rejouerait
        // le dépôt échoué). Une coupure réseau garde la clé : le rejeu ne peut pas doubler le dépôt.
        if (err.code !== 'network_error') keySignature = '';
        if (err.code === 'phone_invalid' || err.code === 'phone_not_mobile') {
          phoneError =
            err.details?.hint === 'bj_add_01'
              ? `${err.message} ${fr.connexion.bjAdd01}`
              : err.message;
        } else {
          await showError(err.message);
        }
      }
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{fr.depot.title} · {fr.brand.name}</title>
</svelte:head>

<main class="deposit" data-surface="light">
  <a class="back" href={resolve('/portefeuille')}>{fr.depot.back}</a>
  <h1 class="title">{fr.depot.heading}</h1>

  {#if view.state === 'loading'}
    <p class="vb-muted" role="status">{fr.depot.loading}</p>
  {:else if view.state === 'error'}
    <StatePanel kind="error" message={view.message} onRetry={() => void loadOptions()} />
  {:else}
    {@const loaded = view.options}
    {#if loaded.degraded}
      <p class="vb-muted" role="status">{fr.depot.degraded}</p>
    {/if}

    <form
      onsubmit={(event) => {
        event.preventDefault();
        void submit('softpay');
      }}
      novalidate
    >
      {#if loaded.networks.length > 0}
        <NetworkPicker networks={loaded.networks} bind:value={network} />
        {#if loaded.notice}
          <p class="vb-help" data-testid="deposit-notice">{fr.depot.notice[loaded.notice]}</p>
        {/if}
      {:else}
        <p class="vb-muted" role="status">{fr.depot.noNetwork}</p>
      {/if}

      <AmountField bind:value={amountText} {min} {max} {touched} />

      <div class="field">
        <label class="vb-label" for="deposit-phone">{fr.depot.phoneLabel}</label>
        <input
          id="deposit-phone"
          class="vb-input"
          type="tel"
          inputmode="tel"
          autocomplete="tel-national"
          maxlength="25"
          bind:value={phone}
          placeholder={country?.examplePlaceholder ?? ''}
          aria-invalid={phoneError !== null}
          aria-describedby="deposit-phone-help{phoneError ? ' deposit-phone-error' : ''}"
        />
        <p id="deposit-phone-help" class="vb-help">
          {fr.depot.phoneHelp}{country?.phoneHint ? ` ${country.phoneHint}` : ''}
        </p>
        {#if phoneError}
          <p id="deposit-phone-error" class="vb-error" role="alert">{phoneError}</p>
        {/if}
      </div>

      {#if needsOtp && selected}
        <div class="field otp">
          <h2 class="otp-title">{fr.depot.otpHeading}</h2>
          {#if selected.otpInstructions}
            <!-- Texte brut : jamais de {@html} sur un contenu venant de SasPay. -->
            <p class="vb-muted instructions">{selected.otpInstructions}</p>
          {/if}
          <label class="vb-label" for="deposit-otp">{fr.depot.otpLabel}</label>
          <input
            id="deposit-otp"
            class="vb-input code"
            type="text"
            inputmode="numeric"
            autocomplete="one-time-code"
            maxlength="8"
            pattern="[0-9]*"
            bind:value={otp}
          />
          <p class="vb-help">{fr.depot.otpHelp}</p>
        </div>
      {/if}

      {#if error}
        <p class="vb-error" role="alert" tabindex="-1" bind:this={alertBox}>{error}</p>
      {/if}

      <button type="submit" class="vb-btn vb-btn--primary" disabled={!canPay} aria-busy={busy}>
        {busy
          ? fr.depot.paying
          : amount !== null && amountOk
            ? fr.depot.pay(formatXof(amount))
            : fr.depot.payNoAmount}
      </button>

      {#if loaded.checkoutFallback}
        <button
          type="button"
          class="vb-btn vb-btn--ghost"
          disabled={!canPayOnSecurePage}
          onclick={() => void submit('checkout')}
        >
          {fr.depot.payOnSecurePage}
        </button>
      {/if}

      <p class="vb-help">
        {fr.depot.receive(amount !== null && amountOk ? formatXof(amount) : formatXof(0))}
      </p>
    </form>
  {/if}
</main>

<style>
  .deposit {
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
  form {
    display: flex;
    flex-direction: column;
    gap: 20px;
  }
  .field p,
  p {
    margin: 0;
  }
  .otp {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .otp-title {
    margin: 0;
    font-size: 1.0625rem;
  }
  .instructions {
    white-space: pre-line;
  }
  .code {
    letter-spacing: 0.4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
