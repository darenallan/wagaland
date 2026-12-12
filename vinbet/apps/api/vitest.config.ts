import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Tests d'API : dans le runtime Workers (workerd), contre une VRAIE base PostgreSQL (doc 02 § 9).
const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ??
  'postgres://vinbet:vinbet@localhost:5432/vinbet_test?sslmode=disable';

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      miniflare: {
        hyperdrives: { HYPERDRIVE: TEST_DATABASE_URL },
        bindings: {
          HEALTH_CACHE_TTL_MS: '0',
          LOG_LEVEL: 'error',
          OTP_PEPPER: 'test-pepper-0123456789abcdef0123456789abcdef',
          // Jeux instantanés (L7) : clé maître factice (celle des vecteurs de référence partagés).
          GAME_SEED_KEY: 'test-game-seed-key-0123456789abcdef-NOT-A-SECRET',
          SMS_PROVIDER: 'fake',
          TURNSTILE_PROVIDER: 'fake',
          // SasPay : le faux tourne en processus (tools/fake-saspay/src/core.ts), jamais le vrai.
          SASPAY_PAYIN_KEY: 'sk_test_fake_local_only',
          SASPAY_WEBHOOK_SECRET: 'whsec_test_secret_0123456789abcdef',
          SASPAY_WEBHOOK_SECRET_PREVIOUS: 'whsec_test_previous_0123456789abcdef',
          // Retraits (L5) : clé factice des ordres (celle des vecteurs partagés) ; le faux relais tourne en processus.
          PAYOUT_ORDER_HMAC_KEY: 'test-payout-order-key-0123456789abcdef-NOT-A-SECRET',
          PAYOUT_RELAY_ACCESS_CLIENT_ID: 'test-access-id',
          PAYOUT_RELAY_ACCESS_CLIENT_SECRET: 'test-access-secret',
          // Tests de propriétés du grand livre (doc 07 § 7) : graine rejouable, nombre de séquences.
          PROPERTY_SEED: process.env.PROPERTY_SEED ?? '20261206',
          PROPERTY_RUNS: process.env.PROPERTY_RUNS ?? '50',
        },
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Les tests d'intégration partagent une même base PostgreSQL : pas de parallélisme entre fichiers.
    fileParallelism: false,
  },
});
