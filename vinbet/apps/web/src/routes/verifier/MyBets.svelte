<script lang="ts">
  import { formatXof } from '@vinbet/shared/money';
  import { verifyInstantBet } from '@vinbet/shared/games/crash';
  import { page } from '$app/state';
  import { fetchGames } from '#lib/api/games.ts';
  import { fetchBets } from '#lib/api/instant.ts';
  import { formatM100 } from '#lib/format/multiplier.ts';
  import { fr } from '#lib/i18n/fr.ts';
  import { session } from '#lib/stores/session.svelte.ts';
  import { onMount } from 'svelte';

  /**
   * « Mes parties » (doc 11 § 2 septies) : seulement avec une session. Le navigateur recalcule l'engagement,
   * le résultat et le paiement de chaque pari terminé dont la graine serveur est révélée (rotation).
   */
  const INSTANT = ['coinflip', 'dice', 'wheel', 'mines'];

  interface Game {
    readonly slug: string;
    readonly name: string;
    readonly engineType: string;
  }
  type Verdict = 'checking' | 'unrevealed' | 'ok' | 'ko';
  interface Row {
    readonly id: string;
    readonly label: string;
    readonly seedLabel: string;
    verdict: Verdict;
  }

  let games = $state<Game[]>([]);
  let slug = $state(page.url.searchParams.get('jeu') ?? '');
  let rows = $state<Row[] | null>(null);
  let failed = $state(false);
  let run = 0;

  async function load(target: string): Promise<void> {
    const mine = ++run;
    rows = null;
    failed = false;
    const game = games.find((g) => g.slug === target);
    if (!game) return;
    try {
      const { items } = await fetchBets(game.slug, { limit: 50 });
      if (mine !== run) return;
      rows = items.map((bet) => ({
        id: bet.id,
        label: fr.verifier.mineItem(
          fr.instant.status[bet.status],
          formatXof(bet.stake),
          formatM100(bet.m100),
        ),
        seedLabel: fr.verifier.mineSeed(bet.seed.index, bet.seed.nonce),
        verdict: 'checking',
      }));
      for (const [i, bet] of items.entries()) {
        const verdict = await verifyInstantBet(game.engineType, bet);
        if (mine !== run) return;
        const row = rows[i];
        if (row)
          row.verdict =
            verdict.state === 'unrevealed'
              ? 'unrevealed'
              : verdict.commitmentOk && verdict.resultOk && verdict.paymentOk
                ? 'ok'
                : 'ko';
      }
    } catch {
      if (mine === run) failed = true;
    }
  }

  onMount(() => {
    if (session.status !== 'authenticated') return;
    void (async () => {
      try {
        games = (await fetchGames())
          .filter((g) => INSTANT.includes(g.engineType))
          .map((g) => ({ slug: g.slug, name: g.name, engineType: g.engineType }));
        if (!games.some((g) => g.slug === slug)) slug = games[0]?.slug ?? '';
        if (slug) await load(slug);
      } catch {
        failed = true;
      }
    })();
  });

  const text: Record<Verdict, string> = {
    checking: fr.verifier.mineChecking,
    unrevealed: fr.verifier.mineUnrevealed,
    ok: fr.verifier.mineOk,
    ko: fr.verifier.mineKo,
  };
</script>

<section aria-labelledby="mine-title" class="mine">
  <h2 id="mine-title">{fr.verifier.mineTitle}</h2>
  {#if session.status !== 'authenticated'}
    <p class="vb-muted">{fr.verifier.mineLoginNeeded}</p>
  {:else}
    <p class="vb-muted">{fr.verifier.mineIntro}</p>
    {#if games.length > 0}
      <label class="vb-label" for="mine-game">{fr.verifier.mineGame}</label>
      <select
        id="mine-game"
        class="vb-input"
        bind:value={slug}
        onchange={() => {
          void load(slug);
        }}
      >
        {#each games as game (game.slug)}
          <option value={game.slug}>{game.name}</option>
        {/each}
      </select>
    {/if}
    {#if failed}
      <p class="vb-error" role="alert">{fr.verifier.mineError}</p>
    {:else if rows === null}
      <p class="vb-muted" role="status">{fr.verifier.mineLoading}</p>
    {:else if rows.length === 0}
      <p class="vb-muted">{fr.verifier.mineEmpty}</p>
    {:else}
      <ul class="bets">
        {#each rows as row (row.id)}
          <li>
            <span>{row.label}</span>
            <small class="vb-muted">{row.seedLabel}</small>
            <strong class="verdict" class:ok={row.verdict === 'ok'} class:ko={row.verdict === 'ko'}>
              {text[row.verdict]}
            </strong>
          </li>
        {/each}
      </ul>
    {/if}
  {/if}
</section>

<style>
  .mine {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  h2,
  p {
    margin: 0;
  }
  .bets {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .bets li {
    display: flex;
    flex-direction: column;
    gap: 2px;
    border: 1px solid var(--vb-border);
    border-radius: 10px;
    padding: 10px 12px;
  }
  /* Texte ET symbole : le verdict ne repose jamais sur la couleur seule. */
  .verdict.ok::before {
    content: '✓ ';
  }
  .verdict.ko {
    color: var(--vb-danger);
  }
  .verdict.ko::before {
    content: '✗ ';
  }
</style>
