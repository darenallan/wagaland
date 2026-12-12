import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // `PUBLIC_*` (clé de site Turnstile, doc 14 § 3) en plus du préfixe Vite par défaut.
  envPrefix: ['VITE_', 'PUBLIC_'],
  plugins: [
    // SvelteKit 3 : la configuration passe par le plugin Vite (plus de svelte.config.js).
    // SPA statique (DF-12) : aucune page prérendue, `index.html` sert de repli pour toutes les routes.
    sveltekit({
      adapter: adapter({ pages: 'build', assets: 'build', fallback: 'index.html', strict: true }),
      // CSP : SvelteKit calcule le hash de son script d'amorçage et l'écrit dans une balise <meta>.
      // L'en-tête serveur (frame-ancestors…) est posé par le Worker (apps/api/src/lib/security-headers.ts).
      csp: {
        mode: 'hash',
        directives: {
          'default-src': ['none'],
          // Turnstile (L1) : seul domaine ajouté, globalement (une CSP par page est impossible en SPA statique).
          'script-src': ['self', 'https://challenges.cloudflare.com'],
          'frame-src': ['https://challenges.cloudflare.com'],
          'style-src': ['self'],
          // L'annonceur de routes de SvelteKit (accessibilité) pose un attribut `style` : dérogation limitée
          // aux ATTRIBUTS (les balises <style> restent restreintes à 'self').
          'style-src-attr': ['unsafe-inline'],
          'img-src': ['self', 'data:'],
          'font-src': ['self'],
          'connect-src': ['self', 'https://challenges.cloudflare.com'],
          'manifest-src': ['self'],
          'worker-src': ['self'],
          'base-uri': ['self'],
          'form-action': ['self'],
        },
      },
    }),
  ],
  server: {
    port: 5173,
    strictPort: true,
    // Le Worker (wrangler dev) écoute sur 8787 ; l'origine du navigateur reste localhost:5173.
    // `ws` : la WebSocket des jeux (L6) passe aussi par le proxy.
    proxy: { '/api': { target: 'http://localhost:8787', changeOrigin: false, ws: true } },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
