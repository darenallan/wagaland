import type { Context } from 'hono';
import * as v from 'valibot';
import type { HonoEnv } from '../env.ts';
import { AppError } from './errors.ts';

export const AUTH_BODY_MAX_BYTES = 4096;

function fieldsOf(issues: readonly v.BaseIssue<unknown>[]): string[] {
  const fields = new Set<string>();
  for (const issue of issues) {
    const path = (issue.path ?? []).map((p) => String(p.key)).join('.');
    fields.add(path === '' ? '_body' : path);
  }
  return [...fields];
}

/**
 * Ordre invariant (doc 13 § 4) : taille → JSON → schéma strict. Toute erreur renvoie
 * `validation_failed` avec la LISTE des champs, jamais la valeur reçue.
 */
export async function parseBody<S extends v.GenericSchema>(
  c: Context<HonoEnv>,
  schema: S,
  maxBytes = AUTH_BODY_MAX_BYTES,
): Promise<v.InferOutput<S>> {
  const declared = Number.parseInt(c.req.header('content-length') ?? '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new AppError('validation_failed', { details: { fields: ['_body'] } });
  }
  const type = (c.req.header('content-type') ?? '').toLowerCase();
  if (!type.startsWith('application/json')) {
    throw new AppError('validation_failed', { details: { fields: ['_body'] } });
  }
  const buffer = await c.req.arrayBuffer();
  if (buffer.byteLength > maxBytes) {
    throw new AppError('validation_failed', { details: { fields: ['_body'] } });
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(buffer));
  } catch {
    throw new AppError('validation_failed', { details: { fields: ['_body'] } });
  }
  const result = v.safeParse(schema, json);
  if (!result.success) {
    throw new AppError('validation_failed', { details: { fields: fieldsOf(result.issues) } });
  }
  return result.output;
}

/** Valide la query string (premières valeurs). Paramètres inconnus ignorés ; l'erreur ne cite jamais la valeur reçue. */
export function parseQuery<S extends v.GenericSchema>(
  c: Context<HonoEnv>,
  schema: S,
): v.InferOutput<S> {
  const result = v.safeParse(schema, c.req.query());
  if (!result.success) {
    throw new AppError('validation_failed', { details: { fields: fieldsOf(result.issues) } });
  }
  return result.output;
}
