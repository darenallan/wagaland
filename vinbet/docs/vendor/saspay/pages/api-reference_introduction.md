> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Référence API

> Documentation complète de l'API SasPay — encaissement, retraits, wallet, webhooks et KYC.

## Base URL

Deux environnements, deux URLs de base distinctes — jamais la même base de données, jamais la même clé :

| Environnement | URL de base | Clé |
| - | - | - |
| Live (production réelle) | `https://api.saspay.me/api/v1` | `sk_live_...` |
| Sandbox (tests, aucune transaction réelle) | `https://sandbox-api.saspay.me/api/v1` | `sk_test_...` |

Chaque bloc de requête ci-dessous propose un sélecteur pour basculer entre les deux. Voir [Sandbox](https://docs.saspay.me/sandbox.md) pour le détail complet (numéros de test, simulation de résultats).

## Authentification

Toutes les routes marchand nécessitent votre clé API secrète, transmise dans le header `Authorization` au format Bearer :

```bash theme={null}
Authorization: Bearer sk_live_xxxxxxxxxxxxxxxxxxxx
```

Utilisez une clé `sk_test_...` en environnement de test, `sk_live_...` en production. Retrouvez vos clés API dans votre [tableau de bord](https://app.saspay.me), section Développeur.

> [!WARNING]
>
> Votre clé secrète donne accès complet à votre compte marchand (encaissement, retraits, solde). Ne l'exposez jamais côté client (navigateur, application mobile) — utilisez-la uniquement depuis votre backend.

## Format des réponses

Toutes les réponses de l'API partagent la même enveloppe, qu'il s'agisse d'un succès ou d'une erreur.

```json Succès theme={null}
{
  "success": true,
  "data": { },
  "code": 200
}
```

```json Erreur theme={null}
{
  "success": false,
  "error": {
    "message": "Solde disponible insuffisant.",
    "code": "insufficient_balance"
  },
  "code": 422
}
```

Le champ `error` prend deux formes selon le type d'erreur :

* **Erreur métier** (`{"message": "...", "code": "..."}`) — un code d'erreur stable que vous pouvez tester dans votre code, ex. `insufficient_balance`, `merchant_suspended`.
* **Erreur de validation** (`{"champ": ["message"], "autre_champ": ["message"]}`) — une entrée par champ invalide du corps de la requête.

## Codes d'erreur HTTP

| Code | Signification |
| - | - |
| `400` | Corps de requête invalide (champ manquant, format incorrect) |
| `401` | Clé API manquante, invalide ou expirée |
| `403` | Ressource n'appartenant pas à votre compte, ou compte suspendu |
| `404` | Ressource introuvable |
| `409` | Conflit d'état (ex. `Idempotency-Key` déjà utilisée avec un autre payload, transaction déjà dans un état terminal) |
| `410` | Ressource expirée (ex. lien de paiement ou session de checkout arrivé à expiration) |
| `422` | Requête valide mais impossible à exécuter en l'état (ex. solde insuffisant) |
| `429` | Trop de requêtes — respectez la limite de débit |

## Idempotence

Le header `Idempotency-Key` est **optionnel** : c'est vous qui décidez, requête par requête, si SasPay doit dédupliquer.

```bash theme={null}
Idempotency-Key: 3fa85f64-5717-4562-b3fc-2c963f66afa6
```

**Sans le header** — chaque appel est traité comme une intention nouvelle. Deux requêtes identiques créent deux opérations distinctes.

**Avec le header** — une valeur unique que vous générez par intention logique d'opération (un UUID, par exemple) :

| Rejeu | Résultat |
| - | - |
| Même clé, **même** corps | La réponse exacte du 1<sup>er</sup> appel est renvoyée (même code HTTP, même contenu). Rien n'est recréé. |
| Même clé, corps **différent** | `409 Conflict` — la clé est déjà associée à une autre requête. |
| Même clé, 1<sup>er</sup> appel encore en cours | `409 Conflict` — évite deux exécutions concurrentes. |

> [!WARNING]
>
> Optionnel ne veut pas dire facultatif en pratique. Sur les endpoints qui **déplacent de l'argent** — `POST /payments/softpay/initialize/`, `POST /payouts/initialize/`, `POST /settlements/`, `POST /wallet-transfers/`, `POST /payments/{id}/retry/` — un retry réseau sans clé crée un **second débit réel**. Envoyez-la systématiquement sur ces routes.

> [!TIP]
>
> Générez une nouvelle `Idempotency-Key` à chaque nouvelle intention de paiement, mais réutilisez la même clé pour chaque *retry réseau* de cette même tentative. Un timeout ou une coupure réseau n'est jamais la preuve que la requête a échoué : elle a pu aboutir côté serveur.

## Limite de débit

Les appels authentifiés (clé API ou dashboard) sont limités à **300 requêtes par minute** par compte par défaut. Un dépassement renvoie `429 Too Many Requests`. Espacez vos appels ou mettez en cache les réponses peu volatiles (ex. liste des pays/réseaux supportés).

## Ressources

> [card] [Paiements](https://docs.saspay.me/api-reference/payments.md)
>
> Encaissez via checkout hébergé ou softpay

> [card] [Liens de paiement](https://docs.saspay.me/api-reference/payment-links.md)
>
> Créez des liens de paiement réutilisables

> [card] [Retraits](https://docs.saspay.me/api-reference/payouts.md)
>
> Payez un bénéficiaire en mobile money

> [card] [Wallet](https://docs.saspay.me/api-reference/wallet.md)
>
> Consultez vos soldes et les taux de change

> [card] [Webhooks](https://docs.saspay.me/api-reference/webhooks.md)
>
> Recevez vos événements en temps réel

> [card] [Créer un compte](https://docs.saspay.me/account-setup.md)
>
> Inscription, KYC, première clé API


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.