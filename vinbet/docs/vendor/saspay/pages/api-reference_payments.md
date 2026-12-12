> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Paiements

> Encaissez un client en mobile money ou carte, via softpay (push direct) ou checkout hébergé (page à rediriger).

Toutes les routes de ce groupe nécessitent le header `Authorization: Bearer sk_...` et un scope de clé API `PAYIN` ou `BOTH` (voir [Format des réponses](https://docs.saspay.me/api-reference/introduction.md#format-des-r%C3%A9ponses) pour l'enveloppe de réponse et [Idempotence](https://docs.saspay.me/api-reference/introduction.md#id%C3%A9potence) pour le header `Idempotency-Key`).

## Vue d'ensemble

SasPay propose deux façons d'encaisser, selon que vous connaissez déjà le réseau et le numéro du client ou non :

```
                    ┌─────────────────────────────┐
                    │   Vous connaissez déjà le    │
                    │   réseau + numéro du client  │
                    └───────────────┬───────────────┘
                       oui ─────────┼───────── non
                         │                       │
                         ▼                       ▼
              POST /payments/softpay/   POST /checkout-sessions/
              Push sur le téléphone,    Génère une page hébergée
              OU checkout_url à         (checkout_url) à rediriger
              rediriger selon l'opé.    le client dessus
                         │                       │
                         └───────────┬───────────┘
                                     ▼
                     Transaction créée (PENDING → SUCCESS/FAILED)
                                     │
                                     ▼
                 GET /payments/{payment_id}/verify/  ← revérifie
                 toujours l'état réel côté gateway, jamais confiance
                 dans un statut mémorisé
```

> [!NOTE]
>
> **Softpay vs checkout hébergé** — le softpay pousse directement une demande de paiement (USSD/notification) sur le téléphone du client à partir du réseau et du numéro que vous fournissez : idéal quand votre propre interface a déjà collecté ces informations. Le checkout hébergé génère une page de paiement SasPay (`checkout_url`) où c'est le client qui choisit son réseau et saisit son numéro — idéal pour un lien envoyé par email/SMS ou un bouton "Payer" qui redirige vers nous.

## Softpay (push direct)

* [Initier un paiement softpay](https://docs.saspay.me/api-reference/payments/softpay.md)
* [Confirmer par OTP](https://docs.saspay.me/api-reference/payments/confirm-otp.md)
* [Relancer un paiement échoué](https://docs.saspay.me/api-reference/payments/retry.md)

## Checkout hébergé

* [Créer une session de checkout](https://docs.saspay.me/api-reference/payments/checkout-create.md)
* [Lister ses sessions de checkout](https://docs.saspay.me/api-reference/payments/checkout-list.md)
* [Détail d'une session](https://docs.saspay.me/api-reference/payments/checkout-get.md)
* [Statut d'une session](https://docs.saspay.me/api-reference/payments/checkout-status.md)
* [Annuler une session](https://docs.saspay.me/api-reference/payments/checkout-cancel.md)

## Commun aux deux

* [Vérifier le statut d'un paiement](https://docs.saspay.me/api-reference/payments/verify.md)

Pour l'historique complet, les filtres, l'export CSV et la facture PDF, voir [Transactions](https://docs.saspay.me/api-reference/transactions.md) — softpay et checkout hébergé produisent tous les deux une `Transaction` classique (`flow_direction: "INBOUND"`).

## OTP pré-paiement

Certains réseaux (Orange Money Côte d'Ivoire et Burkina Faso) exigent l'inverse : le client doit obtenir un code **avant même votre appel API**, en composant un code USSD sur son téléphone (`#144*82#` en Côte d'Ivoire, un autre au Burkina). Ce code se transmet dans le champ `otp` de [`POST /payments/softpay/`](https://docs.saspay.me/api-reference/payments/softpay).

Pour savoir à l'avance si le réseau visé l'exige — et afficher la bonne consigne USSD à votre client avant qu'il ne paie — consultez `otp_required`/`otp_instructions` dans [`GET /pricing/my-rates/`](https://docs.saspay.me/api-reference/reference/my-rates).

> [!WARNING]
>
> Sans ce code sur un réseau qui l'exige, la requête échoue avec `422 prepayment_otp_missing` plutôt que de pousser une demande vouée à l'échec sur le téléphone du client.

Sur le **checkout hébergé**, cette étape est gérée automatiquement par la page de paiement SasPay — vous n'avez rien à transmettre vous-même.

## Confirmation OTP

Certains réseaux (par exemple Wizall au Sénégal ou Coris au Bénin) exigent l'inverse chronologique : après le push initial, le client reçoit un code qu'il doit vous communiquer, à transmettre ensuite via [`POST /payments/{payment_id}/confirm-otp/`](https://docs.saspay.me/api-reference/payments/confirm-otp). La plupart des réseaux mobile money n'ont besoin ni de l'un ni de l'autre — le client valide directement sur son téléphone.

> [!NOTE]
>
> Les deux mécanismes ci-dessus sont indépendants et ne concernent jamais le même réseau : l'un se fournit avant le paiement (`otp` sur la requête initiale), l'autre après (`confirm-otp`, une fois le paiement déjà poussé).

> [!WARNING]
>
> `POST /checkout-sessions/` ne prend pas en charge `Idempotency-Key` — un double-clic ou un retry réseau peut y créer deux sessions distinctes (sans conséquence financière : une session ne débite rien tant qu'elle n'est pas payée). Sur softpay, retry et payout, la clé est prise en charge et vivement recommandée.

## Cycle de vie d'un paiement

| Statut | Signification |
| - | - |
| `PENDING` | Paiement poussé, en attente de la validation du client ou du gateway |
| `SUCCESS` | Paiement confirmé et crédité |
| `FAILED` | Paiement refusé ou échoué côté gateway/réseau |
| `CANCELLED` | Jamais atteint sur ce flux actuellement (voir [Transactions](https://docs.saspay.me/api-reference/transactions.md)) |

Un paiement `FAILED` peut être rejoué sans créer de nouvelle transaction via [`POST /payments/{payment_id}/retry/`](https://docs.saspay.me/api-reference/payments/retry).


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.