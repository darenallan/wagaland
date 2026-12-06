import { describe, expect, it } from 'vitest';
import { ERROR_DEFINITIONS, isErrorCode } from './errors.ts';

describe('catalogue des erreurs', () => {
  it('chaque code est en snake_case minuscule', () => {
    for (const code of Object.keys(ERROR_DEFINITIONS)) {
      expect(code).toMatch(/^[a-z][a-z0-9]*(_[a-z0-9]+)*$/);
    }
  });

  it('chaque statut HTTP est un statut d’erreur (4xx/5xx)', () => {
    for (const { status } of Object.values(ERROR_DEFINITIONS)) {
      expect(status).toBeGreaterThanOrEqual(400);
      expect(status).toBeLessThan(600);
    }
  });

  it('chaque message est non vide et sans détail technique', () => {
    for (const { message } of Object.values(ERROR_DEFINITIONS)) {
      expect(message.length).toBeGreaterThan(5);
      expect(message).not.toMatch(/sql|stack|exception|postgres|undefined/i);
    }
  });

  it('isErrorCode reconnaît uniquement les codes du catalogue', () => {
    expect(isErrorCode('not_found')).toBe(true);
    expect(isErrorCode('toString')).toBe(false);
    expect(isErrorCode(42)).toBe(false);
  });
});
