import { env } from 'cloudflare:workers';
import { createApp } from '../src/app.ts';
import type { Env } from '../src/env.ts';

/** Faux binding ASSETS : le build du front n'est pas requis pour tester l'API. */
export function fakeAssets(
  html = '<!doctype html><html lang="fr"><head></head><body>x</body></html>',
) {
  return {
    fetch(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (path === '/service-worker.js') {
        return Promise.resolve(
          new Response('self.addEventListener("fetch",()=>{})', {
            headers: { 'content-type': 'text/javascript' },
          }),
        );
      }
      return Promise.resolve(
        new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
      );
    },
  };
}

export function testEnv(overrides: Partial<Env> = {}): Env {
  return {
    ...(env as unknown as Env),
    ASSETS: fakeAssets(),
    APP_ENV: 'local',
    APP_ORIGIN: 'http://localhost:5173',
    ...overrides,
  };
}

const app = createApp();

export function call(path: string, init: RequestInit = {}, overrides: Partial<Env> = {}) {
  const ctx = {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
  } as unknown as ExecutionContext;
  return app.request(path, init, testEnv(overrides), ctx);
}
