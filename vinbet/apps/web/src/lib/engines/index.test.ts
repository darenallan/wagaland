import { describe, expect, it } from 'vitest';
import { resolveEngine, type EngineLoader } from './index.ts';

describe('resolveEngine', () => {
  it('L6 et L7 : un moteur par engine_type connu ; tout autre reste sans moteur (« Bientôt disponible »)', () => {
    for (const type of ['crash', 'dice', 'wheel', 'coinflip', 'mines']) {
      expect(typeof resolveEngine(type), type).toBe('function');
    }
    for (const type of ['bingo', 'roulette', 'Crash', 'MINES']) {
      expect(resolveEngine(type), type).toBeNull();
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
