> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Vérifier le statut d'un payout

> Revérifie toujours l'état réel côté gateway si le statut est PENDING

> [!NOTE]
>
> Même mécanique que la [vérification d'un paiement](https://docs.saspay.me/api-reference/payments/verify.md) : si le payout est encore `PENDING`, SasPay revérifie toujours son état réel auprès du gateway avant de répondre.


## OpenAPI

````yaml api-reference/openapi.json GET /payouts/{payout_id}/verify/
openapi: 3.1.0
info:
  title: SasPay API
  description: >-
    API d'encaissement et de paiement mobile money/carte pour l'Afrique de
    l'Ouest et du Centre. Toutes les routes marchand nécessitent une clé API
    secrète (header Authorization: Bearer sk_...).
  version: 1.0.0
servers:
  - url: https://sandbox-api.saspay.me/api/v1
    description: Sandbox — numéros de test, aucune transaction réelle
  - url: https://api.saspay.me/api/v1
    description: Live — transactions réelles
security:
  - bearerAuth: []
paths:
  /payouts/{payout_id}/verify/:
    get:
      tags:
        - Retraits
      summary: Vérifier le statut d'un payout
      description: >-
        Si le statut connu est `PENDING`, revérifie toujours l'état réel côté
        gateway avant de répondre.
      parameters:
        - name: payout_id
          in: path
          required: true
          schema:
            type: string
            format: uuid
      responses:
        '200':
          description: Transaction vérifiée
          content:
            application/json:
              example:
                message: Payout transaction fetched successfully
                id: a4b5c6d7-e8f9-4a0b-8c1d-2e3f4a5b6c7d
                reference: TXN-20260812-000731
                merchant: 8a9b0c1d-2e3f-4a5b-8c6d-7e8f9a0b1c2d
                customer: 9b0c1d2e-3f4a-4b5c-8d6e-7f8a9b0c1d2e
                country: 0c1d2e3f-4a5b-4c6d-8e7f-8a9b0c1d2e3f
                network: 1d2e3f4a-5b6c-4d7e-8f8a-9b0c1d2e3f4a
                transaction_type: RETRAIT
                flow_direction: OUTBOUND
                description: 'Remboursement commande #778'
                requested_amount: '10000.00'
                fee_charge_mode: DEDUCTED
                client_fee: '150.00'
                gateway_fee: '80.00'
                platform_fee: '70.00'
                pricing_rule: null
                merchant_pricing_rule: null
                debited_amount: '10000.00'
                net_amount: '9850.00'
                currency: XAF
                status: PENDING
                current_gateway: 2e3f4a5b-6c7d-4e8f-8a9b-0c1d2e3f4a5b
                external_reference: ''
                ip_address: 197.234.10.5
                created_at: '2026-08-12T11:20:03Z'
                updated_at: '2026-08-12T11:20:03Z'
        '404':
          description: Payout introuvable
          content:
            application/json:
              example:
                message: Transaction introuvable.
                code: not_found
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
      bearerFormat: sk_live_... / sk_test_...
      description: >-
        Clé API secrète du marchand — header Authorization: Bearer sk_live_xxx
        (ou sk_test_xxx en environnement de test).

````

This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.