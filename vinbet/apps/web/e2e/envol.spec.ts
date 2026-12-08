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
 * Envol (L6) : un joueur parie et encaisse, un autre perd, vérification publique de la manche, deux
 * thèmes, aucune erreur de console. Le jeu est passé `live` en SQL le temps du fichier puis remis
 * `coming_soon` (le passage en production relève du porteur du projet, décision E-10). Les joueurs
 * sont approvisionnés en SQL. Le résultat d'une manche est aléatoire : le scénario du gagnant rejoue
 * jusqu'à 8 manches si la fusée s'envole avant l'encaissement.
 */

const ORIGIN = 'http://localhost:8787';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL manquante (npm run test:e2e la fournit)');
const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

const WINNER = {
  phone: '+22670123456',
  local: '70123456',
  state: 'test-results/envol-winner.json',
};
const LOSER = { phone: '+22670123457', local: '70123457', state: 'test-results/envol-loser.json' };

let statusBefore = 'coming_soon';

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

async function login(browser: Browser, who: typeof WINNER): Promise<string> {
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

let winnerId = '';
let loserId = '';

test.beforeAll(async ({ browser }) => {
  // Le limiteur local (20 requêtes/min) peut imposer une attente de 60 s après les autres fichiers.
  test.setTimeout(240_000);
  const before = await sql<{ status: string }[]>`SELECT status FROM games WHERE slug = 'envol'`;
  statusBefore = before[0]?.status ?? 'coming_soon';
  await sql`UPDATE games SET status = 'live' WHERE slug = 'envol'`;
  const reset = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  await reset.request.post('/api/_dev/auth-reset', { headers: { Origin: ORIGIN } });
  await reset.close();
  winnerId = await login(browser, WINNER);
  loserId = await login(browser, LOSER);
  await fund(winnerId, 20_000);
  await fund(loserId, 20_000);
});

test.afterAll(async () => {
  await sql`UPDATE games SET status = ${statusBefore} WHERE slug = 'envol'`;
  await sql.end({ timeout: 1 });
});

test.describe('joueur qui encaisse', () => {
  test.use({ storageState: WINNER.state });

  test('mise, encaissement, solde relu, vérification publique de la manche', async ({ page }) => {
    test.setTimeout(240_000);
    const problems = trackProblems(page);
    const startBalance = await balanceOf(winnerId);
    await page.goto('/jeux/envol');

    let cashedRound = false;
    for (let attempt = 0; attempt < 8 && !cashedRound; attempt++) {
      await expect(page.getByRole('heading', { name: 'Mises ouvertes' })).toBeVisible({
        timeout: 40_000,
      });
      await page.getByLabel('Mise (FCFA)').fill('1000');
      await page.getByRole('button', { name: /^Miser/ }).click();
      await expect(page.getByRole('heading', { name: 'Pari accepté' })).toBeVisible();
      await expect(page.getByText('Votre mise : 1 000 FCFA', { exact: true })).toBeVisible();

      const cash = page.getByRole('button', { name: /^Encaisser/ });
      const crashed = page.getByRole('heading', { name: 'Envolé' });
      const cashedTitle = page.getByRole('heading', { name: 'Encaissé' });
      await expect(cash.or(crashed)).toBeVisible({ timeout: 40_000 });
      // Le bouton s'active dès ×1,01. Une demande qui arrive au serveur à ×1,00 (marge d'horloge) est
      // refusée : le joueur recommence. Si la fusée s'envole avant la réception, le serveur répond
      // « trop tard » : la manche est perdue, on rejoue.
      for (
        let i = 0;
        i < 30 && !(await cashedTitle.isVisible()) && !(await crashed.isVisible());
        i++
      ) {
        if (await cash.isEnabled().catch(() => false))
          await cash.click({ timeout: 2000 }).catch(() => undefined);
        await page.waitForTimeout(150);
      }
      await expect(cashedTitle.or(crashed)).toBeVisible();
      cashedRound = await cashedTitle.isVisible();
    }
    expect(cashedRound, 'aucun encaissement réussi en 8 manches').toBe(true);

    // Fin de manche : lien de vérification, solde relu depuis le serveur.
    const verifyLink = page.getByRole('link', { name: 'Vérifier cette manche' });
    await expect(verifyLink).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/^Encaissé à ×/)).toBeVisible();
    await expect.poll(() => balanceOf(winnerId)).not.toBe(startBalance);

    await verifyLink.click();
    await expect(page).toHaveURL(/\/verifier\?round=/);
    await expect(page.getByText('Engagement conforme')).toBeVisible();
    await expect(page.getByText('Résultat conforme')).toBeVisible();
    expect(problems).toEqual([]);
  });
});

test.describe('joueur qui perd', () => {
  test.use({ storageState: LOSER.state });

  test('mise sans encaissement : perdue, solde débité de la mise', async ({ page }) => {
    test.setTimeout(120_000);
    const problems = trackProblems(page);
    const startBalance = await balanceOf(loserId);
    await page.goto('/jeux/envol');
    await expect(page.getByRole('heading', { name: 'Mises ouvertes' })).toBeVisible({
      timeout: 40_000,
    });
    await page.getByLabel('Mise (FCFA)').fill('500');
    await page.getByRole('button', { name: /^Miser/ }).click();
    await expect(page.getByRole('heading', { name: 'Pari accepté' })).toBeVisible();
    await expect(page.getByText('Perdu : −500 FCFA', { exact: true })).toBeVisible({
      timeout: 60_000,
    });
    expect(await balanceOf(loserId)).toBe(startBalance - 500);
    expect(problems).toEqual([]);
  });
});

test.describe('vérification publique, sans connexion', () => {
  test('la page /verifier liste les manches terminées et recalcule l’une d’elles', async ({
    browser,
  }) => {
    const context = await browser.newContext({
      baseURL: ORIGIN,
      storageState: { cookies: [], origins: [] },
    });
    const page = await context.newPage();
    const problems = trackProblems(page);
    const rows = await sql<{ id: string }[]>`
      SELECT id FROM game_rounds WHERE status = 'ENDED' ORDER BY ended_at DESC LIMIT 1`;
    const id = rows[0]?.id ?? '';
    expect(id).not.toBe('');
    await page.goto(`/verifier?round=${id}`);
    await expect(page).toHaveURL(/\/verifier/);
    await expect(page.getByText('Engagement conforme')).toBeVisible();
    await expect(page.getByText('Résultat conforme')).toBeVisible();
    expect(problems).toEqual([]);
    await context.close();
  });
});

for (const theme of ['encre', 'indigo']) {
  test.describe(`écran lisible dans le thème ${theme}`, () => {
    test.use({ storageState: WINNER.state });
    test(`salle Envol, thème ${theme}`, async ({ page }) => {
      const problems = trackProblems(page);
      await page.goto(`/jeux/envol?vb_theme=${theme}`);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.getByRole('heading', { level: 2 }).first()).toBeVisible({
        timeout: 40_000,
      });
      await expect(page.getByText('Solde :')).toBeVisible();
      await expect(page.locator('body')).not.toContainText('FCFA FCFA');
      await page.screenshot({ path: `test-results/envol-${theme}.png`, fullPage: true });
      expect(problems).toEqual([]);
    });
  });
}
