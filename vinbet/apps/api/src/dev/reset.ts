import type { Queryable } from '../lib/db.ts';

/**
 * Remise à zéro des données d'authentification pour les tests et l'E2E (local seulement).
 *
 * Les utilisateurs ne se SUPPRIMENT pas : leurs comptes du grand livre sont en ajout seul (DF-30,
 * doc 07) et on ne contourne jamais ce garde-fou, même en test. On « retire » donc les anciens
 * utilisateurs en libérant leur numéro (préfixe réservé `+999`, jamais attribué à un vrai pays) :
 * leurs sessions sont supprimées, ils ne gênent plus une nouvelle inscription et ne peuvent pas se reconnecter.
 */
export const RETIRED_PHONE_PREFIX = '+999';

export async function resetAuthData(sql: Queryable): Promise<void> {
  await sql`TRUNCATE auth_identities, sessions`;
  // Un défi qui a servi à un retrait est une preuve (clé étrangère, ajout seul) : il reste.
  await sql`
    DELETE FROM otp_challenges o
     WHERE NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.otp_challenge_id = o.id)`;
  await sql`
    UPDATE users
       SET phone_e164 = ${RETIRED_PHONE_PREFIX} || lpad((floor(random() * 1e12))::bigint::text, 12, '0')
     WHERE phone_e164 NOT LIKE ${RETIRED_PHONE_PREFIX + '%'}`;
}
