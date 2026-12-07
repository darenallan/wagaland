import { describe, expect, it } from 'vitest';
import { isActivePhase, pollDelay } from './polling.ts';

describe('cadence du suivi de retrait (doc 11 § 2 quinquies)', () => {
  it('5 s pendant 2 minutes, puis 30 s', () => {
    expect(pollDelay(0)).toBe(5_000);
    expect(pollDelay(119_999)).toBe(5_000);
    expect(pollDelay(120_000)).toBe(30_000);
  });
  it("n'interroge que les phases qui évoluent", () => {
    expect(isActivePhase('awaiting_approval')).toBe(true);
    expect(isActivePhase('sending')).toBe(true);
    for (const p of ['paid', 'returned', 'review']) expect(isActivePhase(p)).toBe(false);
  });
});
