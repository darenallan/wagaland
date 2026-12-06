# 03 — Référentiel pays, numéros et réseaux

> **Statut :** validé · **Lots concernés :** L0 (fichier + tests), L1 (inscription), L4/L5 (caisse)
> **Source de vérité dans le code :** [`packages/shared/src/countries.ts`](../../packages/shared/src/countries.ts)
> **Sources :** décision produit du 6/12/2026 (liste fermée de 7 pays) ; doc SasPay *Formats* et *Paiements* (lue le 6/12/2026) ; métadonnées `libphonenumber-js` 1.13.18.

## 1. Règle

VinBet accepte **uniquement** les numéros mobiles de ces 7 pays. Aucun autre pays n'apparaît dans l'interface, et l'API refuse tout autre indicatif.

| Ordre | Pays | ISO2 | Indicatif | Chiffres (national) | Exemple valide | Devise | Fuseau |
|---|---|---|---|---|---|---|---|
| 1 | Burkina Faso | `BF` | +226 | 8 | `70 12 34 56` | XOF | UTC+0 |
| 2 | Côte d'Ivoire | `CI` | +225 | 10 | `01 23 45 67 89` | XOF | UTC+0 |
| 3 | Bénin | `BJ` | +229 | 10 | `01 95 12 34 56` | XOF | UTC+1 |
| 4 | Togo | `TG` | +228 | 8 | `90 11 23 45` | XOF | UTC+0 |
| 5 | Sénégal | `SN` | +221 | 9 | `70 123 45 67` | XOF | UTC+0 |
| 6 | Mali | `ML` | +223 | 8 | `65 01 23 45` | XOF | UTC+0 |
| 7 | Niger | `NE` | +227 | 8 | `93 12 34 56` | XOF | UTC+1 |

Les exemples ci-dessus ont été vérifiés (valides, type mobile) avec `libphonenumber-js` 1.13.18. Le *placeholder* du champ suit l'écriture locale par paires. Il peut différer du formatage de la bibliothèque, qui donne `01 23 45 6789` pour la Côte d'Ivoire : c'est purement cosmétique.

## 2. Validation d'un numéro (front **et** API, même code)

Implémentée dans `packages/shared/src/phone.ts` (lot L1) avec `libphonenumber-js/max` :

1. Entrée : `country` (ISO2 choisi) + `nationalInput` (saisie libre : espaces, tirets, `+`, `00` tolérés).
2. Rejeter si `country` n'est pas dans `COUNTRY_CODES` → erreur `country_not_supported`.
3. `parsePhoneNumberFromString(nationalInput, country)` :
   - pas de résultat ou `!isValid()` → `phone_invalid` ;
   - `getType()` différent de `MOBILE` (et de `FIXED_LINE_OR_MOBILE`) → `phone_not_mobile` ;
   - `phone.country` différent du `country` choisi → **on retient le pays du numéro** s'il est dans la liste (l'interface l'affiche), sinon `country_not_supported`.
4. Sortie : `{ e164: "+22670123456", country: "BF" }`. **Seul le format E.164 est stocké** (`users.phone_e164`, unique).
5. Vers SasPay, on envoie le numéro au format international avec `+` (`customer.phone`) ; pour `recipient.msisdn` (retrait), le format international sans `+` ou avec `+` est accepté (doc *Formats*).

On ne déduit **pas** l'opérateur à partir du préfixe du numéro : la portabilité et les changements de plans de numérotation rendent cette déduction fausse. L'utilisateur choisit son opérateur au moment du dépôt ou du retrait.

### Cas particulier : Bénin

Depuis le 30/11/2024, les mobiles béninois ont **10 chiffres** (`01` + ancien numéro). Un ancien numéro à 8 chiffres (`97 50 50 50`) est **invalide**. L'interface affiche le `phoneHint` du pays (« ajoutez 01 devant votre ancien numéro »). Si la saisie fait 8 chiffres et que `01` + saisie est valide, on peut **proposer** la correction, mais jamais l'appliquer sans confirmation.

## 3. Pays par défaut du sélecteur

`defaultCountryFor(request.cf.country)` : si la géolocalisation Cloudflare tombe dans la liste, on présélectionne ce pays. Sinon, c'est `BF`. Ce n'est qu'une aide à la saisie : **le pays enregistré est toujours celui du numéro validé**.

## 4. Réseaux mobile money

