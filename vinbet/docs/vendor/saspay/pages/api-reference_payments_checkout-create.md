> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Créer une session de checkout

> Génère une page de paiement hébergée à rediriger le client dessus

> [!WARNING]
>
> `Idempotency-Key` n'est pas pris en charge sur cet endpoint — un double-clic ou un retry réseau peut créer deux sessions distinctes. Sans conséquence financière : une session ne débite rien tant qu'elle n'est pas payée.

## Rediriger votre client après paiement

Le champ `return_url` est optionnel — sans lui, votre client reste sur la page de succès SasPay après avoir payé, sans retour automatique vers votre site. Il n'apparaît pas dans les champs requis ci-dessus (dépliez "6 champs optionnels" pour le voir dans le testeur), mais vous pouvez l'envoyer dès la création :

```bash theme={null}
curl --request POST \
  --url https://api.saspay.me/api/v1/checkout-sessions/ \
  --header 'Authorization: Bearer sk_live_xxxxxxxxxxxxxxxx' \
  --header 'Content-Type: application/json' \
  --data '{
  "amount": "5000.00",
  "currency": "XOF",
  "description": "Facture #1042",
  "customer_email": "client@example.com",
  "customer_name": "Awa Sossou",
  "return_url": "https://votre-site.com/merci"
}'
```

Si vous le renseignez, la page de checkout hébergée redirige automatiquement le navigateur du client vers cette URL 3 secondes après confirmation d'un paiement **réussi**. Ce délai laisse le temps au client de voir la confirmation avant de quitter la page.

> [!WARNING]
>
> Ce comportement ne s'applique qu'au succès. Sur un paiement échoué ou annulé, `return_url` n'est actuellement **pas** utilisée : le client voit un bouton "Réessayer" sur place et doit fermer l'onglet lui-même s'il veut abandonner. Si votre intégration dépend d'un retour systématique vers votre site (succès ou échec), prévoyez ce cas de votre côté pour l'instant.

## Choisir qui paie les frais (`fee_charge_mode`)

Par défaut, le mode de frais appliqué est celui configuré sur votre compte (Paramètres → Frais). Vous pouvez le surcharger pour CETTE session précise en envoyant `fee_charge_mode` à la création :

```bash theme={null}
curl --request POST \
  --url https://api.saspay.me/api/v1/checkout-sessions/ \
  --header 'Authorization: Bearer sk_live_xxxxxxxxxxxxxxxx' \
  --header 'Content-Type: application/json' \
  --data '{
  "amount": "1000.00",
  "currency": "XOF",
  "customer_email": "client@example.com",
  "customer_name": "Awa Sossou",
  "fee_charge_mode": "DEDUCTED"
}'
```

* `ADD_ON` : les frais s'ajoutent au montant débité au client (vous recevez le montant plein).
* `DEDUCTED` : le client est débité exactement du montant demandé, les frais sont déduits du montant net que vous recevez.

> [!WARNING]
>
> Ce paramètre n'a d'effet que si l'option **"Autoriser le choix du mode de frais par l'API"** (`ALLOW_CLIENT_OVERRIDE`) est activée sur votre compte (Paramètres → Frais). Si elle est désactivée, `fee_charge_mode` est silencieusement ignoré et le réglage par défaut de votre compte s'applique — même garde que sur `/payments/softpay/` et `/payouts/initialize/`.


## OpenAPI

````yaml api-reference/openapi.json POST /checkout-sessions/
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
  /checkout-sessions/:
    post:
      tags:
        - Paiements
      summary: Créer une session de checkout hébergé
      description: >-
        Génère une page de paiement hébergée par SasPay (`checkout_url`) où le
        client choisit lui-même son réseau et saisit son numéro. Nécessite un
        scope de clé API `PAYIN` ou `BOTH`. Le header `Idempotency-Key` n'est
        pas pris en charge sur cet endpoint : un double appel crée deux sessions
        distinctes. Sans conséquence financière — une session ne débite rien
        tant qu'elle n'est pas payée.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required:
                - amount
                - currency
                - customer_email
                - customer_name
              properties:
                amount:
                  type: string
                  format: decimal
                  example: '5000.00'
                currency:
                  type: string
                  minLength: 3
                  maxLength: 3
                  example: XOF
                description:
                  type: string
                  example: 'Facture #1042'
                country:
                  type: string
                  minLength: 2
                  maxLength: 2
                  description: >-
                    Code ISO2, optionnel — présélectionne le pays sur la page de
                    paiement
                  example: BJ
                customer_email:
                  type: string
                  format: email
                  example: client@example.com
                customer_name:
                  type: string
                  example: Awa Sossou
                customer_phone:
                  type: string
                  example: ''
                return_url:
                  type: string
                  format: uri
                  description: >-
                    URL vers laquelle rediriger le client une fois le paiement
                    terminé
                metadata:
                  type: object
                  additionalProperties: true
                fee_charge_mode:
                  type: string
                  enum:
                    - ADD_ON
                    - DEDUCTED
                  nullable: true
                  description: >-
                    ADD_ON : les frais s'ajoutent au montant débité au client.
                    DEDUCTED : les frais sont déduits du montant net reversé au
                    marchand. Défaut : configuration du marchand. Pris en compte
                    SEULEMENT si l'option "Autoriser le choix du mode de frais
                    par l'API" (ALLOW_CLIENT_OVERRIDE) est activée sur votre
                    compte, sinon ignoré silencieusement — même garde que sur
                    /payments/softpay/ et /payouts/initialize/.
                expires_at:
                  type: string
                  format: date-time
            example:
              amount: '5000.00'
              currency: XOF
              description: 'Facture #1042'
              country: BJ
              customer_email: client@example.com
              customer_name: Awa Sossou
      responses:
        '201':
          description: Session de checkout créée
          content:
            application/json:
              example:
                id: c9a17e2c-4b1a-4f0e-9c3d-2a1b3c4d5e6f
                merchant: 6f1e2b3a-8c4d-4a2f-9e1b-2d3c4f5a6b7c
                created_by_member: 4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c7d
                slug: kZ2v9rT4bQxL8mNpYw==
                checkout_url: https://pay.saspay.me/checkout/kZ2v9rT4bQxL8mNpYw==
                amount: '5000.00'
                currency: XOF
                description: 'Facture #1042'
                country: BJ
                customer_email: client@example.com
                customer_name: Awa Sossou
                customer_phone: ''
                return_url: ''
                metadata: {}
                fee_charge_mode: ''
                status: PENDING
                expires_at: null
                transaction: null
                payment_link: null
                paid_at: null
                created_at: '2026-08-12T10:00:00Z'
                updated_at: '2026-08-12T10:00:00Z'
        '403':
          description: Scope de clé API insuffisant (PAYIN requis)
          content:
            application/json:
              example:
                message: >-
                  Cette clé API n'est pas autorisée pour les opérations payin
                  (scope actuel : Payout).
                code: api_key_scope_forbidden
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