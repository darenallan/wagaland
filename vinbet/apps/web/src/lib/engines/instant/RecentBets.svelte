<script lang="ts">
  import { resolve } from '$app/paths';
  import { formatXof } from '@vinbet/shared/money';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import type { InstantController } from './controller.svelte.ts';

  let { ctrl }: { ctrl: InstantController } = $props();
  /** Chemin résolu (base de l'application) + paramètre de requête : `resolve()` ne gère que le chemin. */
  const verifyHref = $derived(`${resolve('/verifier')}?jeu=${encodeURIComponent(ctrl.slug)}`);
</script>

<section aria-labelledby="recent-title" class="recent">
  <h2 id="recent-title">{fr.instant.historyTitle}</h2>
  {#if ctrl.history.length === 0}
    <p class="vb-muted">{fr.instant.historyEmpty}</p>
  {:else}
    <ul>
      {#each ctrl.history as item (item.id)}
        <li class:lost={item.status === 'LOST'}>
          {fr.instant.historyItem(
            fr.instant.status[item.status],
            formatXof(item.stake),
            formatM100(item.m100),
          )}
        </li>
      {/each}
    </ul>
  {/if}
  <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- chemin résolu par resolve() + paramètre de requête -->
  <a class="vb-btn vb-btn--ghost" href={verifyHref}>
    {fr.instant.verifyMine}
  </a>
</section>

<style>
  .recent {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  h2 {
    margin: 0;
    font-size: 1rem;
  }
  p {
    margin: 0;
  }
  ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 6px;
    font-variant-numeric: tabular-nums;
  }
  li {
    border-left: 4px solid var(--vb-accent);
    padding: 6px 10px;
  }
  li.lost {
    border-left-color: var(--vb-danger);
  }
  a.vb-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    align-self: flex-start;
  }
</style>
