<script lang="ts">
  import { resolve } from '$app/paths';
  import { page } from '$app/state';
  import { commitmentOf, crashRound, SERVER_SEED_PATTERN } from '@vinbet/shared/games/crash';
  import type { Round } from '@vinbet/shared/schemas';
  import { fetchGames } from '#lib/api/games.ts';
  import { ApiClientError } from '#lib/api/client.ts';
  import { fetchRound, fetchRounds } from '#lib/api/rounds.ts';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { isRoundId, parseManual, type ManualFields } from '#lib/verifier/input.ts';
  import { onMount } from 'svelte';
  import MyBets from './MyBets.svelte';

  /**
   * Page publique « Vérifier une partie » (doc 11 § 2 sexies) : AUCUNE session requise, aucune donnée de joueur.
   * Le navigateur recalcule l'engagement et le résultat avec le code partagé (WebCrypto) : le serveur n'est
   * jamais cru sur parole.
   */
  interface Check {
    readonly nonce: number;
    readonly commitment: string;
    readonly serverSeed: string;
    readonly resultM100: number;
    readonly rtpBp: number;
    readonly capM100: number;
    readonly endedAt: string | null;
    readonly commitmentOk: boolean;
    readonly resultOk: boolean;
  }

  let roundText = $state(page.url.searchParams.get('round') ?? '');
  let busy = $state(false);
  let error = $state<string | null>(null);
  let check = $state<Check | null>(null);
  let recent = $state<Round[] | null>(null);
  let slugs: string[] = [];
  let manual = $state<ManualFields>({
    nonce: '',
    commitment: '',
    serverSeed: '',
    result: '',
    rtp: '97',
    cap: '1000',
  });
  let manualError = $state(false);
  let resultBox: HTMLElement | undefined = $state();

  async function compute(input: {
    nonce: number;
    commitment: string;
    serverSeed: string;
    resultM100: number;
    rtpBp: number;
    capM100: number;
    endedAt: string | null;
  }): Promise<Check> {
    const commitmentOk =
      SERVER_SEED_PATTERN.test(input.serverSeed) &&
      (await commitmentOf(input.serverSeed)) === input.commitment;
    const resultOk =
      SERVER_SEED_PATTERN.test(input.serverSeed) &&
      (await crashRound(input.serverSeed, input.nonce, input.rtpBp, input.capM100)).m100 ===
        input.resultM100;
    return { ...input, commitmentOk, resultOk };
  }

  async function gameSlugs(): Promise<string[]> {
    if (slugs.length === 0) {
      slugs = (await fetchGames()).filter((g) => g.engineType === 'crash').map((g) => g.slug);
    }
    return slugs;
  }

  async function verifyRound(id: string): Promise<void> {
    error = null;
    check = null;
    if (!isRoundId(id)) {
      error = fr.verifier.roundInvalid;
      return;
    }
    busy = true;
    try {
      let found: Round | null = null;
      for (const slug of await gameSlugs()) {
        try {
          found = await fetchRound(slug, id.trim().toLowerCase());
          break;
        } catch (err) {
          if (!(err instanceof ApiClientError && err.status === 404)) throw err;
        }
      }
      if (found === null) {
        error = fr.verifier.notFound;
        return;
      }
      check = await compute({ ...found, endedAt: found.endedAt });
    } catch {
      error = fr.verifier.loadError;
    } finally {
      busy = false;
      resultBox?.focus();
    }
  }

  async function verifyManual(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    error = null;
    check = null;
    const parsed = parseManual(manual);
    manualError = parsed === null;
    if (parsed === null) return;
    busy = true;
    try {
      check = await compute({ ...parsed, endedAt: null });
    } finally {
      busy = false;
      resultBox?.focus();
    }
  }

  onMount(() => {
    void (async () => {
      try {
        const lists = await Promise.all((await gameSlugs()).map((s) => fetchRounds(s)));
        recent = lists
          .flat()
          .sort((a, b) => Date.parse(b.endedAt) - Date.parse(a.endedAt))
          .slice(0, 20);
      } catch {
        recent = [];
      }
    })();
    if (isRoundId(roundText)) void verifyRound(roundText);
  });
</script>

<svelte:head>
  <title>{fr.verifier.title} · {fr.brand.name}</title>
</svelte:head>

