<script lang="ts">
  import { COUNTRIES, getCountry, type CountryCode } from '@vinbet/shared/countries';
  import type { OtpStartResponse } from '@vinbet/shared/schemas';
  import { fetchPreselect, startOtp, verifyOtp } from '#lib/api/auth.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import LegalNotice from '#lib/components/LegalNotice.svelte';
  import Turnstile from '#lib/components/Turnstile.svelte';
  import { formatWait } from '#lib/format/duration.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';
  import { onMount, tick } from 'svelte';

  let step = $state<'phone' | 'code'>('phone');
  let country = $state<CountryCode>('BF');
  let countryTouched = false;
  let phone = $state('');
  let code = $state('');
  let token = $state<string | null>(null);
  let busy = $state(false);
  let error = $state<string | null>(null);
  let challenge = $state<OtpStartResponse | null>(null);
  /** Instant (ms) avant lequel aucun nouvel envoi n'est possible (délais progressifs, doc 06 § 2). */
  let blockedUntil = $state(0);
  let now = $state(Date.now());
  let turnstile: { reset(): void } | undefined = $state();
  let codeInput: HTMLInputElement | undefined = $state();
  let phoneInput: HTMLInputElement | undefined = $state();

  const selected = $derived(getCountry(country));
  const resendAt = $derived(
    Math.max(blockedUntil, challenge ? Date.parse(challenge.resendAvailableAt) : 0),
  );
  const waitSeconds = $derived(Math.max(0, Math.ceil((resendAt - now) / 1000)));

  onMount(() => {
    void fetchPreselect()
      .then((res) => {
        if (!countryTouched) country = res.country;
      })
      .catch(() => undefined);
    const timer = setInterval(() => {
      now = Date.now();
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  });

  function messageFor(err: unknown): string {
    if (!(err instanceof ApiClientError)) return fr.errors.unknown;
    const base = err.message;
    const retry = err.details?.retryAfterSeconds;
    if (typeof retry === 'number') {
      blockedUntil = Date.now() + retry * 1000;
      now = Date.now();
      return `${base} ${fr.connexion.retryIn(formatWait(retry))}`;
    }
    const left = err.details?.attemptsLeft;
    if (typeof left === 'number') return `${base} ${fr.connexion.attemptsLeft(left)}`;
    if (err.details?.hint === 'bj_add_01') return `${base} ${fr.connexion.bjAdd01}`;
    return base;
  }

  async function send(event?: Event): Promise<void> {
    event?.preventDefault();
    if (busy || token === null || waitSeconds > 0) return;
    busy = true;
    error = null;
    try {
      challenge = await startOtp({ country, phone, turnstileToken: token });
      blockedUntil = 0;
      now = Date.now();
      step = 'code';
      code = '';
      await tick();
      codeInput?.focus();
    } catch (err) {
      error = messageFor(err);
    } finally {
      // Le jeton Turnstile est à usage unique.
      token = null;
      turnstile?.reset();
      busy = false;
    }
  }

  async function verify(event: Event): Promise<void> {
    event.preventDefault();
    if (busy || challenge === null) return;
    busy = true;
    error = null;
    try {
      const res = await verifyOtp({ challengeId: challenge.challengeId, code });
      session.setUser(res.user); // le garde de navigation redirige ensuite
    } catch (err) {
      error = messageFor(err);
      code = '';
      await tick();
      codeInput?.focus();
    } finally {
      busy = false;
    }
  }

  async function changeNumber(): Promise<void> {
    step = 'phone';
    challenge = null;
    code = '';
    error = null;
    await tick();
    phoneInput?.focus();
  }
</script>

<svelte:head>
  <title>{fr.connexion.title} · {fr.brand.name}</title>
</svelte:head>

<main class="auth">
  <h1>{fr.connexion.heading}</h1>

  <!-- Un seul widget pour les deux étapes : le jeton est à usage unique et se renouvelle au renvoi. -->
  <Turnstile
    bind:this={turnstile}
    onToken={(t: string) => {
      token = t;
    }}
    onExpired={() => {
      token = null;
    }}
  />

  {#if step === 'phone'}
    <p class="vb-muted">{fr.connexion.intro}</p>
    <form onsubmit={send} novalidate>
      <div class="field">
        <label class="vb-label" for="country">{fr.connexion.countryLabel}</label>
        <select
          id="country"
          class="vb-input"
          bind:value={country}
          onchange={() => {
            countryTouched = true;
          }}
        >
          {#each COUNTRIES as c (c.iso2)}
            <option value={c.iso2}>{c.flag} {c.name} (+{c.callingCode})</option>
          {/each}
        </select>
      </div>

      <div class="field">
        <label class="vb-label" for="phone">{fr.connexion.phoneLabel}</label>
        <input
          id="phone"
          class="vb-input"
          type="tel"
          inputmode="tel"
          autocomplete="tel-national"
          maxlength="25"
          required
          bind:this={phoneInput}
          bind:value={phone}
          placeholder={selected.examplePlaceholder}
          aria-invalid={error !== null}
          aria-describedby={selected.phoneHint ? 'phone-hint' : undefined}
        />
        {#if selected.phoneHint}
          <p id="phone-hint" class="vb-help">{selected.phoneHint}</p>
        {/if}
      </div>

      {#if error}
        <p class="vb-error" role="alert">{error}</p>
      {/if}

      <button
        type="submit"
        class="vb-btn vb-btn--primary"
        disabled={busy || token === null || phone.trim() === '' || waitSeconds > 0}
      >
        {busy ? fr.connexion.sending : fr.connexion.send}
      </button>
      {#if token === null && !busy}
        <p class="vb-help" aria-live="polite">{fr.connexion.securityPending}</p>
      {/if}
      {#if waitSeconds > 0}
        <p class="vb-help" aria-live="polite">{fr.connexion.resendIn(formatWait(waitSeconds))}</p>
      {/if}
    </form>
  {:else if challenge}
    <p class="vb-muted">{fr.connexion.codeSentTo(challenge.phoneMasked)}</p>
    <form onsubmit={verify} novalidate>
      <div class="field">
        <label class="vb-label" for="code">{fr.connexion.codeLabel}</label>
        <input
          id="code"
          class="vb-input code"
          type="text"
          inputmode="numeric"
          autocomplete="one-time-code"
          maxlength="6"
          pattern="[0-9]*"
          required
          bind:this={codeInput}
          bind:value={code}
          aria-invalid={error !== null}
        />
      </div>

      {#if error}
        <p class="vb-error" role="alert">{error}</p>
      {/if}

      <button
        type="submit"
        class="vb-btn vb-btn--primary"
        disabled={busy || !/^[0-9]{6}$/.test(code)}
      >
        {busy ? fr.connexion.verifying : fr.connexion.verify}
      </button>
    </form>

    <div class="secondary">
      <button
        type="button"
        class="vb-btn vb-btn--ghost"
        disabled={busy || token === null || waitSeconds > 0}
        onclick={() => send()}
      >
        {fr.connexion.resend}
      </button>
      {#if waitSeconds > 0}
        <p class="vb-help" aria-live="polite">{fr.connexion.resendIn(formatWait(waitSeconds))}</p>
      {/if}
      <button type="button" class="vb-btn vb-btn--ghost" disabled={busy} onclick={changeNumber}>
        {fr.connexion.changeNumber}
      </button>
    </div>
  {/if}

  <LegalNotice />
</main>

<style>
  .auth {
    flex: 1;
    width: 100%;
    max-width: 440px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 24px 20px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  h1 {
    margin: 8px 0 0;
    font-size: 1.5rem;
    line-height: 1.25;
  }
  p {
    margin: 0;
  }
  form,
  .secondary {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .secondary {
    margin-top: 8px;
  }
  .secondary :global(.vb-btn:disabled) {
    opacity: 0.55;
    cursor: not-allowed;
  }
  .code {
    letter-spacing: 0.4em;
    text-align: center;
    font-variant-numeric: tabular-nums;
  }
</style>
