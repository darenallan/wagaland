> ## Documentation Index
> Fetch the complete documentation index at: https://docs.saspay.me/llms.txt
> Use this file to discover all available pages before exploring further.

# Pays, réseaux et format du téléphone

> Catalogue complet des pays, réseaux mobile money et format de numéro de téléphone attendu par pays.

Catalogue statique de référence — les mêmes données sont aussi disponibles en direct via [Lister les pays](https://docs.saspay.me/api-reference/reference/countries.md) et [Lister les réseaux](https://docs.saspay.me/api-reference/reference/networks.md), mais sans le format de téléphone attendu (une convention côté plateforme, non exposée par ces deux endpoints).

> [!NOTE]
>
> Seuls les pays ayant au moins un réseau mobile money actif peuvent recevoir un paiement softpay ou un retrait — c'est la liste ci-dessous. Le référentiel `/countries/` complet en contient davantage (pays sans réseau, réservés à un usage futur).

## Format du numéro de téléphone

Le numéro du client (`customer.phone` sur [un paiement](https://docs.saspay.me/api-reference/payments/softpay.md)) ou du bénéficiaire (`recipient.msisdn` sur [un retrait](https://docs.saspay.me/api-reference/payouts/initialize.md)) accepte trois écritures équivalentes, normalisées côté serveur avant l'envoi au gateway :

* **Local**, tel que composé dans le pays (ex. Bénin : `0197505050`, 10 chiffres depuis la numérotation 2021 — le `0` initial fait partie du numéro, ce n'est pas un préfixe à retirer)
* **International sans `+`** (ex. `2290197505050`)
* **International avec `+`** (ex. `+2290197505050`)

> [!WARNING]
>
> Le serveur ajoute l'indicatif s'il est absent, mais ne retire ni ne reformate jamais un numéro local — un numéro mal saisi (mauvaise longueur, mauvais préfixe opérateur) n'est détecté qu'au moment où le gateway le rejette, pas à la validation de la requête.

## Réseaux globaux : `card` et `crypto`

En plus des réseaux mobile money ci-dessous (rattachés chacun à un pays précis), deux réseaux sont **globaux** — ils ne dépendent d'aucun pays et sont proposables quel que soit le pays de votre client :

| `network` | Moyen de paiement | Devise |
| - | - | - |
| `card` | Carte bancaire (Visa/Mastercard, via Stripe) | USD uniquement |
| `crypto` | Stablecoins/crypto (via IziChange) — la sélection de l'actif précis se fait sur la page hébergée, pas dans la requête | USD uniquement |

> [!NOTE]
>
> Passez le `country` que vous voulez (le pays réel de votre client, ou l'ISO technique `XX`) — pour `card`/`crypto`, il est ignoré : la transaction est systématiquement créée en USD, rattachée au pays technique `XX` ("International (USD)"), quel que soit ce que vous envoyez. Si votre `amount`/`currency` de départ ne sont pas déjà en USD, la conversion se fait automatiquement au taux configuré, comme pour tout autre mismatch de devise en entrée.

> [!WARNING]
>
> `customer.phone` reste **requis** par le endpoint softpay même pour `card`/`crypto` (aucun push USSD n'est fait, le champ n'est simplement pas utilisé) — envoyez une valeur qui passe la validation de format basique, elle n'a pas besoin de suivre le format d'un pays réel.

> [!WARNING]
>
> `return_url` devient **obligatoire** dès que `network` vaut `card` ou `crypto` sur [`/payments/softpay/`](https://docs.saspay.me/api-reference/payments/softpay) — ces deux réseaux n'ont que la page hébergée du fournisseur, jamais de push. Sans lui, votre client n'aurait aucun moyen de revenir chez vous une fois payé : la requête est rejetée en `422` avant même de créer un paiement.

## Catalogue

`network` (paiement) / `method` (retrait) attend le `code` exact de la colonne Réseaux — pas le nom lisible.

| Pays | ISO | Devise | Indicatif | Réseaux (`code` — nom) |
| - | - | - | - | - |
| Burkina Faso | `BF` | XOF | +226 | `moov_bf` — Moov Burkina Faso `orange_bf` — Orange Burkina Faso |
| Bénin | `BJ` | XOF | +229 | `celtiis_bj` — Celtiis Cash Bénin `moov_bj` — Moov Money Benin `mtn_bj` — MTN MoMo Benin |
| République Démocratique du Congo | `CD` | CDF | +243 | `airtel_cd` — Airtel Congo `orange_cd` — Orange Congo `vodacom_cd` — Vodacom Congo |
| Côte d'Ivoire | `CI` | XOF | +225 | `moov_ci` — Moov Money CI `mtn_ci` — MTN MoMo CI `orange_ci` — Orange Money CI `wave_ci` — Wave CI |
| Cameroun | `CM` | XAF | +237 | `eu_mobile_cm` — EU Mobile Money Cameroon *(inactif)* `mtn_cm` — MTN MoMo Cameroon `orange_cm` — Orange Money Cameroon |
| Ghana | `GH` | GHS | +233 | `mtn_gh` — MTN MoMo Ghana `tigo_gh` — Airtel/Tigo Ghana `vodafone_gh` — Vodafone Ghana |
| Guinée | `GN` | GNF | +224 | `mtn_gn` — MTN MoMo Guinea `orange_gn` — Orange Money Guinea *(inactif)* |
| Kenya | `KE` | KES | +254 | `mpesa_ke` — M-Pesa Kenya |
| Mali | `ML` | XOF | +223 | `mobi_cash_ml` — Mobi Cash Mali `moov_ml` — Moov Money Mali `orange_ml` — Orange Money Mali |
| Malawi | `MW` | MWK | +265 | `airtel_mw` — Airtel Money Malawi `tnm_mw` — TNM Mpamba Malawi |
| Niger | `NE` | XOF | +227 | `airtel_ne` — Airtel Niger |
| Nigeria | `NG` | NGN | +234 | `airtel_ng` — Airtel Money Nigeria `mtn_ng` — MTN Nigeria `allbanks_ng` — Virement bancaire (format spécifique, voir note ci-dessous) |
| Rwanda | `RW` | RWF | +250 | `airtel_rw` — Airtel Rwanda `mtn_rw` — MTN MoMo Rwanda |
| Sénégal | `SN` | XOF | +221 | `e_money_sn` — E-Money Senegal *(inactif)* `freemoney_sn` — Free Money Senegal `orange_sn` — Orange Money Senegal `wave_sn` — Wave Senegal `wizall_sn` — Wizall Senegal |
| Togo | `TG` | XOF | +228 | `moov_tg` — Moov Money Togo `togocel` — Togocel Money |
| Tanzanie | `TZ` | TZS | +255 | `airtel_tz` — Airtel Tanzania `halopesa_tz` — Halopesa `mpesa_tz` — Vodacom Tanzania `tigo_tz` — Tigo Tanzania |
| Ouganda | `UG` | UGX | +256 | `airtel_ug` — Airtel Uganda `mtn_ug` — MTN MoMo Uganda |
| Zambie | `ZM` | ZMW | +260 | `airtel_zm` — Airtel Zambia `mtn_zm` — MTN MoMo Zambia `zamtel_zm` — Zamtel Kwacha |

> [!NOTE]
>
> Un réseau marqué *inactif* existe dans le catalogue mais n'est routé vers aucun gateway pour le moment — l'utiliser renvoie une erreur `invalid_method` (`422`). La liste ci-dessus reflète l'état par défaut du catalogue ; utilisez [Lister les réseaux](https://docs.saspay.me/api-reference/reference/networks.md) pour l'état réel et à jour (`is_active`).

## Cas particulier : `allbanks_ng` (Nigeria) — virement bancaire

Ce réseau ne suit pas le format mobile money standard ci-dessus. En **encaissement (payin)**, il ne demande aucune coordonnée bancaire dans la requête (même format que les autres réseaux) : la réponse de [`/payments/softpay/`](https://docs.saspay.me/api-reference/payments/softpay) (ou l'équivalent page hébergée) contient un objet `bank_transfer` avec un **compte virtuel dédié à ce paiement** (banque, numéro de compte, montant exact, date d'expiration) — c'est ce compte que votre client doit créditer pour finaliser le paiement. Ni `checkout_url` ni push USSD ne s'appliquent à ce réseau.


This documentation is built and hosted on [Mintlify](https://mintlify.com), a developer documentation platform.