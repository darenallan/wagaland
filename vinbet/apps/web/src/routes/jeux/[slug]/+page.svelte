<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import type { Component } from 'svelte';
  import type { Game } from '@vinbet/shared/schemas';
  import { fetchGame } from '#lib/api/games.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import StatePanel from '#lib/components/StatePanel.svelte';
  import { resolveEngine } from '#lib/engines/index.ts';
  import { fr } from '#lib/i18n/fr.ts';

  type View =
    | { state: 'loading' }
    | { state: 'notFound' }
    | { state: 'error'; message: string }
    | { state: 'comingSoon'; game: Game }
    | { state: 'maintenance'; game: Game }
    | { state: 'engine'; game: Game; Engine: Component<{ game: Game }> };

  let view = $state<View>({ state: 'loading' });
  const slug = $derived(page.params.slug ?? '');
  let current: AbortController | null = null;

  /** Charge le jeu ; une requête précédente encore en vol est annulée (changement de slug, « Réessayer »). */
  async function load(target: string): Promise<void> {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    // Fonction (et non lecture directe) : l'état change pendant les `await`, TypeScript ne peut pas le deviner.
    const stale = () => controller.signal.aborted;
    view = { state: 'loading' };
    try {
      const game = await fetchGame(target, controller.signal);
      if (stale()) return;
      if (game.status === 'maintenance') {
        view = { state: 'maintenance', game };
        return;
      }
      // Un engine_type inconnu (ou un jeu pas encore live) ne casse jamais la page : repli « Bientôt disponible ».
      const loader = game.status === 'live' ? resolveEngine(game.engineType) : null;
      if (loader === null) {
        view = { state: 'comingSoon', game };
        return;
      }
      const module = await loader();
      if (!stale()) view = { state: 'engine', game, Engine: module.default };
    } catch (err) {
      if (stale()) return;
      if (err instanceof ApiClientError && err.status === 404) view = { state: 'notFound' };
      else if (err instanceof ApiClientError) view = { state: 'error', message: err.message };
      else view = { state: 'error', message: fr.jeu.engineError };
    }
  }

  $effect(() => {
    void load(slug);
    return () => {
      current?.abort();
    };
  });

  const title = $derived(
    view.state === 'comingSoon' || view.state === 'maintenance' || view.state === 'engine'
      ? view.game.name
      : view.state === 'notFound'
        ? fr.jeu.notFound
        : fr.brand.name,
  );
</script>

<svelte:head>
  <title>{title} · {fr.brand.name}</title>
</svelte:head>

<main class="game">
  <a class="back" href={resolve('/')}>{fr.jeu.back}</a>

  {#if view.state === 'loading'}
    <p class="vb-muted" role="status">{fr.jeu.loading}</p>
  {:else if view.state === 'notFound'}
    <h1>{fr.jeu.notFound}</h1>
    <p class="vb-muted">{fr.jeu.notFoundText}</p>
  {:else if view.state === 'error'}
    <StatePanel kind="error" message={view.message} onRetry={() => void load(slug)} />
  {:else if view.state === 'engine'}
    <h1>{view.game.name}</h1>
    <view.Engine game={view.game} />
  {:else}
    <h1>{view.game.name}</h1>
    <p class="vb-muted">{view.game.tagline}</p>
    <section class="vb-surface notice" aria-labelledby="state-title">
      {#if view.state === 'maintenance'}
        <h2 id="state-title">{fr.jeu.maintenance}</h2>
        <p>{fr.jeu.maintenanceText}</p>
      {:else}
        <h2 id="state-title">{fr.jeu.comingSoon}</h2>
        <p>{fr.jeu.comingSoonText}</p>
      {/if}
    </section>
  {/if}
</main>

<style>
  .game {
    flex: 1;
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 20px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .back {
    color: var(--vb-text);
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  h1 {
    margin: 0;
    font-size: 1.75rem;
  }
  p {
    margin: 0;
  }
  .notice {
    border-radius: 12px;
    padding: 16px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .notice h2 {
    margin: 0;
    font-size: 1.125rem;
  }
</style>
