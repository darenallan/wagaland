import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type Page,
} from '@playwright/test';
import postgres from 'postgres';

/**
 * Jeux instantanés (L7) : Pile ou Face, Dés Duel, La Roue et Chasse au trésor. Un joueur approvisionné en
 * SQL joue chaque jeu, change de graines et retrouve ses parties « Conformes » dans /verifier (recalcul
 * dans le navigateur). Les jeux sont passés `live` en SQL le temps du fichier puis remis à leur statut
 * d'origine par `UPDATE` (le passage en production relève du porteur du projet, décision J-12).
 * Le résultat est aléatoire : chaque scénario accepte la victoire comme la défaite.
 *
 * Nom en `zz-` : Playwright exécute les fichiers par ordre alphabétique, et ce fichier consomme une grande part
 * du quota de lecture local (`READ_LIMITER`, 120 requêtes/min/IP) : placé avant `portefeuille` et `retrait`, il
 * leur ferait recevoir des 429.
 */

const ORIGIN = 'http://localhost:8787';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL manquante (npm run test:e2e la fournit)');
const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

const PLAYER = {
  phone: '+22670123458',
  local: '70123458',
  state: 'test-results/instant-player.json',
};

const GAMES = ['pile-ou-face', 'des-duel', 'la-roue', 'chasse-au-tresor'] as const;
let statusBefore: Record<string, string> = {};

function trackProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    // Un 401 de `GET /api/me` (visiteur anonyme) est un cas nominal que le navigateur journalise lui-même.
    if (msg.type() === 'error' && !msg.text().includes('status of 401')) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

async function postWithRetry(
  request: APIRequestContext,
  url: string,
  options: Parameters<APIRequestContext['post']>[1],
): Promise<APIResponse> {
  let res = await request.post(url, options);
  if (res.status() === 429) {
    const wait = Number(res.headers()['retry-after'] ?? '60');
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    res = await request.post(url, options);
  }
  return res;
}

async function login(browser: Browser, who: typeof PLAYER): Promise<string> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  const request = context.request;
  const headers = { Origin: ORIGIN };
  const start = await postWithRetry(request, '/api/auth/otp/start', {
    headers,
    data: { country: 'BF', phone: who.local, turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
  });
  expect(start.status()).toBe(200);
  const { challengeId } = (await start.json()) as { challengeId: string };
  const sms = await request.get(`/api/_dev/last-otp?phone=${encodeURIComponent(who.phone)}`);
  const { code } = (await sms.json()) as { code: string };
  const verify = await postWithRetry(request, '/api/auth/otp/verify', {
    headers,
    data: { challengeId, code },
  });
  expect(verify.status()).toBe(200);
  const profile = await request.patch('/api/me', {
    headers,
    data: { firstName: 'Awa', lastName: 'Traoré' },
  });
  expect(profile.status()).toBe(200);
  const { id } = (await profile.json()) as { id: string };
  await context.storageState({ path: who.state });
  await context.close();
  return id;
}

/** Crédite le joueur (dépôt simulé directement dans le grand livre, comme les autres E2E). */
async function fund(userId: string, amount: number): Promise<void> {
  const rows = await sql<{ id: string; kind: string }[]>`
    SELECT id, kind FROM ledger_accounts WHERE user_id = ${userId} OR user_id IS NULL`;
  const acc = Object.fromEntries(rows.map((r) => [r.kind, r.id]));
  const id = crypto.randomUUID();
  await sql.begin(async (tx) => {
    const created = await tx<{ id: string }[]>`
      INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
      VALUES ('deposit', 'deposit', ${id}, ${`deposit:${id}`}) RETURNING id`;
    const lines = [
      { account: acc.user_cash ?? '', amount },
      { account: acc.psp_clearing ?? '', amount: -amount },
    ].sort((a, b) => (a.account < b.account ? -1 : 1));
    for (const l of lines) {
      await tx`INSERT INTO ledger_postings (entry_id, account_id, amount)
               VALUES (${created[0]?.id ?? ''}, ${l.account}, ${l.amount})`;
    }
  });
}

