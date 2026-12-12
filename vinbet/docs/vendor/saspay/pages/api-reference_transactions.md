> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Transactions

> Historique unifié des paiements et retraits : détail, tentatives, changements de statut, export CSV et facture PDF.

Toutes les routes de ce groupe nécessitent le header `Authorization: Bearer sk_...`. Une `Transaction` est créée par [softpay](https://docs.saspay.me/api-reference/payments/softpay.md), [checkout hébergé](https://docs.saspay.me/api-reference/payments/checkout-create.md) ou [payout](https://docs.saspay.me/api-reference/payouts/initialize.md) — il n'existe pas de création directe de transaction via ce groupe, lecture seule uniquement.

## Vue d'ensemble

```
Transaction
├── champs de base (montants, devise, statut, merchant, customer, country, network...)
├── attempts[]       ← une ligne par tentative de routage gateway (priorité, succès/échec)
└── status_logs[]     ← historique append-only des transitions de statut (from → to, qui a déclenché)
```

* [Lister ses transactions](https://docs.saspay.me/api-reference/transactions/list.md)
* [Détail d'une transaction](https://docs.saspay.me/api-reference/transactions/get.md)
* [Export CSV](https://docs.saspay.me/api-reference/transactions/export.md)
* [Facture PDF](https://docs.saspay.me/api-reference/transactions/invoice.md)
* [Lister les tentatives](https://docs.saspay.me/api-reference/transactions/attempts-list.md)
* [Détail d'une tentative](https://docs.saspay.me/api-reference/transactions/attempts-get.md)
* [Lister les changements de statut](https://docs.saspay.me/api-reference/transactions/status-logs-list.md)
* [Détail d'un changement de statut](https://docs.saspay.me/api-reference/transactions/status-logs-get.md)

## `flow_direction` : payin ou payout

| `transaction_type` | `flow_direction` | Origine |
| - | - | - |
| `PAIEMENT` | `INBOUND` | [softpay](https://docs.saspay.me/api-reference/payments/softpay.md) ou [checkout hébergé](https://docs.saspay.me/api-reference/payments/checkout-create.md) |
| `RECHARGE` | `INBOUND` | Recharge de solde |
| `RETRAIT` | `OUTBOUND` | [payout](https://docs.saspay.me/api-reference/payouts/initialize.md) |
| `TRANSFERT` | `OUTBOUND` | Transfert interwallet (voir [Wallet](https://docs.saspay.me/api-reference/wallet.md)) |

`flow_direction` est toujours dérivé de `transaction_type`, jamais saisi directement — c'est un champ en lecture seule.

> [!NOTE]
>
> `status: "CANCELLED"` existe dans le modèle de données mais n'est actuellement atteint par aucun flux — en pratique, seuls `PENDING`, `SUCCESS` et `FAILED` apparaissent.

## Pagination : curseur, pas de `count`

`GET /transactions/`, `GET /transaction-attempts/` et `GET /transaction-status-logs/` utilisent une pagination par curseur (`page_size=50` par défaut, `200` maximum via `?page_size=`) :

```json theme={null}
{
  "success": true,
  "data": {
    "next": "https://api.saspay.me/api/v1/transactions/?cursor=cD0yMDI2LTA4LTEy",
    "previous": null,
    "results": [ ]
  },
  "code": 200
}
```

> [!WARNING]
>
> Pas de champ `count` sur ces trois endpoints (contrairement à la plupart des autres listes de l'API, qui utilisent une pagination par numéro de page classique avec `count`) — table la plus volumineuse de la plateforme, un `COUNT(*)` par page serait coûteux. Naviguez avec `next`/`previous`, pas avec un numéro de page.

## Filtrer et rechercher

`GET /transactions/` accepte :

* **Filtres exacts** : `status`, `transaction_type`, `currency`, `flow_direction`, `country`, `network`, `merchant`
* **Plage de dates** : `created_at__gte`, `created_at__lte`
* **Recherche libre** (`?search=`) : référence, référence gateway, nom/email/téléphone client, slug de lien de paiement, slug de session checkout

`GET /transaction-attempts/` filtre par `status`, `gateway`, `transaction`. `GET /transaction-status-logs/` filtre par `to_status`, `triggered_by`, `transaction`.

## Export et facture : marge interne jamais exposée

Par transparence, la décomposition de ce qui vous est facturé est visible : `client_fee` (frais payés par le client), `gateway_fee` (coût du fournisseur de paiement) et `platform_fee` (frais de la plateforme), avec l'objet `amounts` (`requested`, `fee`, `charged`, `net`). Ces frais **disparaissent totalement** de la facture PDF, destinée à être partagée en dehors de l'API :

| Document | `gateway_fee` / `platform_fee` |
| - | - |
| `GET /transactions/` , `GET /transactions/{id}/` | Visibles |
| [Export CSV](https://docs.saspay.me/api-reference/transactions/export.md) | Visibles (usage interne/comptable marchand) |
| [Facture PDF](https://docs.saspay.me/api-reference/transactions/invoice.md) | **Jamais** — uniquement `requested_amount`, `client_fee`, `debited_amount` |

Le fournisseur utilisé (`current_gateway`) et la règle tarifaire globale (`pricing_rule`) ne sont jamais renvoyés. `GET /transaction-attempts/` ne renvoie pas non plus le fournisseur ni l'ordre de routage : uniquement `status`, `msisdn`, un `error_message` générique et les horodatages.

> [!WARNING]
>
> La facture PDF n'est disponible que pour un paiement entrant réussi (`flow_direction: "INBOUND"` et `status: "SUCCESS"`) — jamais pour un payout, jamais pour une transaction encore `PENDING` ou `FAILED`.


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.