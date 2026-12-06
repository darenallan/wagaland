<script lang="ts">
  import wordmark from '#lib/assets/wordmark.svg?raw';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';

  let busy = $state(false);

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
  <!-- Logo : SVG statique de notre propre dépôt, colorié par les variables --vb-* du thème. -->
  <!-- eslint-disable-next-line svelte/no-at-html-tags -- SVG statique de notre dépôt, jamais une entrée utilisateur -->
  <div class="logo" aria-hidden="true">{@html wordmark}</div>
  <h1 class="greeting">{fr.home.greeting(session.user?.firstName ?? '')}</h1>
  <p class="vb-muted soon">{fr.home.soon}</p>
  <button type="button" class="vb-btn vb-btn--ghost" disabled={busy} onclick={logout}>
    {busy ? fr.home.loggingOut : fr.home.logout}
  </button>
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
  .greeting {
    margin: 0;
    font-size: 1.5rem;
  }
  .soon {
    margin: 0;
    font-size: 1.125rem;
  }
</style>
