<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { fr } from '#lib/i18n/fr.ts';

  const notFound = $derived(page.status === 404);
</script>

<svelte:head>
  <title
    >{notFound ? fr.errorPage.notFoundTitle : fr.errorPage.genericTitle} · {fr.brand.name}</title
  >
</svelte:head>

<main class="error">
  <h1>{notFound ? fr.errorPage.notFoundTitle : fr.errorPage.genericTitle}</h1>
  <p class="vb-muted">{notFound ? fr.errorPage.notFoundText : fr.errorPage.genericText}</p>
  <a class="vb-btn vb-btn--primary home" href={resolve('/')}>{fr.errorPage.home}</a>
</main>

<style>
  .error {
    flex: 1;
    width: 100%;
    max-width: 440px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 40px 20px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  h1 {
    margin: 0;
    font-size: 1.5rem;
  }
  p {
    margin: 0;
  }
  .home {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    align-self: flex-start;
  }
</style>
