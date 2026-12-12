import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import { createFakeSms } from './fake.ts';
import type { SmsProvider } from './types.ts';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Sélection du fournisseur. `fake` est REFUSÉ hors `APP_ENV=local` (doc 06 § 6). Le fournisseur
 * réel sera ajouté quand il sera choisi (doc 14 § 10, I-08) : d'ici là, toute autre valeur échoue.
 */
export function getSmsProvider(
  env: Pick<Env, 'APP_ENV' | 'SMS_PROVIDER'>,
  log: Logger,
): SmsProvider {
  if (env.SMS_PROVIDER === 'fake') {
    if (env.APP_ENV !== 'local')
      throw new ConfigError('SMS_PROVIDER=fake est interdit hors APP_ENV=local');
    return createFakeSms(log);
  }
  throw new ConfigError('Aucun fournisseur SMS réel configuré (I-08)');
}

export type { SmsProvider } from './types.ts';
