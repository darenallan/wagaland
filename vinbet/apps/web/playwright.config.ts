import { defineConfig, devices } from '@playwright/test';

/**
 * E2E (doc 14 § 2) : Playwright contre `wrangler dev` (le Worker sert l'API ET le build du front)
 * + build du web. Prérequis : `npm run build -w @vinbet/web` et PostgreSQL local démarré.
 * `PW_CHROMIUM_PATH` permet d'utiliser un Chromium préinstallé.
 */
const PORT = 8787;

export default defineConfig({
  testDir: './e2e',
  // Les scénarios partagent la même base locale (délais OTP, faux SMS) : exécution en série.
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'off',
    launchOptions: process.env.PW_CHROMIUM_PATH
      ? { executablePath: process.env.PW_CHROMIUM_PATH }
      : {},
  },
  projects: [{ name: 'mobile-chrome', use: { ...devices['Pixel 7'] } }],
  webServer: [
    {
      command: `npx wrangler dev --port ${PORT} --var APP_ORIGIN:http://localhost:${PORT}`,
      cwd: '../api',
      url: `http://localhost:${PORT}/api/health`,
      reuseExistingServer: !process.env.CI,
      timeout: 120_000,
      env: { WRANGLER_SEND_METRICS: 'false' },
    },
    {
      // Faux SasPay (L4, doc 08 § 10) : termine seul les paiements ~1 s après leur création et envoie
      // le webhook signé à l'API locale (le secret est celui de `.dev.vars.example`).
      command: 'node ../../tools/fake-saspay/src/server.ts',
      url: 'http://localhost:8788/_fake/payments',
      reuseExistingServer: !process.env.CI,
      timeout: 30_000,
      env: {
        APP_ENV: 'local',
        FAKE_SASPAY_WEBHOOK_URL: `http://localhost:${PORT}/api/webhooks/saspay`,
        FAKE_SASPAY_WEBHOOK_SECRET: 'whsec_fake_local_only',
        FAKE_SASPAY_AUTO_COMPLETE_MS: '800',
      },
    },
  ],
});
