> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Lister les réseaux

> Authentifié et paginé — contrairement à /countries/

> [!NOTE]
>
> Aucun filtre `?country=` disponible malgré le besoin évident de "quels réseaux pour ce pays" — listez l'ensemble et filtrez côté client sur le champ `country`.


## OpenAPI

````yaml api-reference/openapi.json GET /networks/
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
  /networks/:
    get:
      tags:
        - Référence
      summary: Lister les réseaux mobile money supportés
      description: >-
        Authentifié et paginé, contrairement à /countries/. Aucun filtre
        ?country= : listez l'ensemble et filtrez côté client sur le champ
        country.
      parameters:
        - name: page
          in: query
          required: false
          schema:
            type: integer
            default: 1
        - name: page_size
          in: query
          required: false
          schema:
            type: integer
            default: 20
            maximum: 100
          description: Taille de page, 100 maximum
      responses:
        '200':
          description: Liste paginée des réseaux
          content:
            application/json:
              example:
                count: 1
                next: null
                previous: null
                results:
                  - id: 9b0c1d2e-3f4a-4b5c-8d6e-7f8a9b0c1d2e
                    country: 6d1a3f2e-8b4c-4d5e-9f0a-1b2c3d4e5f6a
                    code: mtn_bj
                    name: MTN Mobile Money
                    is_active: true
                    created_at: '2026-01-05T08:00:00Z'
                    updated_at: '2026-01-05T08:00:00Z'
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