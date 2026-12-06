<script lang="ts">
  import { completeProfile } from '#lib/api/auth.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import LegalNotice from '#lib/components/LegalNotice.svelte';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';

  let firstName = $state('');
  let lastName = $state('');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let invalidFields = $state<string[]>([]);

  async function submit(event: Event): Promise<void> {
    event.preventDefault();
    if (busy) return;
    busy = true;
    error = null;
    invalidFields = [];
    try {
      session.setUser(await completeProfile({ firstName, lastName })); // le garde redirige vers /
    } catch (err) {
      if (err instanceof ApiClientError && err.code === 'validation_failed') {
        const fields = err.details?.fields;
        invalidFields = Array.isArray(fields) ? fields.map(String) : [];
        error = fr.bienvenue.invalidName;
      } else {
        error = err instanceof ApiClientError ? err.message : fr.errors.unknown;
      }
    } finally {
      busy = false;
    }
  }
</script>

<svelte:head>
  <title>{fr.bienvenue.title} · {fr.brand.name}</title>
</svelte:head>

<main class="welcome">
  <h1>{fr.bienvenue.heading}</h1>
  <p class="vb-muted">{fr.bienvenue.intro}</p>

  <form onsubmit={submit} novalidate>
    <div class="field">
      <label class="vb-label" for="firstName">{fr.bienvenue.firstNameLabel}</label>
      <input
        id="firstName"
        class="vb-input"
        type="text"
        autocomplete="given-name"
        maxlength="60"
        required
        bind:value={firstName}
        aria-invalid={invalidFields.includes('firstName')}
      />
    </div>
    <div class="field">
      <label class="vb-label" for="lastName">{fr.bienvenue.lastNameLabel}</label>
      <input
        id="lastName"
        class="vb-input"
        type="text"
        autocomplete="family-name"
        maxlength="60"
        required
        bind:value={lastName}
        aria-invalid={invalidFields.includes('lastName')}
      />
      <p class="vb-help">{fr.bienvenue.nameHelp}</p>
    </div>

    {#if error}
      <p class="vb-error" role="alert">{error}</p>
    {/if}

    <button
      type="submit"
      class="vb-btn vb-btn--primary"
      disabled={busy || firstName.trim() === '' || lastName.trim() === ''}
    >
      {busy ? fr.bienvenue.submitting : fr.bienvenue.submit}
    </button>
  </form>

  <LegalNotice />
</main>

<style>
  .welcome {
    flex: 1;
    width: 100%;
    max-width: 440px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 24px 20px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  h1 {
    margin: 8px 0 0;
    font-size: 1.5rem;
    line-height: 1.25;
  }
  p {
    margin: 0;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
</style>
