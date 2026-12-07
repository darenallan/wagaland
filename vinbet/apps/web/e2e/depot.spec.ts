import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';

/**
 * Dépôts SasPay (L4) contre le FAUX SasPay (port 8788) : succès `…0`, échec `…1`, attente `…9`,
 * redirection `wave_ci`, code Wizall, Orange (code de pré-paiement), Niger (Airtel seul).
 * Le dernier chiffre du numéro DÉBITÉ pilote le résultat (doc 08 § 10). Chaque exécution utilise des
 * numéros débités neufs (limite de 5 dépôts/h par numéro). Les scénarios « sandbox » (mêmes numéros magiques)
 * restent non validés tant que les clés I-10 manquent.
 */

const ORIGIN = 'http://localhost:8787';
const FAKE = 'http://localhost:8788';
const ACCOUNT = { BF: '70555501', CI: '0707555501', SN: '775555501', NE: '93555501' } as const;
type Country = keyof typeof ACCOUNT;

let counter = 0;
/** Numéro national mobile valide, neuf à chaque appel, dont le dernier chiffre pilote le faux SasPay. */
function payer(country: Country, lastDigit: number): string {
  counter += 1;
  const random = String(Math.floor(Math.random() * 1e6) + counter).padStart(7, '0');
  switch (country) {
    case 'BF':
      return `70${random.slice(-5)}${String(lastDigit)}`;
    case 'SN':
      return `77${random.slice(-6)}${String(lastDigit)}`;
    case 'CI':
      return `07${random.slice(-7)}${String(lastDigit)}`;
    case 'NE':
      return `93${random.slice(-5)}${String(lastDigit)}`;
  }
}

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

const STATES: Record<Country, string> = {
  BF: 'test-results/depot-bf.json',
  CI: 'test-results/depot-ci.json',
  SN: 'test-results/depot-sn.json',
  NE: 'test-results/depot-ne.json',
};

async function signUp(browser: Browser, country: Country): Promise<void> {
  const context: BrowserContext = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  const request = context.request;
  const headers = { Origin: ORIGIN };
  const calling = { BF: '226', CI: '225', SN: '221', NE: '227' }[country];
  const national = ACCOUNT[country];
  const start = await postWithRetry(request, '/api/auth/otp/start', {
    headers,
    data: { country, phone: national, turnstileToken: 'XXXX.DUMMY.TOKEN.XXXX' },
  });
  expect(start.status()).toBe(200);
  const { challengeId } = (await start.json()) as { challengeId: string };
  const sms = await request.get(
    `/api/_dev/last-otp?phone=${encodeURIComponent(`+${calling}${national}`)}`,
  );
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
  await context.storageState({ path: STATES[country] });
  await context.close();
}

test.beforeAll(async ({ browser }) => {
  // Le limiteur local (20 requêtes/min) peut imposer une attente de 60 s après les autres fichiers.
  test.setTimeout(150_000);
  // Un seul `auth-reset`, puis une connexion par pays (le limiteur local autorise 20 requêtes/min).
  const context = await browser.newContext({
    baseURL: ORIGIN,
    storageState: { cookies: [], origins: [] },
  });
  await context.request.post('/api/_dev/auth-reset', { headers: { Origin: ORIGIN } });
  await context.close();
  for (const country of Object.keys(STATES) as Country[]) await signUp(browser, country);
});

async function openDepositPage(page: Page): Promise<void> {
  await page.goto('/caisse/depot');
  await expect(page.getByRole('heading', { level: 1, name: "Déposer de l'argent" })).toBeVisible();
}

async function fillAndPay(
  page: Page,
  options: { network: string; amount: number; payerPhone: string; otp?: string },
): Promise<void> {
  await page.getByRole('radio', { name: options.network }).check();
  await page.getByLabel('Montant (FCFA)').fill(String(options.amount));
  await page.getByLabel('Numéro Mobile Money à débiter').fill(options.payerPhone);
  if (options.otp !== undefined) await page.getByLabel('Code de paiement').fill(options.otp);
  await page.getByRole('button', { name: /^Payer \d/ }).click();
}

