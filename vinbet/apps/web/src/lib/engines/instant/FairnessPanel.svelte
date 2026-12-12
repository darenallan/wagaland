<script lang="ts">
  import { resolve } from '$app/paths';
  import { isValidClientSeed } from '@vinbet/shared/games/crash';
  import { ApiClientError } from '#lib/api/client.ts';
  import { rotateSeeds, saveClientSeed } from '#lib/api/instant.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { errorMessage, type InstantController } from './controller.svelte.ts';

  /**
   * Panneau « Équité » (replié par défaut) : engagement publié avant le pari, graine client modifiable, rotation
   * qui révèle l'ancienne graine du serveur. La graine du serveur de la série ACTIVE n'est jamais affichée.
   */
  let { ctrl }: { ctrl: InstantController } = $props();

  let seedText = $state('');
  let seedTouched = $state(false);
  let busy = $state<'save' | 'rotate' | null>(null);
  let message = $state<string | null>(null);
  let problem = $state<string | null>(null);
  let revealed = $state<{ index: number; serverSeed: string; bets: number } | null>(null);
  let rotationKey: string | null = null;
  const id = $props.id();

  $effect(() => {
    if (ctrl.seed && !seedTouched) seedText = ctrl.seed.clientSeed;
  });

  const seedValid = $derived(isValidClientSeed(seedText));

  async function save(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    seedTouched = true;
    message = null;
    problem = null;
    if (!seedValid || busy) return;
    busy = 'save';
    try {
      ctrl.seed = await saveClientSeed(seedText);
      seedTouched = false;
      message = fr.equite.saved;
    } catch (err) {
      problem = errorMessage(err);
    } finally {
      busy = null;
    }
  }

  async function rotate(): Promise<void> {
    if (busy) return;
    busy = 'rotate';
    message = null;
    problem = null;
    rotationKey ??= crypto.randomUUID();
    try {
      const res = await rotateSeeds(rotationKey);
      rotationKey = null;
      ctrl.seed = res.current;
      seedTouched = false;
      revealed = {
        index: res.revealed.index,
        serverSeed: res.revealed.serverSeed,
        bets: res.revealed.bets,
      };
    } catch (err) {
      if (!(err instanceof ApiClientError && err.code === 'network_error')) rotationKey = null;
      problem = errorMessage(err);
    } finally {
      busy = null;
    }
  }
  /** Chemin résolu (base de l'application) + paramètre de requête : `resolve()` ne gère que le chemin. */
  const verifyHref = $derived(`${resolve('/verifier')}?jeu=${encodeURIComponent(ctrl.slug)}`);
</script>

<details class="fair vb-surface">
  <summary>{fr.equite.title}</summary>
  <div class="body">
    <p class="vb-muted">{fr.equite.explain}</p>
    {#if ctrl.seed}
      <p class="label">{fr.equite.index(ctrl.seed.index)}</p>
      <p class="label">{fr.equite.commitment}</p>
      <code class="hash" data-testid="commitment">{ctrl.seed.commitment}</code>
      <p class="vb-muted">{fr.equite.nonce(ctrl.seed.nextNonce)}</p>

      <form onsubmit={save} novalidate>
        <label class="vb-label" for={`${id}-seed`}>{fr.equite.clientSeed}</label>
        <input
          id={`${id}-seed`}
          class="vb-input"
          autocomplete="off"
          spellcheck="false"
          maxlength="32"
          bind:value={seedText}
          oninput={() => {
            seedTouched = true;
          }}
          aria-invalid={seedTouched && !seedValid}
          aria-describedby={`${id}-seed-help`}
        />
        <p id={`${id}-seed-help`} class="vb-help" class:vb-error={seedTouched && !seedValid}>
          {seedTouched && !seedValid ? fr.equite.clientSeedInvalid : fr.equite.clientSeedHelp}
        </p>
        <button type="submit" class="vb-btn vb-btn--ghost" disabled={busy !== null}>
          {busy === 'save' ? fr.equite.saving : fr.equite.save}
        </button>
      </form>

      <div class="rotate">
        <button
          type="button"
          class="vb-btn vb-btn--ghost"
          disabled={busy !== null || ctrl.seed.hasOpenBet}
          onclick={() => void rotate()}
        >
          {busy === 'rotate' ? fr.equite.rotating : fr.equite.rotate}
        </button>
        <p class="vb-help">
          {ctrl.seed.hasOpenBet ? fr.instant.errors.seed_in_use : fr.equite.rotateHelp}
        </p>
      </div>
    {/if}
    {#if message}<p role="status">{message}</p>{/if}
    {#if problem}<p class="vb-error" role="alert">{problem}</p>{/if}
    {#if revealed}
      <div role="status" class="revealed">
        <p class="label">{fr.equite.revealed(revealed.index)}</p>
        <code class="hash" data-testid="revealed-seed">{revealed.serverSeed}</code>
        <p class="vb-muted">{fr.equite.revealedBets(revealed.bets)}</p>
        <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- chemin résolu par resolve() + paramètre de requête -->
        <a class="vb-btn vb-btn--ghost" href={verifyHref}>
          {fr.equite.verifyLink}
        </a>
      </div>
    {/if}
  </div>
</details>

<style>
  .fair {
    border-radius: 12px;
    padding: 12px 16px;
  }
  summary {
    cursor: pointer;
    min-height: 44px;
    display: flex;
    align-items: center;
    font-weight: 700;
  }
  .body {
    display: flex;
    flex-direction: column;
    gap: 8px;
    padding-top: 8px;
  }
  .body p {
    margin: 0;
  }
  .label {
    font-weight: 600;
  }
  .hash {
    overflow-wrap: anywhere;
    font-size: 0.8125rem;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  .rotate,
  .revealed {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
  a.vb-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    text-decoration: none;
    align-self: flex-start;
  }
</style>
