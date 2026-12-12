import { describe, expect, it } from 'vitest';
import { createLogger, type LogSink } from './logger.ts';

function capture(): { lines: Record<string, unknown>[]; sink: LogSink } {
  const lines: Record<string, unknown>[] = [];
  return { lines, sink: (line) => lines.push(JSON.parse(line) as Record<string, unknown>) };
}

describe('logger JSON', () => {
  it('émet une ligne JSON avec level, msg, ts et les champs de base', () => {
    const { lines, sink } = capture();
    const log = createLogger('debug', { requestId: 'r1' }, sink);
    log.info('request', { status: 200 });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ level: 'info', msg: 'request', requestId: 'r1', status: 200 });
    expect(typeof lines[0]?.ts).toBe('string');
  });

  it('respecte le niveau minimal', () => {
    const { lines, sink } = capture();
    const log = createLogger('warn', {}, sink);
    log.debug('a');
    log.info('b');
    log.warn('c');
    log.error('d');
    expect(lines.map((l) => l.msg)).toEqual(['c', 'd']);
  });

  it('masque les secrets et numéros', () => {
    const { lines, sink } = capture();
    createLogger('debug', {}, sink).info('x', { otp: '123456', phone: '+22670123456' });
    expect(lines[0]).toMatchObject({ otp: '[redacted]', phone: '+226•••••456' });
  });

  it('un champ homonyme ne peut pas écraser level ni msg', () => {
    const { lines, sink } = capture();
    createLogger('debug', {}, sink).error('vrai', { level: 'debug', msg: 'faux' });
    expect(lines[0]).toMatchObject({ level: 'error', msg: 'vrai' });
  });

  it('child ajoute des champs de base', () => {
    const { lines, sink } = capture();
    createLogger('debug', { a: 1 }, sink).child({ b: 2 }).info('x');
    expect(lines[0]).toMatchObject({ a: 1, b: 2 });
  });
});
