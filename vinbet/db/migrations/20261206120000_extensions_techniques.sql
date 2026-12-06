-- migrate:up
-- Migration TECHNIQUE (L0) : aucune table métier, elles arrivent avec leur lot (doc 17).
-- pgcrypto : fonctions de hachage/HMAC côté base (gen_random_uuid() est natif depuis PostgreSQL 13).
-- Les rôles `vinbet_app` (applicatif) et `vinbet_migrator` (migrations) sont des objets de CLUSTER :
-- ils sont créés avec l'infrastructure (doc 14 § 5, I-06), jamais dans une migration (pas de mot de passe dans Git).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- migrate:down
DROP EXTENSION IF EXISTS pgcrypto;
