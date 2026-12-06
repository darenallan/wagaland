import { describe, expect, it } from 'vitest';
import { resolveEngine, type EngineLoader } from './index.ts';

describe('resolveEngine', () => {
  it('renvoie null pour tout engine_type en L2 (aucun moteur n’existe)', () => {
    for (const type of ['crash', 'dice', 'wheel', 'coinflip', 'mines', 'bingo']) {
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
