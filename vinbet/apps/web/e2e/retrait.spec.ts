import { execFileSync } from 'node:child_process';
import {
  expect,
  test,
  type APIRequestContext,
  type APIResponse,
  type Page,
} from '@playwright/test';
import postgres from 'postgres';

/**
 * Retraits (L5) contre le FAUX SasPay et le FAUX relais (port 8788, `/relay`) : formulaire, code de
 * confirmation envoyé au numéro du compte, annulation d'un retrait en vérification, approbation manuelle
 * (script `tools/scripts/withdrawals.mjs`), envoi jusqu'à « Retrait envoyé », puis auto-approbation.
 * Le dernier chiffre du numéro du COMPTE pilote le faux SasPay (…6 : succès). Une seule connexion pour tout
 * le fichier (limiteur local AUTH_LIMITER). Scénarios « sandbox » : non validés tant que I-11 manque.
 */

const ORIGIN = 'http://localhost:8787';
const PHONE = '+22670123456';
const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error('DATABASE_URL manquante (npm run test:e2e la fournit)');
const sql = postgres(databaseUrl, { max: 1, onnotice: () => undefined });

const STATE_FILE = 'test-results/retrait-session.json';
test.use({ storageState: STATE_FILE });
test.describe.configure({ mode: 'serial' });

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

  const rows = await sql<{ id: string; kind: string }[]>`
    SELECT id, kind FROM ledger_accounts WHERE user_id = ${userId} OR user_id IS NULL`;
  accounts = Object.fromEntries(rows.map((r) => [r.kind, r.id]));
});

test.afterAll(async () => {
  await sql.end({ timeout: 1 });
});

/** Dépôt crédité directement dans le grand livre (la caisse de dépôt a son propre fichier E2E). */
async function fund(amount: number): Promise<void> {
  const id = crypto.randomUUID();
  await sql.begin(async (tx) => {
    const created = await tx<{ id: string }[]>`
      INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
      VALUES ('deposit', 'deposit', ${id}, ${`deposit:${id}`}) RETURNING id`;
    const lines = [
      { account: accounts.user_cash ?? '', amount },
      { account: accounts.psp_clearing ?? '', amount: -amount },
    ].sort((a, b) => (a.account < b.account ? -1 : 1));
    for (const l of lines) {
      await tx`INSERT INTO ledger_postings (entry_id, account_id, amount)
               VALUES (${created[0]?.id ?? ''}, ${l.account}, ${l.amount})`;
    }
  });
}

/** Les délais d'envoi de code (60 s, 2 min…) s'appliquent aussi aux retraits : on vieillit les défis (aussi ceux des exécutions précédentes : même numéro). */
async function ageWithdrawalChallenges(): Promise<void> {
  await sql`
    UPDATE otp_challenges SET created_at = created_at - interval '2 days'
     WHERE purpose = 'withdrawal'`;
}

async function lastCode(request: APIRequestContext): Promise<string> {
  const sms = await request.get(`/api/_dev/last-otp?phone=${encodeURIComponent(PHONE)}`);
  return ((await sms.json()) as { code: string }).code;
}

async function openForm(page: Page): Promise<void> {
  await page.goto('/caisse/retrait');
  await expect(page.getByRole('heading', { level: 1, name: "Retirer de l'argent" })).toBeVisible();
}

/** Remplit le formulaire, demande le code, le saisit et valide : mène au suivi du retrait. */
async function withdraw(page: Page, amount: number): Promise<string> {
  await ageWithdrawalChallenges();
  await page.getByRole('radio', { name: 'Moov Money' }).check();
  await page.getByLabel('Montant (FCFA)').fill(String(amount));
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await expect(page.getByTestId('code-sent')).toBeVisible();
  await page.getByLabel('Code de confirmation').fill(await lastCode(page.request));
  await page.getByRole('button', { name: /^Retirer \d/ }).click();
  await expect(page).toHaveURL(/\/caisse\/retrait\/[0-9a-f-]{36}$/);
  return /([0-9a-f-]{36})$/.exec(page.url())?.[1] ?? '';
}

function approveByScript(id: string): void {
  execFileSync('node', ['../../tools/scripts/withdrawals.mjs', 'approve', id, '--by', 'e2e'], {
    env: process.env,
    stdio: 'pipe',
  });
}

/** Déclenche le cron des 5 minutes (outbox) : wrangler dev n'horloge pas les crons. */
async function runCron(request: APIRequestContext): Promise<void> {
  const res = await request.get('/cdn-cgi/local/scheduled?cron=*/5+*+*+*+*');
  expect(res.ok()).toBe(true);
}

