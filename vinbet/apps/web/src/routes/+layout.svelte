<script lang="ts">
  import { goto } from '$app/navigation';
  import { page } from '$app/state';
  import { setUnauthenticatedHandler } from '#lib/api/client.ts';
  import { onMount, type Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  // Un 401 renvoie vers l'écran de connexion (livré en L1), sauf si l'on y est déjà.
  onMount(() => {
    setUnauthenticatedHandler(() => {
      if (page.url.pathname === '/connexion') return;
      // La route /connexion est livrée en L1 : resolve() ne peut pas encore la typer.
      // eslint-disable-next-line svelte/no-navigation-without-resolve
      void goto('/connexion');
    });
    return () => setUnauthenticatedHandler(null);
  });
</script>

<div class="shell">
  {@render children()}
</div>

<style>
  :global(html) {
    -webkit-text-size-adjust: 100%;
  }
  :global(.vb-root) {
    display: contents;
  }
  :global(body) {
    margin: 0;
    min-height: 100dvh;
    font-family:
      system-ui,
      -apple-system,
      'Segoe UI',
      Roboto,
      sans-serif;
    line-height: 1.5;
  }
  .shell {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
</style>
