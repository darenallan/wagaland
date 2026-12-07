<script lang="ts">
  import type { Game } from '@vinbet/shared/schemas';
  import { fetchGames } from '#lib/api/games.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import GameCard from '#lib/components/GameCard.svelte';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';
  import { onMount } from 'svelte';
  import { resolve } from '$app/paths';

  type View =
    { state: 'loading' } | { state: 'ready'; games: Game[] } | { state: 'error'; message: string };

  let view = $state<View>({ state: 'loading' });
  let busy = $state(false);
  // Squelette : nombre de cartes fantômes affichées pendant le chargement (pur visuel).
  const SKELETONS = [0, 1, 2, 3];

  async function load(): Promise<void> {
    view = { state: 'loading' };
    try {
      view = { state: 'ready', games: await fetchGames() };
    } catch (err) {
      view = {
        state: 'error',
        message: err instanceof ApiClientError ? err.message : fr.errors.unknown,
      };
    }
  }

  onMount(() => {
    void load();
  });

  async function logout(): Promise<void> {
    busy = true;
    try {
      await session.logout();
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{fr.brand.name}</title>
</svelte:head>

<main class="home">
  <header class="top">
    <h1 class="greeting">{fr.home.greeting(session.user?.firstName ?? '')}</h1>
    <nav class="actions" aria-label={fr.home.accountNav}>
      <a class="vb-btn vb-btn--ghost" href={resolve('/portefeuille')}>{fr.home.wallet}</a>
      <button type="button" class="vb-btn vb-btn--ghost" disabled={busy} onclick={logout}>
        {busy ? fr.home.loggingOut : fr.home.logout}
      </button>
    </nav>
  </header>

  <section aria-labelledby="catalogue-title">
    <h2 id="catalogue-title" class="section">{fr.catalogue.heading}</h2>

    {#if view.state === 'loading'}
      <p class="sr-only" role="status">{fr.catalogue.loading}</p>
      <ul class="grid" aria-hidden="true">
        {#each SKELETONS as n (n)}
          <li class="skeleton vb-surface"></li>
        {/each}
      </ul>
    {:else if view.state === 'error'}
      <StatePanel kind="error" message={view.message} onRetry={() => void load()} />
    {:else if view.games.length === 0}
      <StatePanel kind="empty" message={fr.catalogue.empty} />
    {:else}
      <ul class="grid">
        {#each view.games as game (game.id)}
          <li><GameCard {game} /></li>
        {/each}
      </ul>
    {/if}
  </section>
</main>

<style>
  .home {
    flex: 1;
    width: 100%;
    max-width: 1100px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 20px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 24px;
  }
  .top {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    flex-wrap: wrap;
  }
  .actions {
    display: flex;
    align-items: center;
    gap: 8px;
    flex-wrap: wrap;
  }
  .greeting {
    margin: 0;
    font-size: 1.5rem;
  }
  .section {
    margin: 0 0 12px;
    font-size: 1.125rem;
  }
  .grid {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 16px;
  }
  @media (min-width: 640px) {
    .grid {
      grid-template-columns: repeat(3, minmax(0, 1fr));
    }
  }
  @media (min-width: 1024px) {
    .grid {
      grid-template-columns: repeat(4, minmax(0, 1fr));
    }
  }
  .skeleton {
    aspect-ratio: 3 / 4;
    border-radius: 12px;
  }
</style>
