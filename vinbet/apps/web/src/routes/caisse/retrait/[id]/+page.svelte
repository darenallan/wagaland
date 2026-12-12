<script lang="ts">
  import { page } from '$app/state';
  import { resolve } from '$app/paths';
  import type { Wallet, Withdrawal } from '@vinbet/shared/schemas';
  import { ApiClientError } from '#lib/api/client.ts';
  import { fetchWallet } from '#lib/api/wallet.ts';
  import { cancelWithdrawal, fetchWithdrawal } from '#lib/api/withdrawals.ts';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import WithdrawalStatus from '#lib/components/WithdrawalStatus.svelte';
  import { fr } from '#lib/i18n/fr.ts';
  import { isActivePhase, pollDelay } from '#lib/withdrawal/polling.ts';
  import { onMount } from 'svelte';

  const id = $derived(page.params.id ?? '');

  let withdrawal = $state<Withdrawal | null>(null);
  let wallet = $state<Wallet | null>(null);
  let notFound = $state(false);
  let loadError = $state<string | null>(null);
  let unstable = $state(false);
  let cancelling = $state(false);
  let cancelError = $state<string | null>(null);

  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlight = false;
  let stopped = false;
  const controller = new AbortController();

  function isFinal(w: Withdrawal | null): boolean {
    return w !== null && !isActivePhase(w.phase);
  }

  function apply(next: Withdrawal): void {
    const wasPaid = withdrawal?.phase === 'paid';
    withdrawal = next;
    unstable = false;
    loadError = null;
    // Le solde (nouveau, ou remboursé) est RELU, jamais calculé.
    if (!wasPaid && (next.phase === 'paid' || next.phase === 'returned')) {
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
    if (stopped || isFinal(withdrawal) || notFound || document.hidden) return;
    timer = setTimeout(() => void poll(), pollDelay(Date.now() - startedAt));
  }

  /** Un tour d'interrogation : un simple `GET` (aucun appel du joueur au relais, doc 11 § 2 quinquies). */
  async function poll(): Promise<void> {
    if (stopped || inFlight || document.hidden) return;
    inFlight = true;
    try {
      apply(await fetchWithdrawal(id, controller.signal));
    } catch (err) {
      if (controller.signal.aborted) return;
      if (err instanceof ApiClientError && err.status === 404) {
        notFound = true;
        stopped = true;
        return;
      }
      // Un état valide est connu : on le garde, sans erreur bruyante. Sinon, message + « Réessayer ».
      if (withdrawal === null && !(err instanceof ApiClientError && err.code === 'network_error')) {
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

  async function cancel(): Promise<void> {
    if (cancelling || withdrawal === null) return;
    cancelling = true;
    cancelError = null;
    try {
      apply(await cancelWithdrawal(id));
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'withdrawal_not_cancellable') {
        // Le retrait a déjà avancé : on relit son état réel.
        cancelError = err.message;
        void poll();
      } else {
        cancelError = err instanceof ApiClientError ? err.message : fr.errors.unknown;
      }
    } finally {
      cancelling = false;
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
      else if (!stopped && !isFinal(withdrawal)) void poll();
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
  <title>{fr.suiviRetrait.title} · {fr.brand.name}</title>
</svelte:head>

<main class="tracking" data-surface="light">
  <a class="back" href={resolve('/portefeuille')}>{fr.suiviRetrait.back}</a>

  {#if notFound}
    <h1 class="title">{fr.suiviRetrait.notFoundTitle}</h1>
    <p class="vb-muted">{fr.suiviRetrait.notFoundText}</p>
  {:else if loadError !== null}
    <StatePanel kind="error" message={loadError} onRetry={retryLoad} />
  {:else if withdrawal === null}
    <p class="vb-muted" role="status">{fr.suiviRetrait.loading}</p>
  {:else}
    <WithdrawalStatus
      {withdrawal}
      {wallet}
      {unstable}
      {cancelling}
      {cancelError}
      onCancel={() => void cancel()}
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
