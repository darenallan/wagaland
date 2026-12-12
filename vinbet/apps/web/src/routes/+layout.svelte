<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { setUnauthenticatedHandler } from '#lib/api/client.ts';
  import { redirectTarget } from '#lib/auth/guard.ts';
  import { depositIdOf, safeRedirectPath } from '#lib/auth/redirect.ts';
  import { session } from '#lib/stores/session.svelte.ts';
  import { onMount, type Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();

  // Un 401 en cours de navigation = session perdue : le garde ci-dessous renvoie vers /connexion.
  onMount(() => {
    setUnauthenticatedHandler(() => {
      session.clear();
    });
    void session.load();
    return () => {
      setUnauthenticatedHandler(null);
    };
  });

  // Règles de navigation (doc 06 § 1).
  const target = $derived(redirectTarget(session.guard, page.url.pathname));
  $effect(() => {
    if (!target) return;
    const here = page.url.pathname;
    if (target === '/connexion') {
      // Retour de SasPay sans session : on repasse par la connexion, puis on revient au suivi (doc 11 § 2 quater).
      const back = safeRedirectPath(here);
      /* eslint-disable svelte/no-navigation-without-resolve -- resolve() + paramètre interne validé */
      void goto(
        back === null
          ? resolve('/connexion')
          : `${resolve('/connexion')}?redirect=${encodeURIComponent(back)}`,
      );
      /* eslint-enable svelte/no-navigation-without-resolve */
      return;
    }
    if (target === '/' && here === '/connexion') {
      const id = depositIdOf(safeRedirectPath(page.url.searchParams.get('redirect')) ?? '');
      if (id !== null) {
        void goto(resolve('/caisse/depot/[id]', { id }));
        return;
      }
    }
    void goto(resolve(target));
  });
  // Aucune page protégée n'est montrée tant que la session n'est pas connue ou qu'une redirection est due.
  const ready = $derived(session.status !== 'loading' && target === null);
</script>

<div class="shell">
  {#if ready}
    {@render children()}
  {/if}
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
  :global(.sr-only) {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
  }
  .shell {
    min-height: 100dvh;
    display: flex;
    flex-direction: column;
  }
</style>
