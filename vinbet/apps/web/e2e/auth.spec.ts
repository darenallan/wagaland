import { expect, test, type APIRequestContext, type Page } from '@playwright/test';

/** Parcours d'authentification (L1) : numéro → code SMS fictif → bienvenue → accueil → déconnexion. */

const ORIGIN = 'http://localhost:8787';
const PHONE_NATIONAL = '70123456';
const PHONE_E164 = '+22670123456';

async function resetOtp(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/_dev/otp-reset', { headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(204);
}

async function resetAuth(request: APIRequestContext): Promise<void> {
  const res = await request.post('/api/_dev/auth-reset', { headers: { Origin: ORIGIN } });
  expect(res.status()).toBe(204);
}

async function lastCode(request: APIRequestContext): Promise<string> {
  const res = await request.get(`/api/_dev/last-otp?phone=${encodeURIComponent(PHONE_E164)}`);
  expect(res.status()).toBe(200);
  return ((await res.json()) as { code: string }).code;
}

function trackProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on('console', (msg) => {
    // Un 401 de `GET /api/me` (pas de session) est un cas nominal que le navigateur journalise lui-même.
    if (msg.type() === 'error' && !msg.text().includes('status of 401')) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

async function requestCode(page: Page): Promise<void> {
  await page.goto('/connexion');
  await page.getByLabel('Numéro de téléphone mobile').fill(PHONE_NATIONAL);
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await expect(page.getByLabel('Code à 6 chiffres')).toBeVisible();
}

test.describe('authentification (L1)', () => {
  test.beforeEach(async ({ request }) => {
    await resetAuth(request);
  });

  test('sans session, la racine renvoie vers /connexion (sans violation CSP)', async ({ page }) => {
    const problems = trackProblems(page);
    await page.goto('/');
    await expect(page).toHaveURL(/\/connexion$/);
    await expect(
      page.getByRole('heading', { name: 'Connectez-vous ou créez votre compte' }),
    ).toBeVisible();
    // Les 7 pays, et seulement eux.
    await expect(page.getByLabel('Pays').locator('option')).toHaveCount(7);
    expect(problems).toEqual([]);
  });

  test('inscription complète, déconnexion, puis reconnexion avec le même numéro', async ({
    page,
    request,
  }) => {
    const problems = trackProblems(page);

    // 1. Inscription : numéro → code → prénom et nom → accueil.
    await requestCode(page);
    await expect(page.getByText('Code envoyé au +226')).toBeVisible();
    await page.getByLabel('Code à 6 chiffres').fill(await lastCode(request));
    await page.getByRole('button', { name: 'Valider' }).click();

    await expect(page).toHaveURL(/\/bienvenue$/);
    await page.getByLabel('Prénom').fill('Awa');
    await page.getByLabel('Nom', { exact: true }).fill('Traoré');
    await page.getByRole('button', { name: 'Continuer' }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Bonjour Awa' })).toBeVisible();

    // La session survit à un rechargement ; le cookie est HttpOnly (illisible par le JavaScript).
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Bonjour Awa' })).toBeVisible();
    expect(await page.evaluate(() => document.cookie)).not.toContain('vb_sid');
    // Aucune donnée d'authentification dans le stockage du navigateur (DF-31) : seules les clés
    // internes de SvelteKit (position de défilement) peuvent exister.
    const keys = await page.evaluate(() => [
      ...Object.keys(localStorage),
      ...Object.keys(sessionStorage),
    ]);
    expect(keys.filter((k) => !k.startsWith('sveltekit:'))).toEqual([]);

    // 2. Déconnexion : retour sur /connexion, l'accès à / est de nouveau refusé.
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await expect(page).toHaveURL(/\/connexion$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/connexion$/);

    // 3. Reconnexion avec le même numéro (les délais progressifs sont remis à zéro côté base de test).
    await resetOtp(request);
    await requestCode(page);
    await page.getByLabel('Code à 6 chiffres').fill(await lastCode(request));
    await page.getByRole('button', { name: 'Valider' }).click();
    // Compte déjà complété : directement l'accueil, sans repasser par /bienvenue.
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { name: 'Bonjour Awa' })).toBeVisible();

    expect(problems).toEqual([]);
  });

  test('un code faux affiche le message et les essais restants', async ({ page }) => {
    await requestCode(page);
    await page.getByLabel('Code à 6 chiffres').fill('000000');
    await page.getByRole('button', { name: 'Valider' }).click();
    await expect(page.getByRole('alert')).toContainText('Code incorrect.');
    await expect(page.getByRole('alert')).toContainText('4 essais');
    await expect(page).toHaveURL(/\/connexion$/);
  });

  test('un numéro d’un autre pays est refusé sans passer à l’étape du code', async ({ page }) => {
    await page.goto('/connexion');
    await page.getByLabel('Numéro de téléphone mobile').fill('+33612345678');
    await page.getByRole('button', { name: 'Recevoir le code' }).click();
    await expect(page.getByRole('alert')).toContainText("pays n'est pas pris en charge");
    await expect(page.getByLabel('Code à 6 chiffres')).toHaveCount(0);
  });

  test('un second envoi immédiat impose un délai progressif', async ({ page }) => {
    await requestCode(page);
    await page.getByRole('button', { name: 'Changer de numéro' }).click();
    await page.getByLabel('Numéro de téléphone mobile').fill(PHONE_NATIONAL);
    await page.getByRole('button', { name: 'Recevoir le code' }).click();
    await expect(page.getByRole('alert')).toContainText('Veuillez patienter');
    await expect(page.getByRole('alert')).toContainText('Réessayez dans');
  });
});

test.describe('API d’authentification (E2E)', () => {
  test('les routes sensibles refusent une origine étrangère', async ({ request }) => {
    const res = await request.post('/api/auth/logout', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status()).toBe(403);
  });

  test('GET /api/me sans session répond 401 au format d’erreur unique', async ({ request }) => {
    const res = await request.get('/api/me');
    expect(res.status()).toBe(401);
    expect(await res.json()).toMatchObject({ error: { code: 'unauthenticated' } });
  });
});
