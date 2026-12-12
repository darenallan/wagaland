import type { LogLevel } from '../env.ts';
import { sanitizeForLog } from './mask.ts';

/**
 * Logger JSON : une ligne par événement (doc 02 § 6).
 * C'est le SEUL endroit autorisé à appeler `console` (règle ESLint `no-console`).
 */

const LEVELS: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(msg: string, fields?: LogFields): void;
  info(msg: string, fields?: LogFields): void;
  warn(msg: string, fields?: LogFields): void;
  error(msg: string, fields?: LogFields): void;
  /** Logger enfant : les champs de base sont ajoutés à chaque ligne. */
  child(base: LogFields): Logger;
}

export type LogSink = (line: string, level: LogLevel) => void;

const consoleSink: LogSink = (line, level) => {
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
};

export function createLogger(
  level: LogLevel = 'info',
  base: LogFields = {},
  sink: LogSink = consoleSink,
): Logger {
  const threshold = Object.hasOwn(LEVELS, level) ? LEVELS[level] : LEVELS.info;

  const emit = (lvl: LogLevel, msg: string, fields?: LogFields): void => {
    if (LEVELS[lvl] < threshold) return;
    const safe = sanitizeForLog({ ...base, ...fields }) as Record<string, unknown>;
    // `level`, `msg` et `ts` sont écrits en dernier : un champ homonyme ne peut pas les écraser.
    sink(JSON.stringify({ ...safe, level: lvl, msg, ts: new Date().toISOString() }), lvl);
  };

  return {
    debug: (m, f) => emit('debug', m, f),
    info: (m, f) => emit('info', m, f),
    warn: (m, f) => emit('warn', m, f),
    error: (m, f) => emit('error', m, f),
    child: (extra) => createLogger(level, { ...base, ...extra }, sink),
  };
}
