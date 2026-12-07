import { AppError } from '../../lib/errors.ts';

export type LedgerErrorCode = 'insufficient_funds' | 'idempotency_conflict' | 'invalid_entry';

/**
 * Erreur du grand livre (doc 07 § 4). `invalid_entry` = erreur de programmation (500) ;
 * `detail` sert aux journaux et ne contient JAMAIS de montant, de numéro ni de donnée personnelle.
 */
export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  readonly detail: string;

  constructor(code: LedgerErrorCode, detail: string = code) {
    super(`ledger: ${code} (${detail})`);
    this.name = 'LedgerError';
    this.code = code;
    this.detail = detail;
  }
}

/** Traduit une erreur du grand livre en erreur d'API (doc 05 § 5, critère 23). `invalid_entry` reste une 500. */
export function toAppError(err: LedgerError): AppError | null {
  if (err.code === 'insufficient_funds') return new AppError('insufficient_funds', { cause: err });
  if (err.code === 'idempotency_conflict') {
    return new AppError('idempotency_conflict', { cause: err });
  }
  return null;
}
