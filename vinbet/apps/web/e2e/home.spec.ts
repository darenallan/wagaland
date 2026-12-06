import { expect, test } from '@playwright/test';

// Depuis L1, la racine exige une session : l'accueil connecté est couvert par auth.spec.ts.
test.describe('thèmes A/B (L0, DF-34)', () => {
  test('le thème est attribué par le Worker, stable au rechargement, avec les couleurs de la marque', async ({
    page,
    context,
  }) => {
    await page.goto('/connexion');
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
    await page.goto('/connexion?vb_theme=indigo');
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