| Pays | Code SasPay | Nom affiché | OTP |
|---|---|---|---|
| BF | `orange_bf` | Orange Money | **avant paiement** (code USSD) |
| BF | `moov_bf` | Moov Money | — |
| CI | `orange_ci` | Orange Money | **avant paiement** (code USSD, `#144*82#` selon SasPay) |
| CI | `mtn_ci` | MTN MoMo | — |
| CI | `moov_ci` | Moov Money | — |
| CI | `wave_ci` | Wave | — |
| BJ | `mtn_bj` | MTN MoMo | — |
| BJ | `moov_bj` | Moov Money | — |
| BJ | `celtiis_bj` | Celtiis Cash | — |
| TG | `togocel` | Togocel Money | — |
| TG | `moov_tg` | Moov Money | — |
| SN | `orange_sn` | Orange Money | — |
| SN | `wave_sn` | Wave | — |
| SN | `freemoney_sn` | Free Money | — |
| SN | `wizall_sn` | Wizall Money | **après le push** (`/confirm-otp/`) |
| ML | `orange_ml` | Orange Money | — |
| ML | `moov_ml` | Moov Money | — |
| ML | `mobi_cash_ml` | Mobicash | — |
| NE | `airtel_ne` | Airtel Money | — |

Règles :

- **Liste affichée = intersection** de ce référentiel, de `GET /networks/` (`is_active: true`) et de `GET /pricing/my-rates/` (disponibilité dépôt ou retrait). Les réponses SasPay sont **mises en cache 1 h** (limite de débit de 300 requêtes/min). Si SasPay est injoignable, on affiche le référentiel statique et l'erreur éventuelle remonte au moment du paiement.
- Les **consignes USSD** des réseaux à OTP viennent de `otp_instructions` (`/pricing/my-rates/`) : ne pas les coder en dur, elles changent.
- Que l'opérateur réponde par un push USSD ou par une `checkout_url` est un comportement **dynamique** de SasPay, pas une donnée du référentiel. Le front gère toujours les deux (doc 08).
- Les noms affichés sont éditables dans `countries.ts`. Les **codes** sont ceux de SasPay et ne se modifient jamais à la main.

### Niger (décision DF-07)

SasPay ne couvre au Niger que **Airtel Money**. Par défaut, l'inscription reste ouverte à tous les mobiles nigériens. Dans la caisse, un utilisateur nigérien voit « Airtel Money » et, en dessous : « Seuls les comptes Airtel Money sont pris en charge au Niger pour le moment. » Aucun blocage n'est fondé sur le préfixe (cf. § 2).

## 5. Ajouter ou retirer un pays (procédure)

1. Mettre à jour `COUNTRY_CODES` et `COUNTRIES` dans `countries.ts` (l'ordre du tableau = l'ordre d'affichage).
2. Vérifier les réseaux et la devise dans la doc SasPay locale (`docs/vendor/saspay/`). **Si la devise n'est pas XOF**, c'est un chantier multi-devise : stop, décision à prendre (DF-06).
3. Mettre à jour ce document et les tests (§ 6).
4. Les comptes existants d'un pays retiré **ne sont pas supprimés** : la connexion reste possible, et les nouvelles inscriptions sont bloquées.

## 6. Critères d'acceptation et tests (lot L0, complétés en L1)

- **Étant donné** chaque pays du référentiel, **quand** on valide `exampleNational`, **alors** on obtient un E.164 valide de type mobile et le bon ISO2.
- **Étant donné** `country = "BJ"` et la saisie `97505050`, **alors** `phone_invalid` et l'aide « ajoutez 01 » est disponible.
- **Étant donné** `country = "BF"` et la saisie `+225 01 23 45 67 89`, **alors** le pays retenu est `CI`.
- **Étant donné** un numéro `+33 6 12 34 56 78` ou `+234…`, **alors** `country_not_supported`, côté front **et** côté API, et **aucun SMS n'est envoyé**.
- **Étant donné** `defaultCountryFor("FR")`, **alors** `BF` ; `defaultCountryFor("SN")` donne `SN`.
- `COUNTRY_CODES` et `COUNTRIES` contiennent exactement les mêmes codes, sans doublon (test de cohérence).
- Chaque `networks[].code` appartient à la liste des codes de la doc SasPay locale (test sur un instantané versionné).
- La version de `libphonenumber-js` est **épinglée** ; une mise à jour passe par ces tests.
