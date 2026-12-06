<script lang="ts">
  import wordmark from '#lib/assets/wordmark.svg?raw';
  import { fr } from '#lib/i18n/fr.ts';
</script>

<svelte:head>
  <title>{fr.brand.name}</title>
</svelte:head>

<main class="home">
  <!-- Logo : SVG statique de notre propre dépôt, colorié par les variables --vb-* du thème. -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- SVG statique de notre dépôt, jamais une entrée utilisateur -->
  <div class="logo" aria-hidden="true">{@html wordmark}</div>
  <h1 class="sr-only">{fr.brand.name}</h1>
  <p class="vb-muted soon">{fr.home.soon}</p>
</main>

<style>
  .home {
    flex: 1;
    display: grid;
    place-content: center;
    justify-items: center;
    gap: 16px;
    padding: 24px;
    text-align: center;
  }
  .logo {
    width: min(70vw, 360px);
  }
  .logo :global(svg) {
    display: block;
    width: 100%;
    height: auto;
  }
  .soon {
    margin: 0;
    font-size: 1.125rem;
  }
  .sr-only {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
</style>
