import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { ClientKey, ConfirmDepositOtpBody, CreateDepositBody, DepositId } from './deposit.ts';

const SAMPLE_UUID = '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e';
const ok = { amount: 5000, network: 'moov_bf', phone: '70123456' };

describe('CreateDepositBody', () => {
  it('accepte un corps valide, avec ou sans OTP de pré-paiement', () => {
    expect(v.safeParse(CreateDepositBody, ok).success).toBe(true);
    expect(
      v.safeParse(CreateDepositBody, { ...ok, network: 'orange_bf', otp: '482913' }).success,
    ).toBe(true);
  });

  it.each([
    ['montant décimal', { ...ok, amount: 5000.5 }],
    ['montant texte', { ...ok, amount: '5000' }],
    ['montant absent', { network: 'moov_bf', phone: '7' }],
    ['numéro vide', { ...ok, phone: '' }],
    ['numéro trop long', { ...ok, phone: '7'.repeat(26) }],
    ['réseau injectant du SQL', { ...ok, network: "moov'; DROP TABLE deposits;--" }],
    ['réseau en majuscules', { ...ok, network: 'MOOV_BF' }],
    ['OTP trop court', { ...ok, otp: '123' }],
    ['OTP non numérique', { ...ok, otp: 'abcdef' }],
    ['champ inconnu (user_id)', { ...ok, user_id: SAMPLE_UUID }],
    ['champ inconnu (status)', { ...ok, status: 'CREDITED' }],
  ])('refuse : %s', (_label, body) => {
    expect(v.safeParse(CreateDepositBody, body).success).toBe(false);
  });

  it('le montant n’est pas borné ici : la plage dépend du réseau (422 amount_out_of_range côté API)', () => {
    expect(v.safeParse(CreateDepositBody, { ...ok, amount: 1 }).success).toBe(true);
    expect(v.safeParse(CreateDepositBody, { ...ok, amount: -5000 }).success).toBe(true);
  });
});

describe('autres schémas', () => {
  it('ConfirmDepositOtpBody : code de 4 à 8 chiffres, rien d’autre', () => {
    expect(v.safeParse(ConfirmDepositOtpBody, { otp: '123456' }).success).toBe(true);
    expect(v.safeParse(ConfirmDepositOtpBody, { otp: '12' }).success).toBe(false);
    expect(v.safeParse(ConfirmDepositOtpBody, { otp: '123456', extra: 1 }).success).toBe(false);
  });

  it('DepositId et ClientKey sont des UUID', () => {
    const id = SAMPLE_UUID;
    expect(v.safeParse(DepositId, id).success).toBe(true);
    expect(v.safeParse(ClientKey, id).success).toBe(true);
    for (const bad of ['', 'abc', `${id}x`, "1' OR '1'='1", undefined]) {
      expect(v.safeParse(DepositId, bad).success).toBe(false);
      expect(v.safeParse(ClientKey, bad).success).toBe(false);
    }
  });
});
