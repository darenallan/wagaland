import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';
import postgres from 'postgres';

/**
 * Portefeuille (L3) : solde et historique d'un joueur dont le grand livre est alimenté directement en
 * SQL (les routes de dépôt et de mise n'existent pas encore). Une seule connexion pour tout le fichier
 * (le limiteur local AUTH_LIMITER autorise 20 requêtes par minute).
 */

const ORIGIN = 'http://localhost:8787';
const PHONE = '+22670123456';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL manquante (npm run test:e2e la fournit)');
const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

const STATE_FILE = 'test-results/portefeuille-session.json';
test.use({ storageState: STATE_FILE });

let userId = '';
let accounts: Record<string, string> = {};

function trackProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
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

test.beforeAll(async ({ browser }) => {
  // Le limiteur local (20 requêtes/min) peut imposer une attente de 60 s après les autres fichiers.
  test.setTimeout(150_000);
  const context = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  const request = context.request;
  const headers = { Origin: ORIGIN };
  await request.post('/api/_dev/auth-reset', { headers });
  const start = await postWithRetry(request, '/api/auth/otp/start', {
    headers,
    data: { country: 'BF', phone: '70123456', turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
  });
  expect(start.status()).toBe(200);
  const { challengeId } = (await start.json()) as { challengeId: string };
  const sms = await request.get(`/api/_dev/last-otp?phone=${encodeURIComponent(PHONE)}`);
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
  userId = ((await profile.json()) as { id: string }).id;
  await context.storageState({ path: STATE_FILE });
  await context.close();

  const rows = await sql<{ id: string; kind: string; user_id: string | null }[]>`
    SELECT id, kind, user_id FROM ledger_accounts WHERE user_id = ${userId} OR user_id IS NULL`;
  accounts = Object.fromEntries(rows.map((r) => [r.kind, r.id]));
});

test.afterAll(async () => {
  await sql.end({ timeout: 1 });
});

/** Écriture directe dans le grand livre de la base locale (comme le ferait une route d'un lot ultérieur). */
async function entry(
  kind: string,
  refType: string,
  lines: readonly (readonly [string, number])[],
): Promise<void> {
  const id = crypto.randomUUID();
  await sql.begin(async (tx) => {
    const created = await tx<{ id: string }[]>`
      INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
      VALUES (${kind}, ${refType}, ${id}, ${`${refType}:${id}`}) RETURNING id`;
    const sorted = lines
      .map(([account, amount]) => ({ account: accounts[account] ?? '', amount }))
      .sort((a, b) => (a.account < b.account ? -1 : 1));
    for (const l of sorted) {
      await tx`INSERT INTO ledger_postings (entry_id, account_id, amount)
               VALUES (${created[0]?.id ?? ''}, ${l.account}, ${l.amount})`;
    }
  });
}

const deposit = (amount: number) =>
  entry('deposit', 'deposit', [
    ['user_cash', amount],
    ['psp_clearing', -amount],
  ]);

test('utilisateur neuf : 0 FCFA, historique vide, bouton Déposer seulement', async ({ page }) => {
  const problems = trackProblems(page);
  await page.goto('/portefeuille');
  await expect(page.getByRole('heading', { level: 1, name: 'Portefeuille' })).toBeVisible();
  await expect(page.getByText('Solde disponible')).toBeVisible();
  await expect(page.getByText('0 FCFA', { exact: true })).toBeVisible();
  await expect(page.getByText('Aucune opération pour le moment.')).toBeVisible();
  await expect(page.getByText(/En cours de retrait/)).toHaveCount(0);
  // L4 : « Déposer » existe ; aucun « Retirer » avant L5.
  await expect(page.getByRole('link', { name: 'Déposer' })).toBeVisible();
  await expect(page.getByRole('link', { name: /retir/i })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /retir/i })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('un dépôt de 5 000 et une mise de 1 000 : solde 4 000 FCFA, deux lignes datées', async ({
  page,
}) => {
  const problems = trackProblems(page);
  await deposit(5000);
  await entry('bet_stake', 'bet', [
    ['user_cash', -1000],
    ['house', 1000],
  ]);
  await page.goto('/portefeuille');
  await expect(page.getByText('4 000 FCFA', { exact: true })).toBeVisible();

  const rows = page.getByRole('listitem');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAccessibleName(
    /^Mise, moins 1 000 FCFA, \d{2}\/\d{2}\/\d{4} \d{2}:\d{2}, solde 4 000 FCFA$/,
  );
  await expect(rows.nth(0)).toContainText('−1 000 FCFA');
  await expect(rows.nth(1)).toHaveAccessibleName(/^Dépôt, plus 5 000 FCFA, /);
  await expect(rows.nth(1)).toContainText('+5 000 FCFA');
  await expect(rows.nth(1)).toContainText('Solde : 5 000 FCFA');
  expect(problems).toEqual([]);
});

test('un retrait en cours de 3 000 apparaît sous le solde', async ({ page }) => {
  await entry('withdrawal_hold', 'withdrawal', [
    ['user_cash', -3000],
    ['user_withdraw_hold', 3000],
  ]);
  await page.goto('/portefeuille');
  await expect(page.getByText('En cours de retrait : 3 000 FCFA')).toBeVisible();
  await expect(page.getByText('1 000 FCFA', { exact: true })).toBeVisible(); // 4 000 − 3 000
});

test('25 opérations : 20 lignes, « Voir plus » en ajoute 5 ; une erreur réseau garde les 20 lignes et se rejoue', async ({
  page,
}) => {
  const problems = trackProblems(page);
  const before = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM ledger_postings WHERE account_id = ${accounts.user_cash ?? ''}`;
  const have = before[0]?.n ?? 0;
  for (let i = 0; i < 25 - have + 5; i += 1) await deposit(10 + i);
  const total = (
    await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ledger_postings WHERE account_id = ${accounts.user_cash ?? ''}`
  )[0]?.n;
  expect(total).toBeGreaterThan(20);

  await page.goto('/portefeuille');
  const rows = page.getByRole('listitem');
  await expect(rows).toHaveCount(20);

  // première tentative de « Voir plus » : coupure réseau
  let blocked = false;
  await page.route('**/api/wallet/transactions?cursor=*', async (route) => {
    if (!blocked) {
      blocked = true;
      await route.abort();
    } else await route.continue();
  });
  await page.getByRole('button', { name: 'Voir plus' }).click();
  await expect(page.getByRole('alert')).toContainText('Connexion impossible');
  await expect(rows).toHaveCount(20);

  await page.getByRole('button', { name: 'Réessayer' }).click();
  await expect(rows).toHaveCount(total ?? 0);
  await expect(page.getByRole('button', { name: 'Voir plus' })).toHaveCount(0);
  expect(problems.filter((p) => !p.includes('ERR_FAILED'))).toEqual([]);
});

test('aucune donnée financière stockée ni mise en cache ; navigation au clavier', async ({
  page,
}) => {
  const responses: { url: string; cache: string | null }[] = [];
  page.on('response', (res) => {
    if (res.url().includes('/api/wallet')) {
      responses.push({ url: res.url(), cache: res.headers()['cache-control'] ?? null });
    }
  });
  await page.goto('/portefeuille');
  await expect(page.getByText('Solde disponible')).toBeVisible();
  // Solde ET historique : on attend la seconde réponse (les deux requêtes partent en parallèle).
  await expect.poll(() => responses.length).toBeGreaterThanOrEqual(2);
  for (const r of responses) expect(r.cache, r.url).toBe('no-store');

  const storage = await page.evaluate(() => ({
    local: Object.keys(localStorage),
    session: Object.keys(sessionStorage).filter((k) => !k.startsWith('sveltekit:')),
  }));
  expect(storage).toEqual({ local: [], session: [] });

  // Clavier : « Retour », puis « Actualiser » reçoivent le focus dans l'ordre.
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: '← Retour' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Actualiser' })).toBeFocused();
});

test('l’accueil propose un lien Portefeuille ; sans session, /portefeuille renvoie à /connexion', async ({
  page,
  browser,
}) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Portefeuille' }).click();
  await expect(page).toHaveURL(/\/portefeuille$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Portefeuille' })).toBeVisible();

  const anonymous = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  const anonPage = await anonymous.newPage();
  await anonPage.goto('/portefeuille');
  await expect(anonPage).toHaveURL(/\/connexion$/);
  await anonymous.close();
});

for (const theme of ['encre', 'indigo']) {
  test(`écran lisible dans le thème ${theme}`, async ({ page }) => {
    await page.goto(`/portefeuille?vb_theme=${theme}`);
    await expect(page.getByText('Solde disponible')).toBeVisible();
    await page.screenshot({ path: `test-results/portefeuille-${theme}.png`, fullPage: true });
  });
}