async function balanceOf(userId: string): Promise<number> {
  const rows = await sql<{ balance: string }[]>`
    SELECT balance FROM ledger_accounts WHERE user_id = ${userId} AND kind = 'user_cash'`;
  return Number(rows[0]?.balance ?? 0);
}

let playerId = '';

/** Attend que le quota de lecture local (fenêtre de 60 s) soit rétabli par les fichiers précédents. */
async function waitForReadQuota(browser: Browser): Promise<void> {
  const context = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  for (let i = 0; i < 14; i++) {
    const res = await context.request.get('/api/me');
    if (res.status() !== 429) break;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  await context.close();
}

test.beforeAll(async ({ browser }) => {
  // Le limiteur local (20 requêtes/min) peut imposer une attente de 60 s après les autres fichiers.
  test.setTimeout(240_000);
  await waitForReadQuota(browser);
  const before = await sql<{ slug: string; status: string }[]>`
    SELECT slug, status FROM games WHERE slug = ANY(${[...GAMES]})`;
  statusBefore = Object.fromEntries(before.map((r) => [r.slug, r.status]));
  await sql`UPDATE games SET status = 'live' WHERE slug = ANY(${[...GAMES]})`;
  const reset = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  await reset.request.post('/api/_dev/auth-reset', { headers: { Origin: ORIGIN } });
  await reset.close();
  playerId = await login(browser, PLAYER);
  await fund(playerId, 200_000);
});

test.afterAll(async () => {
  for (const [slug, status] of Object.entries(statusBefore)) {
    await sql`UPDATE games SET status = ${status} WHERE slug = ${slug}`;
  }
  await sql.end({ timeout: 1 });
});

interface BetRow {
  status: string;
  stake: string;
  payout: string | null;
}
async function lastBet(slug: string): Promise<BetRow | undefined> {
  const rows = await sql<BetRow[]>`
    SELECT b.status, b.stake, b.payout FROM bets b JOIN games g ON g.id = b.game_id
    WHERE b.user_id = ${playerId} AND g.slug = ${slug} ORDER BY b.created_at DESC LIMIT 1`;
  return rows[0];
}

test.describe.configure({ mode: 'serial' });

test.describe('un joueur joue les quatre jeux', () => {
  test.use({ storageState: PLAYER.state, reducedMotion: 'reduce' });

  async function expectSettled(page: Page, slug: string, before: number): Promise<void> {
    await expect(
      page.getByRole('status').getByText(/^(Gagné : \+|Perdu : −|Perdu en partie : −|Mise rendue)/),
    ).toBeVisible({
      timeout: 20_000,
    });
    const bet = await lastBet(slug);
    expect(bet?.status).toMatch(/^(WON|LOST|REFUNDED)$/);
    // Solde cohérent avec le pari : −mise + paiement.
    const stake = Number(bet?.stake ?? 0);
    const payout = Number(bet?.payout ?? 0);
    await expect.poll(() => balanceOf(playerId)).toBe(before - stake + payout);
    await page.screenshot({ path: `test-results/${slug}.png`, fullPage: true });
    await expect(page.locator('body')).not.toContainText('FCFA FCFA');
  }

  test('Pile ou Face : choix, mise, résultat, solde cohérent', async ({ page }) => {
    const problems = trackProblems(page);
    const before = await balanceOf(playerId);
    await page.goto('/jeux/pile-ou-face?vb_theme=encre');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'encre');
    await page.getByRole('button', { name: 'Pile', exact: true }).click();
    await page.getByLabel('Mise (FCFA)').fill('1000');
    await page.getByRole('button', { name: /^Lancer la pièce/ }).click();
    await expectSettled(page, 'pile-ou-face', before);
    await expect(page.getByRole('button', { name: 'Rejouer' })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('Dés Duel : mise, résultat, solde cohérent', async ({ page }) => {
    const problems = trackProblems(page);
    const before = await balanceOf(playerId);
    await page.goto('/jeux/des-duel?vb_theme=indigo');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'indigo');
    await page.getByLabel('Mise (FCFA)').fill('1000');
    await page.getByRole('button', { name: /^Lancer les dés/ }).click();
    await expectSettled(page, 'des-duel', before);
    expect(problems).toEqual([]);
  });

  test('La Roue : table des gains textuelle, mise, résultat', async ({ page }) => {
    const problems = trackProblems(page);
    const before = await balanceOf(playerId);
    await page.goto('/jeux/la-roue?vb_theme=encre');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'encre');
    await expect(page.getByRole('heading', { name: 'Table des gains' })).toBeVisible();
    await page.getByLabel('Mise (FCFA)').fill('1000');
    await page.getByRole('button', { name: /^Lancer la roue/ }).click();
    await expectSettled(page, 'la-roue', before);
    expect(problems).toEqual([]);
  });

  test('Chasse au trésor : ouverture, une case, encaissement ou piège, reprise', async ({
    page,
  }) => {
    const problems = trackProblems(page);
    const before = await balanceOf(playerId);
    await page.goto('/jeux/chasse-au-tresor?vb_theme=indigo');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'indigo');
    await page.getByLabel('Mise (FCFA)').fill('1000');
    await page.getByRole('button', { name: /^Commencer/ }).click();
    const board = page.getByRole('group', { name: 'Grille de 25 cases' });
    await expect(board).toBeVisible();

    // Rechargement : la partie ouverte est reprise (aucune information sur les pièges).
    await page.reload();
    await expect(page.getByText('Votre partie en cours a été reprise.')).toBeVisible();
    await expect(board).toBeVisible();

    await board.getByRole('button', { name: 'Case 1, à révéler' }).click();
    const cash = page.getByRole('button', { name: /^Encaisser/ });
    const hit = page.getByText('Piège ! Vous perdez votre mise.');
    await expect(cash.or(hit)).toBeVisible({ timeout: 15_000 });
    if (await cash.isVisible()) {
      await expect(cash).toBeEnabled();
      await cash.click();
    }
    await expectSettled(page, 'chasse-au-tresor', before);
    expect(problems).toEqual([]);
  });

  test('changer de graines révèle la graine, /verifier recalcule : Conforme partout', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const problems = trackProblems(page);
    await page.goto('/jeux/pile-ou-face');
    await page.getByText('Équité', { exact: true }).click();
    const commitmentBefore = await page.getByTestId('commitment').textContent();
    await page.getByRole('button', { name: 'Changer de graines' }).click();
    await expect(page.getByTestId('revealed-seed')).toBeVisible();
    await expect(page.getByTestId('commitment')).not.toHaveText(commitmentBefore ?? '');

    await page.getByRole('link', { name: 'Vérifier mes parties' }).first().click();
    await expect(page).toHaveURL(/\/verifier\?jeu=pile-ou-face/);
    for (const slug of GAMES) {
      await page.getByLabel('Jeu', { exact: true }).selectOption(slug);
      await expect(page.getByText('Vérification…')).toHaveCount(0, { timeout: 20_000 });
      await expect(page.getByText('Chargement de vos parties…')).toHaveCount(0);
      await expect(page.getByText('Conforme', { exact: true }).first()).toBeVisible();
      await expect(page.getByText('NON conforme')).toHaveCount(0);
    }
    expect(problems).toEqual([]);
  });

  test('un visiteur anonyme voit /verifier sans ses parties', async ({ browser }) => {
    const context = await browser.newContext({
      baseURL: ORIGIN,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    await page.goto('/verifier');
    await expect(page.getByText('Connectez-vous pour voir vos parties.')).toBeVisible();
    await context.close();
  });
});
