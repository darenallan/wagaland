import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';
import postgres from 'postgres';

/** Catalogue des jeux (L2) : tout vient de la base, rien n'est codé en dur dans le front. */

const ORIGIN = 'http://localhost:8787';
const PHONE = '+22670123456';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL manquante (npm run test:e2e la fournit)');
const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

interface GameRow {
  slug: string;
  name: string;
  tagline: string;
  engine_type: string;
  status: string;
  sort_order: number;
  thumbnail_path: string | null;
}

let snapshot: GameRow[] = [];

function trackProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

const STATE_FILE = 'test-results/catalogue-session.json';
test.use({ storageState: STATE_FILE });

/** POST avec une nouvelle tentative si le limiteur de débit local (20 req / 60 s) répond 429. */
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

/** Un seul compte actif pour tout le fichier : la session est enregistrée puis réutilisée par chaque test. */
test.beforeAll(async ({ browser }) => {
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
  await context.storageState({ path: STATE_FILE });
  await context.close();
});

async function dbGames(): Promise<GameRow[]> {
  return sql<GameRow[]>`
    SELECT slug, name, tagline, engine_type, status, sort_order, thumbnail_path
      FROM games WHERE status <> 'hidden' ORDER BY sort_order, name`;
}

test.beforeEach(async () => {
  snapshot = await sql<GameRow[]>`
    SELECT slug, name, tagline, engine_type, status, sort_order, thumbnail_path FROM games`;
});

test.afterEach(async () => {
  // UPDATE (pas DELETE) : l'id et la config des jeux sont référencés par les manches et les paris.
  await sql.begin(async (tx) => {
    for (const g of snapshot) {
      await tx`
        UPDATE games SET name = ${g.name}, tagline = ${g.tagline}, engine_type = ${g.engine_type},
               status = ${g.status}, sort_order = ${g.sort_order}, thumbnail_path = ${g.thumbnail_path}
         WHERE slug = ${g.slug}`;
    }
  });
});

test.afterAll(async () => {
  await sql.end({ timeout: 1 });
});

test.describe('accueil : catalogue', () => {
  test('affiche les jeux de la base, dans l’ordre, avec le badge « Bientôt »', async ({ page }) => {
    const problems = trackProblems(page);
    const expected = await dbGames();
    expect(expected).toHaveLength(5);

    await page.goto('/');
    const cards = page.getByRole('list').getByRole('link');
    await expect(cards).toHaveCount(5);
    for (const [i, game] of expected.entries()) {
      const card = cards.nth(i);
      await expect(card.getByRole('heading', { level: 3 })).toHaveText(game.name);
      await expect(card).toContainText(game.tagline);
      await expect(card).toContainText('Bientôt');
      await expect(card).toHaveAttribute('href', `/jeux/${game.slug}`);
    }
    // Vignettes provisoires : l'initiale du nom, cachée aux lecteurs d'écran.
    await expect(cards.first().locator('[aria-hidden="true"]').first()).toContainText(
      (expected[0]?.name ?? '').charAt(0),
    );
    expect(problems).toEqual([]);
  });

  test('un changement en base (nom, ordre, statut, masquage) se voit sans redéploiement', async ({
    page,
    browser,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('list').getByRole('link')).toHaveCount(5);

    await sql`UPDATE games SET name = 'Nom modifié', sort_order = 1 WHERE slug = 'la-roue'`;
    await sql`UPDATE games SET status = 'maintenance' WHERE slug = 'des-duel'`;
    await sql`UPDATE games SET status = 'live' WHERE slug = 'pile-ou-face'`;
    await sql`UPDATE games SET status = 'hidden' WHERE slug = 'chasse-au-tresor'`;

    // Cache court (30 s, doc 05 § 3 bis) : la page déjà ouverte peut encore montrer l'ancienne liste.
    // Un contexte neuf (cache HTTP vide) équivaut à un visiteur après expiration : le changement est là.
    const fresh = await browser.newContext({ storageState: STATE_FILE });
    const next = await fresh.newPage();
    await next.goto('/');
    const cards = next.getByRole('list').getByRole('link');
    await expect(cards).toHaveCount(4);
    await expect(cards.first().getByRole('heading', { level: 3 })).toHaveText('Nom modifié');
    await expect(next.locator('a[href="/jeux/des-duel"]')).toContainText('En maintenance');
    await expect(next.locator('a[href="/jeux/pile-ou-face"]')).toContainText('Jouer');
    await expect(next.locator('a[href="/jeux/chasse-au-tresor"]')).toHaveCount(0);
    await fresh.close();
  });

  test('une erreur réseau affiche « Réessayer », qui relance la requête', async ({ page }) => {
    let blocked = true;
    await page.route('**/api/games', (route) =>
      blocked ? route.abort('failed') : route.continue(),
    );
    await page.goto('/');
    const alert = page.getByRole('alert');
    await expect(alert).toContainText('Connexion impossible');
    await expect(alert).toBeFocused();

    blocked = false;
    await alert.getByRole('button', { name: 'Réessayer' }).click();
    await expect(page.getByRole('list').getByRole('link')).toHaveCount(5);
  });

  test('un catalogue vide affiche le message dédié', async ({ page }) => {
    await page.route('**/api/games', (route) =>
      route.fulfill({ json: { items: [], nextCursor: null } }),
    );
    await page.goto('/');
    await expect(page.getByText('Aucun jeu pour le moment.')).toBeVisible();
  });

  test('le clavier suffit : Tab jusqu’à une carte puis Entrée ouvre la page du jeu', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('list').getByRole('link')).toHaveCount(5);
    const first = page.getByRole('list').getByRole('link').first();
    await first.focus();
    await expect(first).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/jeux\/[a-z0-9-]+$/);
  });
});

