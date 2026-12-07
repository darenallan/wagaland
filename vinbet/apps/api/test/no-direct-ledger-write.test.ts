/// <reference types="vite/client" />
import { describe, expect, it } from 'vitest';

/**
 * Garde du doc 07 § 4 (règle 7) : seul le module `wallet` écrit dans `ledger_*`.
 * Les sources sont lues en texte brut par Vite (pas de système de fichiers dans workerd).
 */
const sources = import.meta.glob<string>('../src/**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

const WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+ledger_/i;

describe('grand livre — aucune écriture hors du module wallet', () => {
  it('le glob voit bien les sources', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(20);
    expect(Object.keys(sources).some((p) => p.endsWith('modules/wallet/post-entry.ts'))).toBe(true);
  });

  it('INSERT/UPDATE/DELETE/TRUNCATE ledger_* n’apparaissent que dans modules/wallet/post-entry.ts', () => {
    const offenders = Object.entries(sources)
      .filter(([path, text]) => WRITE.test(text) && !path.endsWith('modules/wallet/post-entry.ts'))
      .map(([path]) => path);
    expect(offenders).toEqual([]);
  });

  it('le détecteur détecte (contrôle négatif)', () => {
    expect(WRITE.test('await sql`INSERT INTO ledger_postings (a) VALUES (1)`')).toBe(true);
    expect(WRITE.test('await sql`update ledger_accounts set balance = 1`')).toBe(true);
    expect(WRITE.test('SELECT * FROM ledger_accounts')).toBe(false);
  });
});
