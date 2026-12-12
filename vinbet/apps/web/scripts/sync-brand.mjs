// Copie les tokens de thème et les icônes depuis leurs sources uniques (`themes/`, `brand/logo/dist/`)
// vers `static/`. Les copies sont ignorées par Git : une seule source de vérité (doc 02 § 1).
import { cpSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const staticDir = resolve(here, '../static');

const copies = [
  ['themes/themes.css', 'themes/themes.css'],
  ['themes/surface-light.css', 'themes/surface-light.css'],
  ['themes/ab-theme.js', 'themes/ab-theme.js'],
  ['brand/logo/dist/favicon-encre.ico', 'favicon.ico'],
  ['brand/logo/dist/vinbet-avatar-encre-180.png', 'icons/apple-touch-icon.png'],
  ['brand/logo/dist/vinbet-avatar-encre-32.png', 'icons/favicon-32.png'],
  ['brand/logo/dist/vinbet-avatar-encre-512.png', 'icons/icon-512.png'],
];

// Logo « themable » (fill = variables --vb-*) importé en ?raw par la page d'accueil.
const srcCopies = [['brand/logo/dist/vinbet-wordmark-themable.svg', 'src/lib/assets/wordmark.svg']];

for (const [from, to] of copies) {
  const target = resolve(staticDir, to);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(resolve(root, from), target);
}
for (const [from, to] of srcCopies) {
  const target = resolve(here, '..', to);
  mkdirSync(dirname(target), { recursive: true });
  cpSync(resolve(root, from), target);
}
console.log(`sync-brand : ${copies.length + srcCopies.length} fichiers copiés`);
