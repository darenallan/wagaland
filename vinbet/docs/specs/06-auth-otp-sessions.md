# 06 — Authentification : OTP, sessions, comptes

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Lot :** L1 · **Prérequis :** docs 01 (DF-02, DF-03, DF-31), 03, 05, 13.
> **Principe :** un seul parcours « numéro → code → (prénom + nom) → accueil » pour l'inscription **et** la connexion. Le numéro E.164 est l'identifiant. Les valeurs ci-dessous sont des **propositions chiffrées** : les points marqués ❓ sont à valider.

## 1. Parcours et écrans

| Écran (route) | États | Contenu |
|---|---|---|
| **Connexion** `/connexion` — étape « numéro » | repos · envoi en cours · erreur | Sélecteur de pays (**7 pays seulement**, doc 03, présélection `GET /api/auth/preselect`) ; champ numéro avec placeholder du pays et `phoneHint` (Bénin) ; widget Turnstile ; bouton « Recevoir le code » |
| **Connexion** — étape « code » | repos · vérification · code faux (essais restants) · expiré · verrouillé · renvoi disponible dans N s | Champ unique `inputmode="numeric" autocomplete="one-time-code" maxlength=6` ; numéro masqué rappelé ; compte à rebours de renvoi ; « Changer de numéro » |
| **Bienvenue** `/bienvenue` | repos · enregistrement · erreur | Prénom et nom (uniquement si `PENDING_PROFILE`) |
| **Accueil connecté** `/` | — | « Bonjour {prénom} », bouton « Se déconnecter » (le catalogue arrive en L2) |

Règles d'écran : aucun texte en dur (tout dans `lib/i18n/fr.ts`) ; le bouton principal est désactivé pendant l'envoi (anti double-clic) ; focus géré à chaque étape ; messages d'erreur issus du catalogue (`message` de l'API) ; **aucun texte juridique** (DF-04) — seulement un emplacement `<LegalNotice />` vide sous le bouton, rempli plus tard (doc 15).
Navigation : sans session → `/connexion` ; `PENDING_PROFILE` → `/bienvenue` (toute autre route y renvoie) ; `ACTIVE` sur `/connexion` ou `/bienvenue` → `/`.

## 2. Valeurs chiffrées

| Paramètre | Valeur | Remarque |
|---|---|---|
| Code OTP | **6 chiffres**, `crypto.getRandomValues`, tirage uniforme (rejet des valeurs ≥ 4 294 000 000 pour éviter tout biais de modulo), zéros initiaux conservés | |
| Validité | **5 min** | `expires_at = created_at + 5 min` |
| Essais | **5** codes faux ; le 5ᵉ verrouille le défi | le 6ᵉ essai (même correct) → `otp_locked` |
| **Délai avant un nouvel OTP (même numéro)** | **progressif** : 1er envoi → attendre **60 s** · 2ᵉ → **2 min** · 3ᵉ → **5 min** · 4ᵉ → **15 min** · 5ᵉ et suivants → **1 h** | `n` = nombre de défis créés pour ce numéro sur 24 h glissantes ; `resend_available_at = created_at + D[min(n,5)]` ; erreur `otp_resend_too_soon` + `retryAfterSeconds` |
| **Délai par IP (hachée)** | **10 envois par heure sans délai** (réseaux mobiles à IP partagée), puis délais progressifs **1 min · 2 min · 5 min · 15 min · 1 h** entre deux envois | `m` = envois de l'IP sur 60 min ; si `m ≥ 10`, attente = `D[min(m−10,4)]` depuis son dernier envoi ; erreur `otp_rate_limited` |
| Plafonds par pays et global | **aucun** (décision du porteur du projet, 6/12/2026) | protection *SMS pumping* = Turnstile + délais progressifs + **surveillance non bloquante** (log `otp.volume` par pays/jour, alerte à définir, I-07). À réévaluer avec le fournisseur SMS (I-08) |
| Verrouillages répétés | 3 défis `LOCKED` pour un numéro en 1 h → **blocage du numéro 1 h** (`otp_rate_limited`) | anti brute force distribué |
| Session : inactivité | **7 jours** glissants | `idle_expires_at` |
| Session : durée absolue | **30 jours** | `absolute_expires_at` |
| Rafraîchissement de `last_seen_at` | au plus 1 fois / 5 min | évite une écriture par requête |
| Jeton de session | **256 bits** aléatoires, base64url (43 car.) | seul le SHA-256 est stocké |
| Prénom / nom | 1 à **60** caractères chacun, après `trim` + normalisation NFC | lettres Unicode, espace, `-`, `'` ; ≥ 1 lettre ; pas de chiffres |

