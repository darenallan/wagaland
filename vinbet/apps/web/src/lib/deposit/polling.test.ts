import { describe, expect, it } from 'vitest';
import { isLongWait, pollDelay, refreshDue } from './polling.ts';

describe('cadence du suivi (doc 11 § 2 quater)', () => {
  it('3 s pendant les 2 premières minutes, puis 10 s, puis 30 s après 10 minutes', () => {
    expect(pollDelay(0)).toBe(3_000);
    expect(pollDelay(119_999)).toBe(3_000);
    expect(pollDelay(120_000)).toBe(10_000);
    expect(pollDelay(599_999)).toBe(10_000);
    expect(pollDelay(600_000)).toBe(30_000);
  });
  it('message « toujours en attente » à partir de 10 minutes', () => {
    expect(isLongWait(599_999)).toBe(false);
    expect(isLongWait(600_000)).toBe(true);
  });
  it('refresh toutes les 15 s, la première fois après 15 s', () => {
    expect(refreshDue(14_999, 0)).toBe(false);
    expect(refreshDue(15_000, 0)).toBe(true);
    expect(refreshDue(20_000, 10_000)).toBe(false);
  });
});
