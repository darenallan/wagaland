import { describe, expect, it } from 'vitest';
import { resolveEngine, type EngineLoader } from './index.ts';

describe('resolveEngine', () => {
  it('L6 : seul `crash` a un moteur ; tout autre engine_type reste sans moteur (« Bientôt disponible »)', () => {
    expect(typeof resolveEngine('crash')).toBe('function');
    for (const type of ['dice', 'wheel', 'coinflip', 'mines', 'bingo']) {
      expect(resolveEngine(type)).toBeNull();
    }
  });

  it('ignore les clés héritées de l’objet (constructor, __proto__, toString)', () => {
    for (const type of ['constructor', '__proto__', 'toString', 'hasOwnProperty', '']) {
      expect(resolveEngine(type)).toBeNull();
    }
    const table: Record<string, EngineLoader> = {};
    expect(resolveEngine('constructor', table)).toBeNull();
  });

  it('renvoie le chargeur paresseux d’un moteur déclaré, sans l’exécuter', () => {
    let loaded = false;
    const table: Record<string, EngineLoader> = {
      crash: () => {
        loaded = true;
        return Promise.reject(new Error('non exécuté'));
      },
    };
    const loader = resolveEngine('crash', table);
    expect(typeof loader).toBe('function');
    expect(loaded).toBe(false);
  });
});
