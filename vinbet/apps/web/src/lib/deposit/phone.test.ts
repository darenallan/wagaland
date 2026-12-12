import { describe, expect, it } from 'vitest';
import { nationalFromE164 } from './phone.ts';

describe('nationalFromE164', () => {
  it.each([
    ['+22670123456', 'BF', '70123456'],
    ['+2250707070707', 'CI', '0707070707'],
    ['+2290170123456', 'BJ', '0170123456'],
    ['+22793123456', 'NE', '93123456'],
  ] as const)('%s (%s) → %s', (e164, country, expected) => {
    expect(nationalFromE164(e164, country)).toBe(expected);
  });
  it('un numéro d’un autre indicatif est laissé tel quel', () => {
    expect(nationalFromE164('+22570123456', 'BF')).toBe('+22570123456');
  });
});