test.describe('BF : Moov Money et Orange Money', () => {
  test.use({ storageState: STATES.BF });

  test('le portefeuille propose « Déposer » qui ouvre la caisse ; le numéro du compte est pré-rempli', async ({
    page,
  }) => {
    const problems = trackProblems(page);
    await page.goto('/portefeuille');
    await page.getByRole('link', { name: 'Déposer' }).click();
    await expect(page).toHaveURL(/\/caisse\/depot$/);
    await expect(page.getByLabel('Numéro Mobile Money à débiter')).toHaveValue(ACCOUNT.BF);
    await expect(page.getByRole('radio')).toHaveCount(2);
    await expect(page.getByRole('radio', { name: 'Moov Money' })).not.toBeChecked();
    expect(problems).toEqual([]);
  });

  test('montant hors plage : erreur sous le champ, bouton désactivé, aucune requête de création', async ({
    page,
  }) => {
    let created = 0;
    page.on('request', (req) => {
      if (req.method() === 'POST' && req.url().endsWith('/api/deposits')) created += 1;
    });
    await openDepositPage(page);
    await page.getByRole('radio', { name: 'Moov Money' }).check();
    await page.getByLabel('Montant (FCFA)').fill('1999');
    await expect(
      page.getByText(/Le montant doit être compris entre 2\s000 FCFA et 1\s000\s000 FCFA/),
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /^Payer/ })).toBeDisabled();
    await page.getByLabel('Montant (FCFA)').fill('abc');
    await expect(page.getByText('Saisissez un montant en chiffres, sans virgule.')).toBeVisible();
    await page.getByRole('button', { name: /50\s000 FCFA/ }).click();
    await expect(page.getByLabel('Montant (FCFA)')).toHaveValue('50000');
    await expect(page.getByRole('button', { name: /^Payer/ })).toBeEnabled();
    expect(created).toBe(0);
  });

  test('succès (…0) : attente, puis « Dépôt confirmé » et nouveau solde relu', async ({ page }) => {
    const problems = trackProblems(page);
    await openDepositPage(page);
    await fillAndPay(page, { network: 'Moov Money', amount: 5000, payerPhone: payer('BF', 0) });
    await expect(page).toHaveURL(/\/caisse\/depot\/[0-9a-f-]{36}$/);
    await expect(
      page.getByRole('heading', {
        level: 1,
        name: /Validez le paiement sur votre téléphone|Dépôt confirmé/,
      }),
    ).toBeVisible();
    await expect(
      page.getByRole('heading', { level: 1, name: /Dépôt confirmé : \+5\s000 FCFA/ }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByTestId('new-balance')).toContainText(/5\s000 FCFA/);
    await page.getByRole('link', { name: 'Voir le portefeuille' }).click();
    await expect(page.getByText(/5\s000 FCFA/).first()).toBeVisible();
    await expect(page.getByText('Dépôt', { exact: true }).first()).toBeVisible();
    expect(problems).toEqual([]);
  });

  test('échec (…1) : « Le paiement n’a pas abouti », aucun crédit, « Réessayer » ramène au formulaire', async ({
    page,
  }) => {
    await openDepositPage(page);
    await fillAndPay(page, { network: 'Moov Money', amount: 3000, payerPhone: payer('BF', 1) });
    await expect(
      page.getByRole('heading', { level: 1, name: "Le paiement n'a pas abouti" }),
    ).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByText("Aucun montant n'a été crédité.")).toBeVisible();
    await page.getByRole('link', { name: 'Réessayer' }).click();
    await expect(page).toHaveURL(/\/caisse\/depot$/);
  });

  test('attente (…9) : reste en attente, « J’ai payé, vérifier » ne crédite rien', async ({
    page,
  }) => {
    await openDepositPage(page);
    await fillAndPay(page, { network: 'Moov Money', amount: 2000, payerPhone: payer('BF', 9) });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Validez le paiement sur votre téléphone' }),
    ).toBeVisible();
    await expect(page.getByText(/Une demande vient d'être envoyée au/)).toBeVisible();
    await page.getByRole('button', { name: "J'ai payé, vérifier" }).click();
    await page.waitForTimeout(2500);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Validez le paiement sur votre téléphone' }),
    ).toBeVisible();
  });

  test('Orange Money : le code de pré-paiement est exigé avant « Payer », puis jamais conservé', async ({
    page,
  }) => {
    await openDepositPage(page);
    await page.getByRole('radio', { name: 'Orange Money' }).check();
    await expect(
      page.getByText('Composez le code USSD de votre opérateur (factice).'),
    ).toBeVisible();
    await page.getByLabel('Montant (FCFA)').fill('5000');
    await page.getByLabel('Numéro Mobile Money à débiter').fill(payer('BF', 0));
    await expect(page.getByRole('button', { name: /^Payer/ })).toBeDisabled();
    await page.getByLabel('Code de paiement').fill('482913');
    await page.getByRole('button', { name: /^Payer \d/ }).click();
    await expect(page).toHaveURL(/\/caisse\/depot\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: /Dépôt confirmé/ })).toBeVisible({
      timeout: 30_000,
    });
    expect(await page.content()).not.toContain('482913');
  });

  test('un dépôt inconnu : « Dépôt introuvable »', async ({ page }) => {
    await page.goto(`/caisse/depot/${crypto.randomUUID()}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Dépôt introuvable' })).toBeVisible();
  });
});

test.describe('CI : Wave (redirection)', () => {
  test.use({ storageState: STATES.CI });

  test('« Continuer vers le paiement » → page factice → retour sur le suivi → crédité', async ({
    page,
  }) => {
    const problems = trackProblems(page);
    await openDepositPage(page);
    await fillAndPay(page, { network: 'Wave', amount: 5000, payerPhone: payer('CI', 0) });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Terminez votre paiement' }),
    ).toBeVisible();
    // Jamais de redirection automatique : un geste du joueur est nécessaire.
    await expect(page).toHaveURL(/\/caisse\/depot\/[0-9a-f-]{36}$/);
    const link = page.getByRole('link', { name: 'Continuer vers le paiement' });
    await expect(link).toHaveAttribute('href', new RegExp(`^${FAKE}/pay/`));
    await expect(link).toHaveAttribute('rel', /noopener/);
    await link.click();
    await page.getByRole('button', { name: 'Payer', exact: true }).click();
    await expect(page).toHaveURL(/\/caisse\/depot\/[0-9a-f-]{36}$/);
    await expect(page.getByRole('heading', { level: 1, name: /Dépôt confirmé/ })).toBeVisible({
      timeout: 30_000,
    });
    expect(problems).toEqual([]);
  });
});

test.describe('SN : Wizall (code après la demande)', () => {
  test.use({ storageState: STATES.SN });

  test('mauvais code puis bon code : crédité', async ({ page }) => {
    await openDepositPage(page);
    await fillAndPay(page, { network: 'Wizall Money', amount: 5000, payerPhone: payer('SN', 0) });
    await expect(
      page.getByRole('heading', { level: 1, name: 'Confirmez avec le code reçu par SMS' }),
    ).toBeVisible();
    await page.getByLabel('Code reçu par SMS').fill('000000');
    await page.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByText('Code incorrect ou expiré.')).toBeVisible();
    await page.getByLabel('Code reçu par SMS').fill('123456');
    await page.getByRole('button', { name: 'Confirmer' }).click();
    await expect(page.getByRole('heading', { level: 1, name: /Dépôt confirmé/ })).toBeVisible({
      timeout: 30_000,
    });
  });
});

test.describe('NE : Airtel Money seul (DF-07)', () => {
  test.use({ storageState: STATES.NE });

  test('un seul opérateur, présélectionné, et le message dédié', async ({ page }) => {
    await openDepositPage(page);
    await expect(page.getByRole('radio')).toHaveCount(1);
    await expect(page.getByRole('radio', { name: 'Airtel Money' })).toBeChecked();
    await expect(
      page.getByText('Seuls les comptes Airtel Money sont pris en charge au Niger pour le moment.'),
    ).toBeVisible();
  });
});

test.describe('sans session', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('le suivi d’un dépôt renvoie vers la connexion en gardant le retour interne', async ({
    page,
  }) => {
    const id = crypto.randomUUID();
    await page.goto(`/caisse/depot/${id}`);
    await expect(page).toHaveURL(
      new RegExp(`/connexion\\?redirect=${encodeURIComponent(`/caisse/depot/${id}`)}`),
    );
  });

  test('un paramètre redirect externe est ignoré', async ({ page }) => {
    await page.goto('/connexion?redirect=https://evil.example/');
    await expect(page).toHaveURL(/\/connexion/);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  });
});
