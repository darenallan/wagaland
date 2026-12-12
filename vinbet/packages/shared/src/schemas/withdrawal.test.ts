import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import {
  CreateWithdrawalBody,
  StartWithdrawalOtpBody,
  WITHDRAWAL_STATUSES,
  withdrawalPhase,
} from './withdrawal.ts';

const ID = '6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f';

describe('schémas de retrait', () => {
  it('accepte un corps de création valide', () => {
    const body = { amount: 5000, network: 'orange_bf', challengeId: ID, code: '123456' };
    expect(v.safeParse(CreateWithdrawalBody, body).success).toBe(true);
  });

  it.each(['phone', 'msisdn', 'beneficiary', 'recipient'])(
    'refuse un champ « %s » : le bénéficiaire n’est jamais saisissable (DF-23)',
    (field) => {
      const body = { amount: 5000, network: 'orange_bf', [field]: '+22670123456' };
      expect(v.safeParse(StartWithdrawalOtpBody, body).success).toBe(false);
      expect(
        v.safeParse(CreateWithdrawalBody, { ...body, challengeId: ID, code: '123456' }).success,
      ).toBe(false);
    },
  );

  it.each(['12345', '1234567', 'abcdef', '12 345'])('refuse le code « %s »', (code) => {
    const body = { amount: 5000, network: 'orange_bf', challengeId: ID, code };
    expect(v.safeParse(CreateWithdrawalBody, body).success).toBe(false);
  });

  it('refuse un montant décimal ou non numérique', () => {
    expect(
      v.safeParse(StartWithdrawalOtpBody, { amount: 5000.5, network: 'moov_bf' }).success,
    ).toBe(false);
    expect(
      v.safeParse(StartWithdrawalOtpBody, { amount: '5000', network: 'moov_bf' }).success,
    ).toBe(false);
  });

  it('chaque état a une phase, et les états finaux de remboursement sont « returned »', () => {
    for (const s of WITHDRAWAL_STATUSES) expect(withdrawalPhase(s)).toBeTruthy();
    expect(['FAILED', 'REJECTED', 'CANCELLED'].map((s) => withdrawalPhase(s as never))).toEqual([
      'returned',
      'returned',
      'returned',
    ]);
    expect(withdrawalPhase('HELD')).toBe('awaiting_approval');
    expect(withdrawalPhase('UNKNOWN')).toBe('sending');
    expect(withdrawalPhase('PAID')).toBe('paid');
  });
});
