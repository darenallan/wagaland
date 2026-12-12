<script lang="ts">
  import type { Game } from '@vinbet/shared/schemas';
  import { initialOf } from '#lib/format/initial.ts';

  let { game }: { game: Pick<Game, 'name' | 'thumbnailPath'> } = $props();
  let broken = $state(false);
</script>

<!-- Vignette décorative (le nom est affiché juste dessous) : réelle si fournie, sinon provisoire générée. -->
<div class="thumb" aria-hidden="true">
  {#if game.thumbnailPath && !broken}
    <img
      src={game.thumbnailPath}
      alt=""
      loading="lazy"
      decoding="async"
      onerror={() => {
        broken = true;
      }}
    />
  {:else}
    <span class="initial">{initialOf(game.name)}</span>
  {/if}
</div>

<style>
  .thumb {
    aspect-ratio: 4 / 3;
    width: 100%;
    display: grid;
    place-items: center;
    overflow: hidden;
    background: var(--vb-border);
    color: var(--vb-text);
  }
  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
    display: block;
  }
  .initial {
    font-size: 3rem;
    font-weight: 800;
    line-height: 1;
  }
</style>
