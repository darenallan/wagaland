import type { Queryable } from '../../lib/db.ts';

export interface AuditEntry {
  readonly actorType: 'user' | 'system' | 'admin';
  readonly actorId?: string | null;
  /** `domaine.action`, ex. `auth.login`. */
  readonly action: string;
  readonly subjectType?: string;
  readonly subjectId?: string;
  readonly requestId?: string;
  /** JAMAIS de secret, d'OTP ni de numéro en clair. */
  readonly metadata?: Record<string, string | number | boolean | null>;
}

/** Écrit une ligne du journal d'audit (ajout seul, garanti par trigger — doc 04). */
export async function writeAudit(sql: Queryable, entry: AuditEntry): Promise<void> {
  await sql`
    INSERT INTO audit_log (actor_type, actor_id, action, subject_type, subject_id, request_id, metadata)
    VALUES (${entry.actorType}, ${entry.actorId ?? null}, ${entry.action},
            ${entry.subjectType ?? null}, ${entry.subjectId ?? null}, ${entry.requestId ?? null},
            ${sql.json(entry.metadata ?? {})})`;
}