<main class="page">
  <a class="back" href={resolve('/')}>{fr.verifier.back}</a>
  <h1>{fr.verifier.title}</h1>
  <p class="vb-muted">{fr.verifier.intro}</p>

  <form
    onsubmit={(e) => {
      e.preventDefault();
      void verifyRound(roundText);
    }}
    novalidate
  >
    <label class="vb-label" for="round">{fr.verifier.roundLabel}</label>
    <input
      id="round"
      class="vb-input"
      autocomplete="off"
      spellcheck="false"
      bind:value={roundText}
      aria-invalid={error === fr.verifier.roundInvalid}
    />
    <button type="submit" class="vb-btn vb-btn--primary" disabled={busy}>
      {busy ? fr.verifier.checking : fr.verifier.check}
    </button>
  </form>

  {#if error}
    <p class="vb-error" role="alert">{error}</p>
  {/if}

  <section bind:this={resultBox} tabindex="-1" aria-live="polite" class="result">
    {#if check}
      <ul class="verdicts">
        <li class:ok={check.commitmentOk} class:ko={!check.commitmentOk}>
          {check.commitmentOk ? fr.verifier.commitmentOk : fr.verifier.commitmentKo}
        </li>
        <li class:ok={check.resultOk} class:ko={!check.resultOk}>
          {check.resultOk ? fr.verifier.resultOk : fr.verifier.resultKo}
        </li>
      </ul>
      <dl class="vb-surface details">
        <dt>{fr.verifier.details.nonce}</dt>
        <dd>{check.nonce}</dd>
        <dt>{fr.verifier.details.commitment}</dt>
        <dd class="mono">{check.commitment}</dd>
        <dt>{fr.verifier.details.serverSeed}</dt>
        <dd class="mono">{check.serverSeed}</dd>
        <dt>{fr.verifier.details.result}</dt>
        <dd>×{formatM100(check.resultM100)}</dd>
        <dt>{fr.verifier.details.rtp}</dt>
        <dd>{formatM100(check.rtpBp)} %</dd>
        <dt>{fr.verifier.details.cap}</dt>
        <dd>×{formatM100(check.capM100)}</dd>
        {#if check.endedAt}
          <dt>{fr.verifier.details.endedAt}</dt>
          <dd>{new Date(check.endedAt).toLocaleString('fr-FR')}</dd>
        {/if}
      </dl>
    {/if}
  </section>

  <details>
    <summary>{fr.verifier.manualTitle}</summary>
    <form onsubmit={verifyManual} novalidate class="manual">
      <p class="vb-help">{fr.verifier.manualHelp}</p>
      <label class="vb-label" for="m-nonce">{fr.verifier.details.nonce}</label>
      <input id="m-nonce" class="vb-input" inputmode="numeric" bind:value={manual.nonce} />
      <label class="vb-label" for="m-commitment">{fr.verifier.details.commitment}</label>
      <input
        id="m-commitment"
        class="vb-input mono"
        spellcheck="false"
        bind:value={manual.commitment}
      />
      <label class="vb-label" for="m-seed">{fr.verifier.details.serverSeed}</label>
      <input id="m-seed" class="vb-input mono" spellcheck="false" bind:value={manual.serverSeed} />
      <label class="vb-label" for="m-result">{fr.verifier.manualResult}</label>
      <input id="m-result" class="vb-input" inputmode="decimal" bind:value={manual.result} />
      <label class="vb-label" for="m-rtp">{fr.verifier.manualRtp}</label>
      <input id="m-rtp" class="vb-input" inputmode="decimal" bind:value={manual.rtp} />
      <label class="vb-label" for="m-cap">{fr.verifier.manualCap}</label>
      <input id="m-cap" class="vb-input" inputmode="decimal" bind:value={manual.cap} />
      {#if manualError}
        <p class="vb-error" role="alert">{fr.verifier.manualInvalid}</p>
      {/if}
      <button type="submit" class="vb-btn vb-btn--primary" disabled={busy}>
        {fr.verifier.check}
      </button>
    </form>
  </details>

  <MyBets />

  <section aria-labelledby="recent-title">
    <h2 id="recent-title">{fr.verifier.recentTitle}</h2>
    {#if recent === null}
      <p class="vb-muted" role="status">{fr.common.loading}</p>
    {:else if recent.length === 0}
      <p class="vb-muted">{fr.verifier.recentEmpty}</p>
    {:else}
      <ul class="recent">
        {#each recent as item (item.id)}
          <li>
            <button
              type="button"
              class="vb-btn vb-btn--ghost"
              onclick={() => {
                roundText = item.id;
                void verifyRound(item.id);
              }}
            >
              {fr.verifier.recentItem(item.nonce, formatM100(item.resultM100))}
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </section>
</main>

<style>
  .page {
    width: 100%;
    max-width: 640px;
    margin: 0 auto;
    box-sizing: border-box;
    padding: 20px 16px 40px;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .back {
    color: var(--vb-text);
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  h1,
  h2,
  p {
    margin: 0;
  }
  h1 {
    font-size: 1.75rem;
  }
  h2 {
    font-size: 1.125rem;
    margin-bottom: 8px;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .verdicts {
    list-style: none;
    margin: 0 0 12px;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  /* Texte ET couleur : le verdict ne repose jamais sur la couleur seule. */
  .verdicts li {
    border: 2px solid var(--vb-text);
    border-radius: 10px;
    padding: 12px 14px;
    font-weight: 700;
  }
  .verdicts li.ok::before {
    content: '✓ ';
  }
  .verdicts li.ko {
    border-color: var(--vb-danger);
    color: var(--vb-danger);
  }
  .verdicts li.ko::before {
    content: '✗ ';
  }
  .details {
    border-radius: 12px;
    padding: 12px 16px;
    display: grid;
    gap: 2px 0;
    margin: 0;
  }
  dt {
    font-size: 0.875rem;
    color: var(--vb-muted);
    margin-top: 8px;
  }
  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.8125rem;
  }
  .recent {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  summary {
    cursor: pointer;
    min-height: 44px;
    display: flex;
    align-items: center;
    font-weight: 600;
  }
</style>