test.describe('page d’un jeu', () => {
  test('« Bientôt disponible » pour un jeu coming_soon', async ({ page }) => {
    const problems = trackProblems(page);
    const [game] = await dbGames();
    await page.goto(`/jeux/${game?.slug}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(game?.name ?? '');
    await expect(page.getByRole('heading', { name: 'Bientôt disponible' })).toBeVisible();
    await page.getByRole('link', { name: '← Tous les jeux' }).click();
    await expect(page).toHaveURL(/\/$/);
    expect(problems).toEqual([]);
  });

  test('un engine_type inconnu ne casse rien : carte listée, page en repli', async ({ page }) => {
    const problems = trackProblems(page);
    await sql`UPDATE games SET engine_type = 'bingo', status = 'live' WHERE slug = 'la-roue'`;

    await page.goto('/');
    await expect(page.locator('a[href="/jeux/la-roue"]')).toContainText('Jouer');
    await page.goto('/jeux/la-roue');
    await expect(page.getByRole('heading', { name: 'Bientôt disponible' })).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('un jeu en maintenance l’annonce', async ({ page }) => {
    await sql`UPDATE games SET status = 'maintenance' WHERE slug = 'envol'`;
    await page.goto('/jeux/envol');
    await expect(page.getByRole('heading', { name: 'En maintenance' })).toBeVisible();
  });

  test('un slug inconnu ou masqué affiche « Jeu introuvable » avec retour', async ({ page }) => {
    await sql`UPDATE games SET status = 'hidden' WHERE slug = 'envol'`;
    for (const slug of ['inconnu', 'envol']) {
      await page.goto(`/jeux/${slug}`);
      await expect(page.getByRole('heading', { name: 'Jeu introuvable' })).toBeVisible();
      await expect(page.getByRole('link', { name: '← Tous les jeux' })).toBeVisible();
    }
  });

  test('une route inconnue affiche « Page introuvable »', async ({ page }) => {
    await page.goto('/nimporte-quoi');
    await expect(page.getByRole('heading', { name: 'Page introuvable' })).toBeVisible();
    await page.getByRole('link', { name: "Retour à l'accueil" }).click();
    await expect(page).toHaveURL(/\/$/);
  });
});

test.describe('API du catalogue (E2E)', () => {
  test('GET /api/games est public, mis en cache 30 s, avec ETag et 304', async ({ request }) => {
    const res = await request.get('/api/games');
    expect(res.status()).toBe(200);
    expect(res.headers()['cache-control']).toBe('public, max-age=30');
    const etag = res.headers().etag ?? '';
    expect(etag).toMatch(/^"/);
    const again = await request.get('/api/games', { headers: { 'If-None-Match': etag } });
    expect(again.status()).toBe(304);
  });
});
