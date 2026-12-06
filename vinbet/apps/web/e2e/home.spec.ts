import { expect, test } from '@playwright/test';

test.describe('page d’accueil (L0)', () => {
  test('affiche la marque, sans erreur de console ni violation CSP', async ({ page }) => {
    const problems: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
    });
    page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));

    await page.goto('/');
    await expect(page).toHaveTitle('VinBet');
    await expect(page.getByRole('heading', { name: 'VinBet', includeHidden: true })).toBeAttached();
    await expect(page.getByText('La plateforme arrive bientôt.')).toBeVisible();
    await expect(page.locator('svg[aria-label="VinBet"]')).toBeVisible();

    expect(problems).toEqual([]);
  });

  test('SANS consentement : thème encre, aucun cookie posé (consentement requis par défaut)', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'encre');
    await expect(page.locator('html')).not.toHaveAttribute('data-theme-server');
    const names = (await context.cookies()).map((c) => c.name);
    expect(names).not.toContain('vb_theme');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'encre');
    expect((await context.cookies()).map((c) => c.name)).not.toContain('vb_theme');
  });

  test('AVEC consentement : thème attribué par le Worker, stable, couleurs de la marque', async ({
    page,
    context,
    baseURL,
  }) => {
    await context.addCookies([{ name: 'vb_consent', value: 'granted', url: baseURL ?? '' }]);
    await page.goto('/');
    const html = page.locator('html');
    await expect(html).toHaveAttribute('data-theme-server', '');
    const theme = await html.getAttribute('data-theme');
    expect(['encre', 'indigo']).toContain(theme);

    const cookies = await context.cookies();
    expect(cookies.find((c) => c.name === 'vb_theme')?.value).toBe(theme);

    const background = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
    expect(background).toBe(theme === 'encre' ? 'rgb(14, 27, 44)' : 'rgb(23, 22, 58)');

    await page.reload();
    await expect(html).toHaveAttribute('data-theme', theme ?? '');
  });

  test('?vb_theme= force un thème pour la QA', async ({ page }) => {
    await page.goto('/?vb_theme=indigo');
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'indigo');
  });
});

test.describe('API (L0)', () => {
  test('GET /api/health répond 200 avec la base locale', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toMatchObject({ status: 'ok', db: 'ok' });
    expect(res.headers()['x-request-id']).toBeTruthy();
    expect(res.headers()['cache-control']).toBe('no-store');
  });

  test('/api/_dev/ping existe en local', async ({ request }) => {
    const res = await request.get('/api/_dev/ping');
    expect(res.status()).toBe(200);
  });

  test('une route inconnue renvoie le format d’erreur unique', async ({ request }) => {
    const res = await request.get('/api/nope');
    expect(res.status()).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
  });
});
