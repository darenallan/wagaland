import { describe, expect, it } from 'vitest';
import { call } from './helpers.ts';

describe('en-têtes communs de /api/*', () => {
  it('pose X-Request-Id (UUID généré), no-store et les en-têtes de sécurité', async () => {
    const res = await call('/api/health');
    expect(res.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Strict-Transport-Security')).toContain('max-age=');
    expect(res.headers.get('Referrer-Policy')).toBeTruthy();
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it('reprend cf-ray, mais jamais un X-Request-Id fourni par le client', async () => {
    const withRay = await call('/api/health', { headers: { 'cf-ray': '8a1b2c3d4e5f6a7b-CDG' } });
    expect(withRay.headers.get('X-Request-Id')).toBe('8a1b2c3d4e5f6a7b-CDG');

    const forged = await call('/api/health', {
      headers: { 'X-Request-Id': 'forge-par-le-client' },
    });
    expect(forged.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(forged.headers.get('X-Request-Id')).not.toContain('forge');
  });

  it('une route /api inconnue renvoie le format d’erreur unique (404)', async () => {
    const res = await call('/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({
      error: { code: 'not_found', message: 'Ressource introuvable.' },
    });
    expect(res.headers.get('X-Request-Id')).toBeTruthy();
    expect(res.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('contrôle d’origine (anti-CSRF)', () => {
  it('refuse une mutation sans Origin', async () => {
    const res = await call('/api/nope', { method: 'POST' });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: 'origin_forbidden' } });
  });

  it('refuse une mutation d’une autre origine', async () => {
    const res = await call('/api/nope', {
      method: 'POST',
      headers: { Origin: 'https://evil.example' },
    });
    expect(res.status).toBe(403);
  });

  it('refuse une origine qui ne fait que COMMENCER par la bonne', async () => {
    const res = await call('/api/nope', {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173.evil.example' },
    });
    expect(res.status).toBe(403);
  });

  it('laisse passer l’origine du site (puis 404 : la route n’existe pas)', async () => {
    const res = await call('/api/nope', {
      method: 'POST',
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(res.status).toBe(404);
  });

  it('ne contrôle pas les lectures', async () => {
    const res = await call('/api/nope', { headers: { Origin: 'https://evil.example' } });
    expect(res.status).toBe(404);
  });
});

describe('routes /api/_dev/* (doc 14 § 9)', () => {
  it('répondent en APP_ENV=local', async () => {
    const res = await call('/api/_dev/ping', {}, { APP_ENV: 'local' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ pong: true, env: 'local' });
  });

  for (const appEnv of ['staging', 'production'] as const) {
    it(`répondent 404 en APP_ENV=${appEnv}`, async () => {
      for (const path of ['/api/_dev/ping', '/api/_dev/', '/api/_dev/last-otp', '/api/_dev']) {
        const res = await call(path, {}, { APP_ENV: appEnv });
        expect(res.status, path).toBe(404);
        expect(await res.json()).toMatchObject({ error: { code: 'not_found' } });
      }
    });
  }
});

describe('PWA : pages HTML et thème A/B (DF-34, consentement requis par défaut)', () => {
  const html = { Accept: 'text/html' };

  it('SANS consentement : thème encre, aucun cookie, pas d’attribut serveur', async () => {
    const res = await call('/', { headers: html });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain('data-theme="encre"');
    expect(body).not.toContain('data-theme-server');
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(res.headers.get('Vary')).toContain('Cookie');
    expect(res.headers.get('Cache-Control')).toBe('no-cache');
  });

  it('SANS consentement : un ancien cookie vb_theme est supprimé et ignoré', async () => {
    const res = await call('/', { headers: { ...html, Cookie: 'vb_theme=indigo' } });
    expect(await res.text()).toContain('data-theme="encre"');
    expect(res.headers.get('Set-Cookie')).toMatch(/^vb_theme=;.*Max-Age=0/);
  });

  it('AVEC consentement : attribue un thème côté serveur et pose vb_theme', async () => {
    const res = await call('/', { headers: { ...html, Cookie: 'vb_consent=granted' } });
    const body = await res.text();
    expect(body).toMatch(/<html[^>]*data-theme="(encre|indigo)"/);
    expect(body).toContain('data-theme-server');
    expect(res.headers.get('Set-Cookie')).toMatch(/^vb_theme=(encre|indigo);/);
  });

  it('AVEC consentement : respecte le cookie existant et ne le repose pas', async () => {
    const res = await call('/jeux/envol', {
      headers: { ...html, Cookie: 'vb_consent=granted; vb_theme=indigo' },
    });
    expect(await res.text()).toContain('data-theme="indigo"');
    expect(res.headers.get('Set-Cookie')).toBeNull();
  });

  it('interrupteur THEME_AB=off : thème encre, même avec consentement', async () => {
    const res = await call(
      '/',
      { headers: { Cookie: 'vb_consent=granted; vb_theme=indigo' } },
      { THEME_AB: 'off' },
    );
    expect(await res.text()).toContain('data-theme="encre"');
  });

  it('pose frame-ancestors none sur les pages HTML', async () => {
    const res = await call('/');
    expect(res.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('les fichiers non HTML passent sans réécriture', async () => {
    const res = await call('/service-worker.js');
    expect(res.headers.get('Content-Type')).toContain('javascript');
    expect(res.headers.get('Set-Cookie')).toBeNull();
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('refuse une mutation hors /api avec 405', async () => {
    const res = await call('/', { method: 'POST' });
    expect(res.status).toBe(405);
  });
});