test('sans solde : « Retirer » est visible, l’écran explique « Aucun montant disponible »', async ({
  page,
}) => {
  const problems = trackProblems(page);
  await page.goto('/portefeuille');
  await page.getByRole('link', { name: 'Retirer' }).click();
  await expect(page).toHaveURL(/\/caisse\/retrait$/);
  await expect(
    page.getByRole('heading', { level: 2, name: 'Aucun montant disponible' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recevoir le code' })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('formulaire : numéro du compte non modifiable, plage, frais « environ », aucun appel avant le code', async ({
  page,
}) => {
  await fund(30_000);
  let started = 0;
  page.on('request', (req) => {
    if (req.method() === 'POST' && req.url().endsWith('/api/withdrawals/otp')) started += 1;
  });
  const problems = trackProblems(page);
  await openForm(page);
  await expect(page.getByTestId('beneficiary')).toContainText('+226');
  await expect(page.getByTestId('beneficiary')).not.toContainText('70123456'); // masqué
  await expect(page.getByTestId('available')).toContainText(/30\s000 FCFA/);
  await expect(page.getByRole('textbox')).toHaveCount(1); // le montant seulement : aucun champ de numéro
  await page.getByRole('radio', { name: 'Moov Money' }).check();
  await page.getByLabel('Montant (FCFA)').fill('1999');
  await expect(page.getByText(/Le montant doit être compris entre 2\s000 FCFA et/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Recevoir le code' })).toBeDisabled();
  await page.getByLabel('Montant (FCFA)').fill('40000');
  await expect(page.getByText(/Le montant doit être compris/)).toBeVisible(); // plafonné au solde
  await page.getByRole('button', { name: 'Tout retirer' }).click();
  await expect(page.getByLabel('Montant (FCFA)')).toHaveValue('30000');
  await page.getByLabel('Montant (FCFA)').fill('5000');
  await expect(page.getByTestId('fee-estimate')).toContainText(/environ/);
  expect(started).toBe(0);
  expect(problems).toEqual([]);
});

test('code faux : refus avec les essais restants, rien n’est créé ; code juste : retrait en vérification, annulable', async ({
  page,
}) => {
  const problems = trackProblems(page);
  await openForm(page);
  await ageWithdrawalChallenges();
  await page.getByRole('radio', { name: 'Moov Money' }).check();
  await page.getByLabel('Montant (FCFA)').fill('5000');
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await expect(page.getByTestId('code-sent')).toBeVisible();
  const good = await lastCode(page.request);
  const wrong = good === '000000' ? '111111' : '000000';
  await page.getByLabel('Code de confirmation').fill(wrong);
  await page.getByRole('button', { name: /^Retirer \d/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Code incorrect' })).toContainText(
    /essai/,
  );
  await expect(page.getByLabel('Code de confirmation')).toHaveValue(''); // jamais conservé
  expect(await sql`SELECT 1 FROM withdrawals WHERE user_id = ${userId}`).toHaveLength(0);

  // Modifier le montant remet à l'étape 1 (le code est lié au montant).
  await page.getByLabel('Montant (FCFA)').fill('6000');
  await expect(page.getByLabel('Code de confirmation')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Recevoir le code' })).toBeEnabled();

  // Retour à 5 000 : nouveau code, valide cette fois.
  await page.getByLabel('Montant (FCFA)').fill('5000');
  await ageWithdrawalChallenges();
  await page.getByRole('button', { name: 'Recevoir le code' }).click();
  await expect(page.getByTestId('code-sent')).toBeVisible();
  await page.getByLabel('Code de confirmation').fill(await lastCode(page.request));
  await page.getByRole('button', { name: /^Retirer \d/ }).click();
  await expect(page).toHaveURL(/\/caisse\/retrait\/[0-9a-f-]{36}$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Retrait en cours de vérification' }),
  ).toBeVisible();

  // Annulation avec confirmation : l'argent revient sur le solde.
  await page.getByRole('button', { name: 'Annuler ce retrait' }).click();
  await page.getByTestId('cancel-confirm').click();
  await expect(
    page.getByRole('heading', { level: 1, name: "Ce retrait n'a pas abouti" }),
  ).toBeVisible();
  await expect(page.getByText(/Vos 5\s000 FCFA ont été remis sur votre solde/)).toBeVisible();
  await page.goto('/portefeuille');
  await expect(page.getByText(/30\s000 FCFA/).first()).toBeVisible();
  // Le 422 du code faux est attendu (le navigateur le journalise) ; tout autre problème échoue.
  expect(problems.filter((p) => !p.includes('status of 422'))).toEqual([]);
});

test('premier retrait : approbation manuelle, puis envoi et « Retrait envoyé » avec frais et solde relu', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const problems = trackProblems(page);
  await openForm(page);
  const id = await withdraw(page, 5_000);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Retrait en cours de vérification' }),
  ).toBeVisible();

  approveByScript(id);
  await runCron(page.request);

  await expect(
    page.getByRole('heading', { level: 1, name: /^Retrait envoyé : 4\s950 FCFA reçus sur \+226/ }),
  ).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(/Frais : 50 FCFA/)).toBeVisible();
  await expect(page.getByTestId('new-balance')).toContainText(/25\s000 FCFA/);
  await expect(page.getByRole('button', { name: /Annuler/ })).toHaveCount(0);
  expect(problems).toEqual([]);
});

test('retrait suivant (≤ seuil, joueur déjà payé) : auto-approuvé, envoyé sans intervention', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const problems = trackProblems(page);
  await openForm(page);
  await withdraw(page, 3_000);
  // Jamais de bouton d'annulation : le retrait n'est pas en attente de vérification.
  await expect(page.getByRole('button', { name: 'Annuler ce retrait' })).toHaveCount(0);
  await expect(
    page.getByRole('heading', { level: 1, name: /^Retrait envoyé : 2\s970 FCFA reçus/ }),
  ).toBeVisible({ timeout: 60_000 });
  await page.getByRole('link', { name: 'Voir le portefeuille' }).click();
  await expect(page.getByText(/22\s000 FCFA/).first()).toBeVisible();
  await expect(page.getByText('Retrait demandé').first()).toBeVisible();
  expect(problems).toEqual([]);
});

test('« Mes retraits » liste les retraits avec leur état ; un id inconnu → « Retrait introuvable »', async ({
  page,
}) => {
  await openForm(page);
  const list = page.getByRole('list').filter({ has: page.getByRole('link') });
  await expect(list.getByRole('link')).toHaveCount(3);
  await expect(list.getByRole('link').first()).toHaveAccessibleName(/Envoyé$/);
  await expect(list.getByRole('link').nth(2)).toHaveAccessibleName(/Remboursé$/);
  await page.goto('/caisse/retrait/00000000-0000-4000-8000-000000000000');
  await expect(page.getByRole('heading', { level: 1, name: 'Retrait introuvable' })).toBeVisible();
});
