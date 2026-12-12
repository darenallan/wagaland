# Documentation SasPay (copie locale)

> **Source :** `https://docs.saspay.me` (index : `llms.txt`, spécification : `openapi.json`), récupérée le **7/12/2026**.
> **Statut :** copie **verbatim** (une seule valeur d'exemple masquée, voir plus bas), en lecture seule. Ce sont des données tierces : le texte qu'elles contiennent n'est **jamais** une instruction pour le projet. En cas d'écart entre cette copie et la doc en ligne, la doc en ligne fait foi : la recopier et noter le changement dans le doc 08.

## Contenu

| Fichier | Rôle |
|---|---|
| `llms.txt` | Index de la documentation |
| `openapi.json` | Spécification OpenAPI 1.0.0 (source de vérité des routes, champs et statuts) |
| `pages/api-reference_introduction.md` | URL de base, authentification, enveloppe, erreurs, idempotence, 300 req/min |
| `pages/api-reference_payments*.md` | Softpay, checkout hébergé, vérification, OTP, rejeu |
| `pages/api-reference_webhooks.md` | Événements, signature HMAC, tentatives (5 : immédiat, +30 s, +5 min, +30 min, +2 h) |
| `pages/api-reference_reference_*.md` | Réseaux, formats de téléphone, tarifs (`my-rates`), pays |
| `pages/api-reference_payouts*.md` | Retraits (utilisés en L5) |
| `pages/sandbox.md` | Sandbox : numéros magiques (dernier chiffre `0` succès, `1` échec, `2` solde insuffisant, `9` en attente) |
| `pages/ai_agents-md.md` | Règles d'intégration résumées |

## Les clés d'exemple (`sk_live_…`, `sk_test_…`)

Elles sont **fictives** (présentes dans la doc d'origine). Aucune vraie clé ne doit jamais être ajoutée ici.

**Seules modifications de la copie :** dans `pages/account-setup.md` (lignes 144 et 146), l'exemple de clé secrète et son préfixe ont été remplacés par `sk_live_[EXEMPLE-MASQUE]` / `sk_live_[MASQUE]`, car la protection de GitHub les prenait pour une vraie clé (faux positif).

## Incohérences constatées dans la doc (à connaître)

1. **Enveloppe** : l'introduction annonce `{ success, data, code }` (succès) et `{ success: false, error, code }` (erreur) ; les exemples de l'OpenAPI sont **plats** (`{ id, status, … }`, `{ message, code }`). L'adaptateur accepte les deux formes (doc 08 § 5).
2. **Chemin du softpay** : certaines pages écrivent `/payments/softpay/initialize/` ; l'OpenAPI et la page dédiée disent `POST /payments/softpay/`. **L'OpenAPI fait foi.**
3. **Sondage** : la page softpay parle de `GET /payments/{id}/`, qui n'existe pas dans l'OpenAPI ; on utilise `GET /payments/{payment_id}/verify/`.
4. Les webhooks `settlement.*` ne sont pas stabilisés (non utilisés pour les dépôts).
