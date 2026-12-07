> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Lister les pays

> Catalogue public, non paginé, aucune authentification requise

> [!NOTE]
>
> Endpoint public — fonctionne même sans clé API. Réponse non paginée : un tableau JSON brut, pas d'enveloppe `{count, results}`.


## OpenAPI

````yaml api-reference/openapi.json GET /countries/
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
  /countries/:
    get:
      tags:
        - Référence
      summary: Lister les pays supportés
      description: >-
        Endpoint public — aucune authentification requise. Réponse non paginée :
        un tableau JSON brut, pas d'enveloppe {count, results}.
      responses:
        '200':
          description: Liste des pays
          content:
            application/json:
              example:
                - id: 6d1a3f2e-8b4c-4d5e-9f0a-1b2c3d4e5f6a
                  iso_code: BJ
                  name: Bénin
                  default_currency: XOF
                  created_at: '2026-01-05T08:00:00Z'
                  updated_at: '2026-01-05T08:00:00Z'
                - id: 7a2b4c6d-9e0f-4a1b-8c2d-3e4f5a6b7c8d
                  iso_code: CI
                  name: Côte d'Ivoire
                  default_currency: XOF
                  created_at: '2026-01-05T08:00:00Z'
                  updated_at: '2026-01-05T08:00:00Z'
      security: []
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