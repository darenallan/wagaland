> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Vérifier le statut d'un paiement

> Revérifie toujours l'état réel côté gateway si le statut est PENDING

> [!NOTE]
>
> Si la transaction est encore `PENDING`, SasPay revérifie toujours son état réel auprès du gateway avant de répondre — jamais confiance dans un statut mémorisé. La réponse contient les mêmes champs qu'une [transaction](https://docs.saspay.me/api-reference/transactions/get.md).


## OpenAPI

````yaml api-reference/openapi.json GET /payments/{payment_id}/verify/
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
  /payments/{payment_id}/verify/:
    get:
      tags:
        - Paiements
      summary: Vérifier le statut d'un paiement
      description: >-
        Si le statut connu est `PENDING`, revérifie toujours l'état réel côté
        gateway avant de répondre — jamais confiance dans un statut mémorisé.
      parameters:
        - name: payment_id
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
                message: Payment transaction fetched successfully
                id: 9c3f2a10-4b7e-4f1a-9d2e-9b6a7c1e4a02
                reference: TXN-20260812-000512
                merchant: 6f1e2b3a-8c4d-4a2f-9e1b-2d3c4f5a6b7c
                customer: 1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d
                country: 3d4e5f6a-7b8c-4d9e-8f0a-1b2c3d4e5f6a
                network: 5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b
                transaction_type: PAIEMENT
                flow_direction: INBOUND
                description: Abonnement mensuel
                requested_amount: '2500.00'
                fee_charge_mode: ADD_ON
                client_fee: '37.50'
                gateway_fee: '20.00'
                platform_fee: '17.50'
                pricing_rule: null
                merchant_pricing_rule: 7f8e9d0c-1b2a-4c3d-9e0f-1a2b3c4d5e6f
                debited_amount: '2537.50'
                net_amount: '2500.00'
                currency: XOF
                status: SUCCESS
                current_gateway: 2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e
                external_reference: PWP-8827311
                ip_address: 154.72.18.90
                created_at: '2026-08-12T09:58:11Z'
                updated_at: '2026-08-12T09:58:47Z'
        '404':
          description: Paiement introuvable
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