import { ERROR_DEFINITIONS, type ApiErrorBody, type ErrorCode } from '@vinbet/shared/errors';

/**
 * Erreur métier ou HTTP prévue : porte un code du catalogue (`packages/shared/src/errors.ts`).
 * Le statut et le message par défaut viennent du catalogue ; le message peut être précisé
 * (en français, sans détail technique).
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Readonly<Record<string, unknown>> | undefined;

  constructor(
    code: ErrorCode,
    options: { message?: string; details?: Record<string, unknown>; cause?: unknown } = {},
  ) {
    const def = ERROR_DEFINITIONS[code];
    super(
      options.message ?? def.message,
      options.cause === undefined ? {} : { cause: options.cause },
    );
    this.name = 'AppError';
    this.code = code;
    this.status = def.status;
    this.details = options.details;
  }

  toBody(): ApiErrorBody {
    return {
      error: {
        code: this.code,
        message: this.message,
        ...(this.details ? { details: this.details } : {}),
      },
    };
  }
}

/** Corps d'erreur générique (500) : jamais de détail interne. */
export function internalErrorBody(): ApiErrorBody {
  return { error: { code: 'internal_error', message: ERROR_DEFINITIONS.internal_error.message } };
}
