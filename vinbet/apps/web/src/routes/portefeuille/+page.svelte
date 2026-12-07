<script lang="ts">
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import type { Wallet, WalletTransaction } from '@vinbet/shared/schemas';
  import { ApiClientError } from '#lib/api/client.ts';
  import { fetchTransactions, fetchWallet } from '#lib/api/wallet.ts';
  import BalanceCard from '#lib/components/BalanceCard.svelte';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import TransactionList from '#lib/components/TransactionList.svelte';
  import { fr } from '#lib/i18n/fr.ts';

  type WalletView =
    { state: 'loading' } | { state: 'ready'; wallet: Wallet } | { state: 'error'; message: string };
  type HistoryView =
    | { state: 'loading' }
    | { state: 'ready'; items: WalletTransaction[]; nextCursor: string | null }
    | { state: 'error'; message: string };

  // Le solde et l'historique vivent UNIQUEMENT dans l'état de ce composant (DF-32) : rien n'est stocké.
  let walletView = $state<WalletView>({ state: 'loading' });
  let history = $state<HistoryView>({ state: 'loading' });
  let loadingMore = $state(false);
  let moreError = $state<string | null>(null);
  let current: AbortController | null = null;

  function messageOf(err: unknown): string {
    return err instanceof ApiClientError ? err.message : fr.errors.unknown;
  }

  /** Charge solde et première page en parallèle ; un chargement précédent encore en vol est annulé. */
  async function load(): Promise<void> {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    const stale = () => controller.signal.aborted;
    walletView = { state: 'loading' };
    history = { state: 'loading' };
    moreError = null;
    await Promise.all([
      fetchWallet(controller.signal).then(
        (wallet) => {
          if (!stale()) walletView = { state: 'ready', wallet };
        },
        (err: unknown) => {
          if (!stale()) walletView = { state: 'error', message: messageOf(err) };
        },
      ),
      fetchTransactions({ signal: controller.signal }).then(
        (page) => {
          if (!stale())
            history = { state: 'ready', items: page.items, nextCursor: page.nextCursor };
        },
        (err: unknown) => {
          if (!stale()) history = { state: 'error', message: messageOf(err) };
        },
      ),
    ]);
  }

  function currentHistory(): HistoryView {
    return history;
  }

  async function loadMore(): Promise<void> {
    if (history.state !== 'ready' || history.nextCursor === null || loadingMore) return;
    const { nextCursor } = history;
    loadingMore = true;
    moreError = null;
    try {
      const page = await fetchTransactions({ cursor: nextCursor });
      // On ajoute à la suite ; en cas d'erreur, ce qui est déjà chargé reste affiché.
      // (Relecture via une fonction : l'état a pu être rechargé pendant l'attente.)
      const latest = currentHistory();
      if (latest.state === 'ready') {
        history = {
          state: 'ready',
          items: [...latest.items, ...page.items],
          nextCursor: page.nextCursor,
        };
      }
    } catch (err) {
      moreError = messageOf(err);
    } finally {
      loadingMore = false;
    }
  }

  onMount(() => {
    void load();
    return () => {
      current?.abort();
    };
  });

  const refreshing = $derived(walletView.state === 'loading' || history.state === 'loading');
</script>

<svelte:head>
  <title>{fr.portefeuille.title} · {fr.brand.name}</title>
</svelte:head>

<main class="wallet">
  <a class="back" href={resolve('/')}>{fr.portefeuille.back}</a>
  <h1 class="title">{fr.portefeuille.title}</h1>

  {#if walletView.state === 'loading'}
    <p class="vb-muted" role="status">{fr.portefeuille.loading}</p>
  {:else if walletView.state === 'error'}
    <StatePanel kind="error" message={walletView.message} onRetry={() => void load()} />
  {:else}
    <BalanceCard wallet={walletView.wallet} busy={refreshing} onRefresh={() => void load()} />
  {/if}

  <div class="actions">
    <a class="vb-btn vb-btn--primary action" href={resolve('/caisse/depot')}>
      {fr.portefeuille.deposit}
    </a>
    <a class="vb-btn vb-btn--ghost action" href={resolve('/caisse/retrait')}>
      {fr.portefeuille.withdraw}
    </a>
  </div>

  <section aria-labelledby="history-title">
    <h2 id="history-title" class="section">{fr.portefeuille.historyHeading}</h2>

    {#if history.state === 'loading'}
      <p class="vb-muted" role="status">{fr.portefeuille.historyLoading}</p>
    {:else if history.state === 'error'}
      <StatePanel kind="error" message={history.message} onRetry={() => void load()} />
    {:else if history.items.length === 0}
      <StatePanel kind="empty" message={fr.portefeuille.empty} />
    {:else}
      <TransactionList items={history.items} />
      {#if moreError !== null}
        <StatePanel kind="error" message={moreError} onRetry={() => void loadMore()} />
      {/if}
      {#if history.nextCursor !== null && moreError === null}
        <button
          type="button"
          class="vb-btn vb-btn--ghost more"
          disabled={loadingMore}
          onclick={() => void loadMore()}
        >
          {loadingMore ? fr.portefeuille.moreLoading : fr.portefeuille.more}
        </button>
      {/if}
    {/if}
  </section>
</main>

<style>
  .wallet {
    flex: 1;
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 20px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 20px;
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
  .more {
    margin-top: 12px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: 12px;
  }
  .action {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    box-sizing: border-box;
    text-decoration: none;
  }
</style>