## 3. Algorithmes

**`POST /api/auth/otp/start`** (doc 05 pour les schémas) :
1. Valider le corps (Valibot) puis le numéro avec `phone.ts` (doc 03 § 2) → `country_not_supported` / `phone_invalid` / `phone_not_mobile`. **Aucun SMS, aucune écriture** si l'une de ces erreurs survient.
2. Vérifier Turnstile (§ 4) → `turnstile_failed`.
3. Calculer les délais progressifs de § 2 par comptage sur `otp_challenges` (`phone_e164`, `ip_hash`, `created_at`) : attente numéro non écoulée → `otp_resend_too_soon` ; attente IP non écoulée ou numéro bloqué (3 verrouillages en 1 h) → `otp_rate_limited`. Les défis `SUPERSEDED`, `EXPIRED` et `LOCKED` comptent dans `n` (un envoi raté consomme son rang).
4. Dans **une transaction** : passer les défis `PENDING` du même numéro à `SUPERSEDED` ; insérer le nouveau défi (`id` UUID, `code_hash`, `expires_at`, `resend_available_at = now() + D[min(n+1,5)]` : le délai du PROCHAIN renvoi, `n` = défis déjà créés sur 24 h). Un verrou consultatif PostgreSQL par numéro sérialise les demandes concurrentes.
5. Envoyer le SMS via `SmsProvider`. Si l'envoi échoue : le défi passe à `EXPIRED`, réponse `sms_unavailable` (503), **le rang d'envoi consommé n'est pas rendu** (anti-abus).
6. Répondre **identiquement que le compte existe ou non** (pas d'énumération de comptes).

**Hachage du code :** `code_hash = HMAC-SHA256(OTP_PEPPER, challengeId ‖ ":" ‖ code)`. **Hachage de l'IP :** `ip_hash = HMAC-SHA256(OTP_PEPPER, "ip:" ‖ ip)` — l'IP en clair n'est jamais stockée ni journalisée.

**`POST /api/auth/otp/verify`** :
1. Charger le défi `FOR UPDATE`. Défi inconnu → `otp_invalid` (même réponse qu'un code faux, sans `attemptsLeft`, pour ne pas révéler l'existence d'un identifiant).
2. `status ≠ PENDING` : `VERIFIED` ou `SUPERSEDED` → `otp_invalid` (**code réutilisé refusé**) ; `LOCKED` → `otp_locked` ; `EXPIRED` ou `now() ≥ expires_at` → `otp_expired`.
3. Comparer `HMAC(…, code)` au `code_hash` **en temps constant**. Faux : `attempts += 1` ; si `attempts = 5` → `LOCKED` ; réponse `otp_invalid` avec `attemptsLeft`.
4. Juste : `status = VERIFIED`, `verified_at = now()`.
5. Dans la **même transaction** : `INSERT users … ON CONFLICT (phone_e164) DO NOTHING` puis `SELECT` (inscription concurrente sûre), créer `auth_identities(type='phone')` si nouveau, créer la session, `last_login_at = now()`, écrire l'audit. Compte `SUSPENDED` → `account_suspended` (aucune session créée).
6. Répondre `200` avec le profil et poser le cookie de session (§ 5). Le **pays enregistré est celui du numéro validé**, immuable côté utilisateur (DF-03).

**Compte existant = connexion :** même parcours, le nouvel `INSERT` est simplement ignoré ; `status` reste celui du compte (un `PENDING_PROFILE` abandonné reprend à `/bienvenue`).

## 4. Turnstile

- Le front envoie `turnstileToken` ; le Worker appelle l'API de vérification Cloudflare avec `TURNSTILE_SECRET_KEY` et l'IP (`CF-Connecting-IP`).
- Interface `TurnstileVerifier` (`providers/turnstile/`) : `cloudflare.ts` (réel) et `fake.ts` (local et tests : accepte `XXXX.DUMMY.TOKEN.XXXX`, refuse `fail`). Sélection par la variable `TURNSTILE_PROVIDER` (`fake` interdit si `APP_ENV` ≠ `local`).
- Clés de test (doc 14 § 4) en local. Vraies clés : I-09. Si Cloudflare est injoignable : **échec fermé** (`turnstile_failed`).

## 5. Sessions et cookie

- Cookie **`__Host-vb_sid`** : `HttpOnly; Secure; SameSite=Lax; Path=/`, **sans** `Domain`, `Max-Age` = durée absolue restante. **Exception locale documentée :** en `APP_ENV=local` (HTTP), le cookie s'appelle `vb_sid`, sans `Secure` ni préfixe `__Host-`.
- Seul le SHA-256 du jeton est stocké (`sessions.token_hash`). Rien dans `localStorage` ni `sessionStorage` (DF-31).
- Le jeton est **régénéré** à chaque vérification OTP réussie (pas de fixation de session). Une session précédente du même navigateur n'est pas réutilisée.
- Validité d'une session : `revoked_at IS NULL` ET `now() < idle_expires_at` ET `now() < absolute_expires_at` ET utilisateur non `SUSPENDED`.
- `POST /api/auth/logout` : révoque la session (`revoked_at`, `revoked_reason='logout'`), efface le cookie (`Max-Age=0`), idempotent.
- Un compte suspendu (L8) voit ses sessions révoquées ; la révocation est immédiate car la session est vérifiée en base à chaque requête.
- Appareil : `user_agent` (tronqué à 200 car.) et `ip_hash` mémorisés pour l'audit ; pas de pistage au-delà.

## 6. Interface `SmsProvider`

```ts
interface SmsProvider {
  send(message: { to: string /* E.164 */; text: string; reference: string /* challengeId */ }): Promise<{ providerMessageId: string }>;
}
```
- Texte : `Code VinBet : 482913. Valable 5 min. Ne le partagez avec personne.` (`apps/api/src/modules/auth/sms-text.ts` : l'API n'importe pas le `fr.ts` du front ; ce n'est pas un texte d'interface).
- `providers/sms/fake.ts` : n'existe **qu'en `APP_ENV=local`** et en test ; journalise `otp.fake_sms` (le code figure dans ce log **local uniquement**, exception documentée à doc 02 § 6) et le garde dans une mémoire tampon (50 derniers) lue par `GET /api/_dev/last-otp?phone=` (doc 05). `SMS_PROVIDER=fake` hors `local` → erreur de configuration au démarrage de la requête (test).
- Implémentation réelle : à écrire quand le fournisseur est choisi (**I-08**, `SMS_PROVIDER_API_KEY`). Le L1 est complet **en local** sans elle.

## 5 bis. Mise en œuvre réelle (L1, 6/12/2026)

- Routes de test local en plus de `last-otp` : `POST /api/_dev/otp-reset` (vide `otp_challenges`) et `POST /api/_dev/auth-reset` (vide comptes, sessions, défis ; l'audit, en ajout seul, est conservé). Utilisées par l'E2E car les délais progressifs interdisent sinon deux connexions rapprochées du même numéro.
- Le jeton Turnstile du front : `VITE_TURNSTILE_MODE` (`fake` | `cloudflare`, défaut `fake` en `vite dev`, `cloudflare` au build ; le build E2E force `fake`) et `PUBLIC_TURNSTILE_SITE_KEY` (vide = clé de test Cloudflare ; vraie clé = I-09 `<a-completer>`).
- À la vérification réussie, la session présentée par le navigateur (cookie) est révoquée avec `revoked_reason='rotated'`.
- Un compte `SUSPENDED` consomme le code (défi `VERIFIED`), n'obtient aucune session et écrit `auth.login_refused` dans l'audit.

## 6 bis. Step-up OTP (livré en L5 — raffiné le 7/12/2026, à valider)

`otp_challenges.purpose` vaut `auth` (L1) ou `withdrawal` (L5). Un step-up exige une session `ACTIVE` et envoie le code **au numéro vérifié du compte** (jamais saisi). **Raffinement par rapport à la première version (« jeton à usage unique ») :** il n'y a pas de jeton intermédiaire ; le défi est **lié au joueur et à l'intention** (`user_id`, `intent_hash = sha256('withdrawal|<network>|<amount>')`, doc 04 § 2 quinquies) et le code est **vérifié dans la requête de création du retrait**, dans la même transaction que le blocage des fonds (doc 08 § 19). Un code valable pour 5 000 ne sert donc pas pour 50 000, ni pour un autre réseau, ni une seconde fois.

- Mêmes quotas que l'auth : code à 6 chiffres, validité **5 min**, **5 essais**, HMAC avec `OTP_PEPPER`, jamais de code en clair en base ni dans les logs.
- **Délais progressifs comptés séparément** par usage (`purpose`) : se connecter puis retirer dans la minute est possible ; plafond d'envois par numéro **et** par IP hachée identiques à l'auth, comptés sur l'usage `withdrawal`.
- Un nouvel envoi remplace (`SUPERSEDED`) le défi `withdrawal` précédent du même numéro. Le texte du SMS précise l'usage (« Code VinBet pour votre retrait : … ») et ne contient jamais le montant.
- Pas de Turnstile (la session suffit) ; le quota `AUTH_LIMITER` par IP s'applique.

## 7. Comptes

| `status` | Autorisé |
|---|---|
| `PENDING_PROFILE` | `GET /api/me`, `PATCH /api/me` (nom), `POST /api/auth/logout`. **Tout le reste** → `profile_incomplete` (403) |
| `ACTIVE` | tout ; le nom n'est plus modifiable par l'utilisateur (`PATCH /api/me` → `profile_already_completed`) ❓ |
| `SUSPENDED` | rien (connexion refusée, sessions révoquées) — posé par le back-office (L8) |

## 8. Critères d'acceptation (→ tests)

1. **Étant donné** un numéro `+33612345678` ou `+234…`, **quand** `otp/start`, **alors** `country_not_supported`, **aucun SMS** envoyé, **aucune ligne** `otp_challenges` créée.
2. **Étant donné** chacun des 7 pays et son `exampleNational`, **quand** `otp/start` (Turnstile OK), **alors** 200 et un SMS fictif envoyé.
3. **Étant donné** `country=BJ` et `97505050`, **alors** `phone_invalid`.
4. **Étant donné** un défi actif, **quand** 5 codes faux, **alors** le défi est `LOCKED` ; **quand** un 6ᵉ essai avec le **bon** code, **alors** `otp_locked`.
5. **Étant donné** un code expiré (+5 min 1 s), **alors** `otp_expired`. **Étant donné** un code déjà utilisé, **alors** `otp_invalid`.
6. **Étant donné** un numéro déjà servi une fois, **quand** un renvoi a lieu avant 60 s, **alors** `otp_resend_too_soon` avec `retryAfterSeconds` ≤ 60 ; à 60 s, nouveau défi (l'ancien code devient invalide).
7. **Étant donné** des envois successifs pour un même numéro, **alors** les attentes imposées sont 60 s, 2 min, 5 min, 15 min, puis 1 h (et 1 h ensuite) ; les 24 h écoulées, le compteur retombe à 0.
7 bis. **Étant donné** 10 envois en 1 h depuis une IP (numéros différents), **alors** le 11ᵉ exige 1 min d'attente depuis le dernier envoi de l'IP, le suivant 2 min, puis 5 min, 15 min, 1 h ; une autre IP n'est pas affectée. *(Précision du 6/12/2026 : « 10 envois sans délai » = les 10 premiers ; la formule `D[min(m−10,4)]` du § 2 est l'algorithme de référence.)*
8. **Étant donné** un nouveau numéro, **quand** verify OK, **alors** compte `PENDING_PROFILE`, cookie posé (`HttpOnly`, `SameSite=Lax`, et `__Host-`/`Secure` hors local) ; **le même numéro** ensuite → même `user.id`, aucun doublon.
9. **Étant donné** deux `verify` concurrents du même nouveau numéro, **alors** un seul `users` créé.
10. **Étant donné** un `PENDING_PROFILE`, **quand** il appelle toute route hors `me`/`logout`, **alors** `profile_incomplete`.
11. **Étant donné** `PATCH /api/me` avec `"  Awa "` / `"Traoré"`, **alors** nom normalisé, `ACTIVE`. Avec un chiffre ou 61 caractères → `validation_failed`.
12. **Étant donné** une session inactive depuis 7 j + 1 s, ou âgée de 30 j + 1 s, **alors** `unauthenticated`. Une activité à J+6 prolonge l'inactivité mais jamais au-delà de J+30.
13. **Étant donné** un logout, **alors** l'ancien cookie ne donne plus accès (401) ; le rejouer est sans effet.
14. **Étant donné** un numéro inexistant et un numéro existant, **quand** `otp/start`, **alors** réponses de **même forme** (pas d'énumération).
15. **Étant donné** `APP_ENV=staging` ou `production`, **alors** `/api/_dev/last-otp` → 404 et `SMS_PROVIDER=fake` est refusé.
16. **E2E :** inscription complète → déconnexion → reconnexion avec le même numéro ; sans Turnstile valide, pas de SMS.

## 9. Interdits

- Ne jamais stocker un code OTP, un jeton de session ou une IP en clair ; ne jamais les journaliser (sauf le code dans le **faux** SMS local).
- Ne jamais envoyer un SMS avant : validation du pays, du numéro et de Turnstile, et contrôle des quotas.
- Ne jamais révéler si un numéro a un compte ; ne jamais distinguer « défi inconnu » de « code faux ».
- Ne jamais utiliser de JWT, ni `localStorage`, pour la session ; ne jamais réutiliser un jeton de session après connexion.
- Ne jamais comparer un code ou un hash avec `===` ; ne jamais créer de session pour un compte `SUSPENDED`.
- Ne jamais rédiger de contenu juridique (CGU, mentions) : emplacement seulement (doc 15).
