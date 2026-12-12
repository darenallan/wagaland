import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/** Critère 6 du doc 11 : aucun nom de jeu dans le code du front (le catalogue vient de la base). */
const FORBIDDEN = ['Envol', 'Dés Duel', 'La Roue', 'Pile ou Face', 'Chasse au trésor'];
const SRC = join(import.meta.dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'assets' ? [] : files(path);
    return /\.(ts|svelte|html|css)$/.test(name) && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('noms de jeux', () => {
  it('ne figurent dans aucun fichier source du front', () => {
    const hits = files(SRC).flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      // Mot entier : « Envolé » (le verbe, texte d'interface) n'est pas le nom du jeu « Envol ».
      return FORBIDDEN.filter((name) =>
        new RegExp(`(?<![\\p{L}])${name}(?![\\p{L}])`, 'u').test(text),
      ).map((name) => `${file}: ${name}`);
    });
    expect(hits).toEqual([]);
  });
});
