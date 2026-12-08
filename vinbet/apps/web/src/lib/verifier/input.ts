import { SERVER_SEED_PATTERN } from '@vinbet/shared/games/crash';
import { parseMultiplierInput } from '#lib/format/multiplier.ts';

/** Saisie manuelle de la page « Vérifier une partie » (doc 11 § 2 sexies) : validation locale, sans réseau. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

export function isRoundId(text: string): boolean {
  return UUID.test(text.trim());
}

export interface ManualFields {
  readonly nonce: string;
  readonly commitment: string;
  readonly serverSeed: string;
  readonly result: string;
  readonly rtp: string;
  readonly cap: string;
}

export interface ManualInput {
  readonly nonce: number;
  readonly commitment: string;
  readonly serverSeed: string;
  readonly resultM100: number;
  readonly rtpBp: number;
  readonly capM100: number;
}

/** `null` si un champ est invalide. Le retour au joueur se saisit en pourcentage (« 97 » ou « 97,5 »). */
export function parseManual(fields: ManualFields): ManualInput | null {
  const nonce = /^\d{1,12}$/.test(fields.nonce.trim()) ? Number(fields.nonce.trim()) : 0;
  const commitment = fields.commitment.trim().toLowerCase();
  const serverSeed = fields.serverSeed.trim().toLowerCase();
  const resultM100 = parseMultiplierInput(fields.result);
  // « 97 » → 9700 et « 97,5 » → 9750 : la saisie en pourcentage vaut directement des points de base.
  const rtpBp = parseMultiplierInput(fields.rtp);
  const capM100 = parseMultiplierInput(fields.cap);
  if (nonce < 1 || !HASH.test(commitment) || !SERVER_SEED_PATTERN.test(serverSeed)) return null;
  if (resultM100 === null || resultM100 < 100 || rtpBp === null || capM100 === null) {
    return null;
  }
  return { nonce, commitment, serverSeed, resultM100, rtpBp, capM100 };
}
