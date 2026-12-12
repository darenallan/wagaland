<script lang="ts">
  import { resolve } from '$app/paths';
  import type { Game } from '@vinbet/shared/schemas';
  import { fr } from '#lib/i18n/fr.ts';
  import Badge from './Badge.svelte';
  import GameThumb from './GameThumb.svelte';

  let { game }: { game: Game } = $props();
</script>

<!-- Toute la carte est le lien (cible tactile ≥ 44 px). -->
<a class="card vb-surface" href={resolve('/jeux/[slug]', { slug: game.slug })}>
  <GameThumb {game} />
  <div class="body">
    <h3 class="name">{game.name}</h3>
    <p class="tagline vb-muted">{game.tagline}</p>
    <div class="state">
      {#if game.status === 'live'}
        <span class="play">{fr.catalogue.play}</span>
      {:else}
        <Badge label={fr.catalogue.status[game.status]} />
      {/if}
    </div>
  </div>
</a>

<style>
  .card {
    display: flex;
    flex-direction: column;
    height: 100%;
    box-sizing: border-box;
    border-radius: 12px;
    overflow: hidden;
    color: inherit;
    text-decoration: none;
  }
  .card:hover,
  .card:focus-visible {
    border-color: var(--vb-text);
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 12px;
    flex: 1;
  }
  .name {
    margin: 0;
    font-size: 1.0625rem;
    line-height: 1.25;
  }
  .tagline {
    margin: 0;
    font-size: 0.875rem;
    display: -webkit-box;
    -webkit-line-clamp: 2;
    line-clamp: 2;
    -webkit-box-orient: vertical;
    overflow: hidden;
  }
  .state {
    margin-top: auto;
    padding-top: 6px;
  }
  .play {
    display: inline-block;
    font-weight: 700;
    color: var(--vb-accent);
  }
</style>
