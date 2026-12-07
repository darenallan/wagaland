import { describe, expect, it } from 'vitest';
import { createLogger } from '../../lib/logger.ts';
import {
  assertSaspayBaseUrl,
  getSaspayClient,
  SASPAY_LIVE_BASE,
  SASPAY_SANDBOX_BASE,
  SaspayConfigError,
} from './config.ts';

describe('cohérence environnement ↔ URL SasPay (critère 21)', () => {
  it.each([
    ['production', SASPAY_LIVE_BASE, true],
    ['production', `${SASPAY_LIVE_BASE}/`, true],
    ['production', SASPAY_SANDBOX_BASE, false],
    ['production', 'http://localhost:8788/api/v1', false],
    ['staging', SASPAY_SANDBOX_BASE, true],
    ['staging', SASPAY_LIVE_BASE, false],
    ['staging', 'http://localhost:8788/api/v1', false],
    ['local', 'http://localhost:8788/api/v1', true],
    ['local', 'http://127.0.0.1:8788/api/v1', true],
    ['local', SASPAY_SANDBOX_BASE, true],
    ['local', SASPAY_LIVE_BASE, false],
    ['local', 'https://evil.example/api/v1', false],
    ['local', 'pas une url', false],
  ] as const)('%s + %s → %s', (appEnv, url, accepted) => {
    if (accepted) expect(() => assertSaspayBaseUrl(appEnv, url)).not.toThrow();
    else expect(() => assertSaspayBaseUrl(appEnv, url)).toThrow(SaspayConfigError);
  });

  it('le préfixe sk_test_ ne change rien : seule l’URL compte', () => {
    expect(() =>
      getSaspayClient(
        {
          APP_ENV: 'production',
          SASPAY_BASE_URL: SASPAY_SANDBOX_BASE,
          SASPAY_PAYIN_KEY: 'sk_live_x',
          SASPAY_CUSTOMER_EMAIL_DOMAIN: 'vinvest.win',
        },
        createLogger('error'),
      ),
    ).toThrow(SaspayConfigError);
  });

  it('clé absente : refus, et le message ne contient aucune valeur secrète', () => {
    try {
      getSaspayClient(
        {
          APP_ENV: 'local',
          SASPAY_BASE_URL: 'http://localhost:8788/api/v1',
          SASPAY_CUSTOMER_EMAIL_DOMAIN: 'vinbet.test',
        },
        createLogger('error'),
      );
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(SaspayConfigError);
      expect((err as Error).message).toBe('SASPAY_PAYIN_KEY manquante');
    }
  });
});
