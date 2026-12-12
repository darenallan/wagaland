<script lang="ts">
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import type { Deposit, Wallet } from '@vinbet/shared/schemas';
  import { confirmDepositOtp, fetchDeposit, refreshDeposit } from '#lib/api/deposits.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import { fetchWallet } from '#lib/api/wallet.ts';
  import DepositStatus from '#lib/components/DepositStatus.svelte';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import { isLongWait, pollDelay, refreshDue } from '#lib/deposit/polling.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { onMount } from 'svelte';

  const id = $derived(page.params.id ?? '');

  let deposit = $state<Deposit | null>(null);
  let wallet = $state<Wallet | null>(null);
  let notFound = $state(false);
  let loadError = $state<string | null>(null);
  let unstable = $state(false);
  let checking = $state(false);
  let confirming = $state(false);
  let otpError = $state<string | null>(null);
  let otpExceeded = $state(false);
  let elapsed = $state(0);

  const startedAt = Date.now();
  let lastRefresh = startedAt;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let stopped = false;
  const controller = new AbortController();

  function isFinal(d: Deposit | null): boolean {
    return d !== null && d.status !== 'PENDING';
  }

  function apply(next: Deposit): void {
    const wasFinal = isFinal(deposit);
    deposit = next;
    unstable = false;
    loadError = null;
    if (next.status === 'CREDITED' && !wasFinal) {
      // Le nouveau solde est RELU (jamais calculé).
      void fetchWallet(controller.signal).then(
        (w) => {
          wallet = w;
        },
        () => undefined,
      );
    }
  }

  function schedule(): void {
    clearTimeout(timer);
    if (stopped || isFinal(deposit) || notFound || document.hidden) return;
    timer = setTimeout(() => void poll(), pollDelay(Date.now() - startedAt));
  }

  /** Un tour d'interrogation : `refresh` toutes les 15 s (jamais en parallèle d'un `GET`), sinon `GET`. */
  async function poll(): Promise<void> {
    if (stopped || inFlight || document.hidden) return;
    inFlight = true;
    elapsed = Date.now() - startedAt;
    try {
      const nowMs = Date.now();
      if (deposit?.status === 'PENDING' && refreshDue(nowMs, lastRefresh)) {
        lastRefresh = nowMs;
        apply(await refreshDeposit(id, controller.signal));
      } else {
        apply(await fetchDeposit(id, controller.signal));
      }
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiClientError && err.status === 404) {
        notFound = true;
        stopped = true;
        return;
      }
      // Un état valide est connu : on le garde, sans erreur bruyante. Sinon, message + « Réessayer ».
      if (deposit === null && !(err instanceof ApiClientError && err.code === 'network_error')) {
        loadError = err instanceof ApiClientError ? err.message : fr.errors.unknown;
        stopped = true;
        return;
      }
      unstable = true;
    } finally {
      inFlight = false;
    }
    schedule();
  }

  async function checkNow(): Promise<void> {
    if (checking || stopped) return;
    checking = true;
    try {
      lastRefresh = Date.now();
      apply(await refreshDeposit(id, controller.signal));
    } catch (err) {
      if (!controller.signal.aborted)
        unstable = !(err instanceof ApiClientError && err.status === 404);
    } finally {
      checking = false;
    }
    schedule();
  }

  async function confirm(otp: string): Promise<void> {
    if (confirming) return;
    confirming = true;
    otpError = null;
    try {
      apply(await confirmDepositOtp(id, otp));
    } catch (err) {
      if (err instanceof ApiClientError) {
        otpExceeded = err.code === 'otp_attempts_exceeded';
        otpError = err.message;
      } else {
        otpError = fr.errors.unknown;
      }
    } finally {
      confirming = false;
    }
    schedule();
  }

  function retryLoad(): void {
    loadError = null;
    stopped = false;
    void poll();
  }

  onMount(() => {
    void poll();
    const onVisibility = (): void => {
      if (document.hidden) clearTimeout(timer);
      else if (!stopped && !isFinal(deposit)) void poll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
      document.removeEventListener('visibilitychange', onVisibility);
    };
  });
</script>

<svelte:head>
  <title>{fr.suivi.title} · {fr.brand.name}</title>
</svelte:head>

<main class="tracking" data-surface="light">
  <a class="back" href={resolve('/portefeuille')}>{fr.suivi.back}</a>

  {#if notFound}
    <h1 class="title">{fr.suivi.notFoundTitle}</h1>
    <p class="vb-muted">{fr.suivi.notFoundText}</p>
  {:else if loadError !== null}
    <StatePanel kind="error" message={loadError} onRetry={retryLoad} />
  {:else if deposit === null}
    <p class="vb-muted" role="status">{fr.suivi.loading}</p>
  {:else}
    <DepositStatus
      {deposit}
      {wallet}
      longWait={isLongWait(elapsed)}
      {unstable}
      {checking}
      {confirming}
      {otpError}
      {otpExceeded}
      onRefresh={() => void checkNow()}
      onConfirmOtp={(otp: string) => void confirm(otp)}
    />
  {/if}
</main>

<style>
  .tracking {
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
  p {
    margin: 0;
  }
</style>
