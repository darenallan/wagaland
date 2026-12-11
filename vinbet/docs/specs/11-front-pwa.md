# 11 — Front PWA

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** · **Lot :** L2 (validé) · **L3 : § 2 ter et critères 9 à 14 validés et livrés le 7/12/2026** (complété lot par lot) · **L4 : § 2 quater et critères 15 à 24 — validés le 7/12/2026** · **L7 : § 2 septies et critères 30 à 38 — ⏳ soumis le 11/12/2026, en attente de validation** · **Prérequis :** docs 01 (DF-12, DF-32, DF-34), 02 § 7, 05 § 3 bis, 06 § 1, `docs/brand/` (02, 07, 09).
> **Principe :** SPA SvelteKit statique servie par le Worker. Mobile d'abord (Pixel 7, 412 px), réseaux lents, **aucun texte ni couleur en dur**.

## 1. Routes et navigation

| Route | Écran | Accès | Lot |
|---|---|---|---|
| `/connexion` | Numéro → code OTP | anonyme | L1 |
| `/bienvenue` | Prénom et nom | `PENDING_PROFILE` | L1 |
| `/` | Accueil : en-tête (« Bonjour {prénom} », lien **Portefeuille** dès L3, Se déconnecter) + **catalogue des jeux** | `ACTIVE` | L1, L2 |
| `/jeux/[slug]` | Page d'un jeu | `ACTIVE` | L2 |
| `/portefeuille` | Solde et historique | `ACTIVE` | L3 |
| `/caisse/depot` | Caisse → Dépôt : montant, réseau, (code), paiement (surface claire, DF-34) | `ACTIVE` | L4 |
| `/caisse/depot/[id]` | Suivi d'un dépôt (attente, résultat) ; **c'est aussi l'URL de retour** après une redirection SasPay | `ACTIVE` | L4 |
| `/caisse/retrait` | Caisse → Retrait | `ACTIVE` | L5 |
| `/caisse/retrait/[id]` | Suivi d'un retrait | `ACTIVE` | L5 |
| `/jeux/envol` | Écran d'Envol (moteur `crash` de `/jeux/[slug]`) | `ACTIVE` | L6 |
| `/verifier` | Vérifier une partie (manche terminée, calcul dans le navigateur) | public | L6 |

Garde de navigation unique dans `+layout.svelte` (`lib/auth/guard.ts`, doc 06 § 1) : aucune page protégée n'est rendue tant que la session n'est pas connue. Une route inconnue affiche la page « introuvable » (`+error.svelte`) avec un lien vers `/`.

## 2. Écrans du lot L2

### Accueil `/` — catalogue
- Données : `GET /api/games` (doc 05 § 3 bis). **Aucun nom de jeu dans le code** : tout vient de la base.
- Grille de **cartes** : 2 colonnes (< 640 px), 3 (≥ 640 px), 4 (≥ 1024 px). L'ordre est celui de l'API.
- **Carte de jeu** (brand 02) : lien `<a href="/jeux/{slug}">` couvrant toute la carte ; surface `--vb-surface`, bordure `--vb-border`, rayon 12 ; vignette **4:3** en haut ; nom puis phrase de présentation (`tagline`, 2 lignes max, coupée proprement) ; en bas, selon `status` :
  - `coming_soon` → badge « Bientôt » (contour, fond transparent) ;
  - `maintenance` → badge « En maintenance » ;
  - `live` → libellé « Jouer » (visible en permanence sur tactile).
  Survol et focus : bordure `--vb-text`. Un seul niveau d'élévation.
- **Vignette** : `thumbnailPath` s'il existe (`<img loading="lazy" decoding="async" alt="">`, décorative car le nom est juste dessous) ; sinon **vignette provisoire générée** : bloc 4:3 en `--vb-border` avec l'initiale du nom en grand (`--vb-text`), `aria-hidden`.
- États : **chargement** (4 cartes « squelette » sans animation si `prefers-reduced-motion`) · **vide** (« Aucun jeu pour le moment. ») · **erreur** (message de l'erreur + bouton « Réessayer », focus déplacé sur le message).

### Page jeu `/jeux/[slug]`
- Données : `GET /api/games/:slug`. Titre = nom du jeu ; fil de retour « ← Tous les jeux ».
- **Résolution du contenu** (`lib/engines/index.ts`) : une table `engine_type → () => import(...)`. En L2 la table est **vide** (aucun moteur). Règles :
  1. `status = live` **et** moteur connu → charger le moteur par `import()` dynamique (chargement paresseux, jamais dans le bundle d'accueil) ;
  2. `status = live` **sans** moteur connu, ou `coming_soon` → bloc **« Bientôt disponible »** ;
  3. `maintenance` → bloc **« En maintenance, revenez bientôt »** ;
  4. 404 de l'API → page « Jeu introuvable » ; erreur réseau → message + « Réessayer ».
- Un `engine_type` **inconnu ne casse jamais la page** (cas 2) ; un moteur dont l'`import()` échoue → message d'erreur générique avec « Réessayer » (pas de `console`).

### Mémoire et cache côté client
- Le catalogue est lu via le cache HTTP du navigateur (`Cache-Control: public, max-age=30` + `ETag`). Le client API accepte une option `cache` par appel : `default` **uniquement** pour `GET /api/games*`, `no-store` partout ailleurs (DF-32). Aucun stockage dans `localStorage`/`sessionStorage`.

## 2 ter. Écran du lot L3 — validé et livré

### Portefeuille `/portefeuille`
- Données : `GET /api/wallet` et `GET /api/wallet/transactions` (doc 05 § 3 ter), chargées **en parallèle** à chaque visite. Aucun stockage : le solde vit uniquement dans l'état du composant (DF-32), il disparaît à la déconnexion et à la navigation. Client API en `no-store` (défaut).
- **Bloc solde** (surface `--vb-surface`, bordure `--vb-border`, rayon 12) : libellé « Solde disponible » puis le montant en grand (`formatXof`, ex. `12 500 FCFA`). Si `onHold > 0` : ligne « En cours de retrait : 3 000 FCFA ». Bouton secondaire **« Actualiser »** (recharge solde et première page ; pas de rafraîchissement automatique en L3). Le bloc est une région `aria-live="polite"` : une mise à jour est annoncée.
- **Historique** : liste `<ul>` du plus récent au plus ancien ; chaque ligne = libellé du type (ci-dessous), date et heure locales (`Intl`, `fr-FR`, ex. `06/12/2026 18:02`), montant **signé** (`+5 000 FCFA` / `−1 000 FCFA`, vrai signe moins U+2212 via `formatSignedXof`) et « Solde : 12 500 FCFA ». Le signe est dans le **texte** (jamais la couleur seule) ; la ligne a un libellé complet pour lecteur d'écran (« Dépôt, plus 5 000 FCFA, 06/12/2026 18:02, solde 12 500 FCFA »).
- **Pagination** : bouton **« Voir plus »** sous la liste tant que `nextCursor` existe (pas de défilement infini) ; pendant le chargement, le bouton est désactivé et annonce « Chargement… ». Une erreur sur « Voir plus » s'affiche **sous la liste**, sans effacer ce qui est déjà chargé, avec « Réessayer ».
- **Types** (`lib/i18n/fr.ts`, `portefeuille.kind.*`) : `deposit` « Dépôt » · `withdrawal_hold` « Retrait demandé » · `withdrawal_release` « Retrait remboursé » · `bet_stake` « Mise » · `bet_win` « Gain » · `bet_refund` « Mise remboursée » · `adjustment` « Ajustement » · tout autre → « Opération ».
- **États** : chargement (squelette sans animation si `prefers-reduced-motion`) · **historique vide** « Aucune opération pour le moment. » (le solde, lui, s'affiche : `0 FCFA`) · **erreur** (message de l'API + « Réessayer », focus sur le message ; si seul l'historique échoue, le solde reste affiché) · **401** → retour à `/connexion` par la garde.
- **Aucun bouton de dépôt ou de retrait en L3** (la caisse arrive en L4 et L5) : pas de lien mort. Un seul `h1` « Portefeuille » ; lien « ← Retour » vers `/`.
- Accueil : un lien « Portefeuille » dans l'en-tête, **sans** solde (aucun appel supplémentaire sur l'accueil).

## 2 quater. Écrans du lot L4 — Caisse → Dépôt (validé)

Surface **claire** (DF-34), mobile d'abord. Données : doc 05 § 3 quater. **Aucun stockage** (pas de `localStorage`) : l'identifiant du dépôt est dans l'URL, tout le reste se relit de l'API. Un seul `h1` par écran, lien « ← Retour ».

### Dépôt `/caisse/depot`
1. **Chargement** de `GET /api/deposit/options` ; erreur → `StatePanel` + « Réessayer ». À l'ouverture, **une** `Idempotency-Key` (UUID) est générée et conservée **en mémoire** ; elle est renouvelée après tout dépôt terminé ou toute modification de montant/réseau suivie d'un nouvel envoi réussi.
2. **Montant** : champ numérique (`inputmode="numeric"`, chiffres seulement, espaces tolérés à la saisie), aide « De 2 000 à 1 000 000 FCFA » (valeurs de `min`/`max` de l'API, jamais en dur) ; **raccourcis** 2 000 · 5 000 · 10 000 · 25 000 · 50 000 (filtrés par la plage du réseau choisi). Un montant hors plage du réseau (ex. 500 000 pour Orange CI) affiche l'erreur **sous le champ**, `aria-describedby`, sans appel réseau.
3. **Réseau** : un groupe de **boutons radio** (nom de l'opérateur, jamais déduit du numéro) listant `networks` ; aucun préselectionné si plusieurs ; un seul réseau (Niger) est présélectionné. Sous la liste, pour le Niger : « Seuls les comptes Airtel Money sont pris en charge au Niger pour le moment. » (`fr.ts`, déclenché par `notice = "airtel_only"`).
4. **Numéro à débiter** : champ téléphone **pré-rempli** avec le numéro du compte, **modifiable**, même composant et mêmes règles de saisie que `/connexion` (indicatif du pays du compte, `phoneHint`, doc 03) ; erreurs `phone_invalid` / `phone_not_mobile` affichées sous le champ. Libellé : « Numéro Mobile Money à débiter ».
5. **Code de pré-paiement** (réseau `otp = before_payment`, Orange BF/CI) : bloc explicatif **avant** le bouton, avec `otpInstructions` (texte brut, jamais `{@html}`), puis champ « Code de paiement » (`inputmode="numeric"`, `autocomplete="one-time-code"`, 4 à 8 chiffres). Le code n'est jamais conservé : le champ est vidé après envoi, succès ou échec.
6. **Frais** : pas d'estimation chez nous (doc 08 § 2) : la ligne « Vous recevrez {montant} FCFA. Des frais de l'opérateur peuvent s'ajouter, ils sont affichés avant la validation du paiement. » reste visible sous le bouton.
7. **Bouton « Payer {montant} FCFA »** (désactivé tant que le formulaire est invalide ou en cours d'envoi, `aria-busy`) → `POST /api/deposits`, puis navigation vers `/caisse/depot/{id}` (`replace`, pour que « Retour » ne rejoue pas le formulaire).
8. **Repli** (`checkoutFallback`) : si la liste est vide ou `degraded`, bouton secondaire « Payer sur la page sécurisée » (sans réseau ni code) → même route, sans `network`. Message d'état « Certains moyens de paiement sont momentanément indisponibles. » si `degraded`.
9. Erreurs d'API : le `message` du catalogue sous le formulaire (`role="alert"`, focus), jamais un détail technique ; `409 too_many_open_deposits` ajoute un lien « Voir mes dépôts en attente » seulement s'il existe un id connu (sinon texte seul).

### Suivi `/caisse/depot/[id]`
Chargé par `GET /api/deposits/:id` ; 404 → « Dépôt introuvable » + retour. Selon `status` et `nextAction` :

| Situation | Affichage |
|---|---|
| `PENDING` + `nextAction = redirect` | Titre « Terminez votre paiement », bouton **« Continuer vers le paiement »** (lien `https:` en `rel="noopener noreferrer"`, ouverture dans le même onglet ; **jamais** de redirection automatique sans geste, pour éviter l'ouverture bloquée et les pertes de contexte). Après le paiement, SasPay ramène sur cette même page. |
| `PENDING` + `nextAction = confirm_otp` | Titre « Confirmez avec le code reçu par SMS », champ code (4 à 8 chiffres) + bouton « Confirmer » → `POST …/confirm-otp` ; erreur `422` : « Code incorrect ou expiré. » ; `409 otp_attempts_exceeded` : message et lien « Faire un nouveau dépôt ». |
| `PENDING` + `wait` | Titre « Validez le paiement sur votre téléphone », consigne « Une demande vient d'être envoyée au {`phoneMasked` de l'API}. Validez-la avec votre code secret. » ; indicateur d'attente (`role="status"`, fixe si `prefers-reduced-motion`) ; bouton secondaire **« J'ai payé, vérifier »** (→ `refresh`). |
| `CREDITED` | « Dépôt confirmé : +{montant} FCFA », « Frais payés : {fee} FCFA » si `fee > 0`, « Nouveau solde » **relu** par `GET /api/wallet` (jamais calculé), boutons « Voir le portefeuille » et « Jouer ». |
| `FAILED` | « Le paiement n'a pas abouti. Aucun montant n'a été crédité. » + bouton « Réessayer » (→ `/caisse/depot`, nouvelle clé). Aucune cause détaillée (pas de distinction solde/refus). |
| `EXPIRED` | « Nous n'avons pas reçu votre paiement. S'il a été débité, il sera crédité automatiquement dans les prochaines heures. » + « Faire un nouveau dépôt ». |
| `REVIEW` | « Votre dépôt est en cours de vérification. Contactez le support si votre solde n'évolue pas. » (aucun détail). |

- **Interrogation** : `GET` toutes les **3 s** pendant les 2 premières minutes, puis toutes les **10 s** ; `POST …/refresh` **toutes les 15 s** tant que `PENDING` (la première fois après 15 s, jamais en parallèle d'un `GET`). On arrête à l'état final, à la navigation ou quand l'onglet est caché (`visibilitychange`, reprise immédiate au retour). Après **10 minutes** d'attente, texte « Toujours en attente. Vous pouvez quitter cette page : votre solde sera crédité automatiquement. » (l'interrogation continue à 30 s). Les erreurs réseau n'interrompent pas l'interrogation et n'affichent pas d'erreur tant qu'un état valide est connu (bandeau « Connexion instable » discret).
- **Retour de SasPay** : l'utilisateur revient sur cette URL avec sa session (cookie `SameSite=Lax`, navigation de premier niveau). Sans session valide, la garde renvoie vers `/connexion` puis revient sur la page (paramètre `redirect` interne validé : chemin relatif commençant par `/caisse/depot/`, jamais d'URL externe).
- Changement d'état annoncé au lecteur d'écran (`aria-live="polite"`), focus déplacé sur le titre de l'état.

### Points d'entrée
- `/portefeuille` : bouton principal **« Déposer »** (remplace l'absence de bouton de L3) → `/caisse/depot`. « Retirer » (L5, § 2 quinquies) est à côté.
- Si le solde vient d'un dépôt crédité, le portefeuille l'affiche déjà (doc 11 § 2 ter) : aucune notification particulière.

## 2 quinquies. Écrans du lot L5 — Caisse → Retrait (validé)

Surface **claire**, mobile d'abord, mêmes règles que le dépôt (§ 2 quater) : aucun stockage, un `h1` par écran, « ← Retour ». Données : doc 05 § 3 quinquies.

### Retrait `/caisse/retrait`
1. **Chargement** de `GET /api/withdrawal/options` (+ `GET /api/withdrawals` pour « Mes retraits ») ; `paused` → message « Les retraits sont momentanément suspendus. » et formulaire désactivé.
2. **Bénéficiaire** (non modifiable, texte, pas un champ) : « Vous recevrez l'argent sur {`beneficiaryMasked`} — le numéro de votre compte. » Aucune saisie de numéro.
3. **Montant** : même composant `AmountField` que le dépôt, plage = celle du réseau choisi, **plafonnée au solde disponible** (« Disponible : 12 500 FCFA ») ; raccourcis 2 000 · 5 000 · 10 000 · 25 000 · tout le solde (« Tout retirer » si dans la plage).
4. **Réseau** : boutons radio comme le dépôt (nom de l'opérateur, jamais déduit du numéro) ; Niger présélectionné (un seul).
5. **Frais** : ligne « Frais estimés : environ {x} FCFA — vous recevrez environ {montant − x} FCFA. Le montant exact est confirmé après l'envoi. » (calculée depuis `feeEstimate`, libellé « environ » obligatoire ; ligne absente si `feeEstimate` est `null`).
6. **Étape 1 — « Recevoir le code »** (valide le formulaire, appelle `POST /api/withdrawals/otp`) → affiche « Un code vient d'être envoyé au {`beneficiaryMasked`}. », champ « Code de confirmation » (`inputmode="numeric"`, `autocomplete="one-time-code"`, 6 chiffres), compte à rebours de renvoi (`resendAvailableAt`), lien « Modifier le montant » (qui annule l'étape et invalide le code). Modifier le montant ou le réseau **remet à l'étape 1**.
7. **Étape 2 — « Retirer {montant} FCFA »** → `POST /api/withdrawals` (`Idempotency-Key` en mémoire, renouvelée après un envoi réussi) puis navigation `replace` vers `/caisse/retrait/{id}`. Le code n'est jamais conservé : champ vidé après envoi, succès ou échec.
8. **Erreurs** : message du catalogue sous le formulaire (`role="alert"`, focus) ; `otp_invalid` affiche les essais restants ; `otp_locked`/`otp_expired` ramènent à l'étape 1 ; `insufficient_funds` rafraîchit le solde affiché.
9. **« Mes retraits »** : liste des 20 derniers (date, montant, réseau, libellé de `phase`) avec lien vers le suivi.

### Suivi `/caisse/retrait/[id]`
Chargé par `GET /api/withdrawals/:id` ; 404 → « Retrait introuvable ». Selon `phase` :

| `phase` | Affichage |
|---|---|
| `awaiting_approval` | Titre « Retrait en cours de vérification », « Nous vérifions votre demande de {montant} FCFA. Cela peut prendre quelques heures. L'argent est mis de côté sur votre compte. » + bouton **« Annuler ce retrait »** (confirmation) → `POST …/cancel`. |
| `sending` | Titre « Envoi en cours », « {montant} FCFA sont en cours d'envoi vers {`beneficiaryMasked`}. », indicateur d'attente (`role="status"`, fixe si `prefers-reduced-motion`). Aucun bouton d'annulation. |
| `paid` | « Retrait envoyé : {net} FCFA reçus sur {`beneficiaryMasked`} », « Frais : {fee} FCFA » si `fee > 0`, « Nouveau solde » **relu** par `GET /api/wallet`, bouton « Voir le portefeuille ». |
| `returned` | « Ce retrait n'a pas abouti. Vos {montant} FCFA ont été remis sur votre solde. » + « Faire un nouveau retrait ». Aucune cause détaillée. |
| `review` | « Votre retrait est en cours de vérification. Contactez le support si votre solde n'évolue pas. » (texte fixe) |

- **Interrogation** : `GET` toutes les **5 s** pendant 2 minutes, puis toutes les **30 s**, tant que `phase` ∈ {`awaiting_approval`, `sending`} ; arrêt aux états finaux, à la navigation ou onglet caché. Aucune route `refresh` (aucun appel du joueur au relais) : le serveur règle par webhook et cron.
- Changement de phase annoncé (`aria-live="polite"`), focus sur le titre.

### Points d'entrée
- `/portefeuille` : bouton **« Retirer »** (à côté de « Déposer ») → `/caisse/retrait` ; la ligne « En cours de retrait : … » existe déjà (doc 11 § 2 ter). Sans solde (0), le bouton reste visible et l'écran explique « Aucun montant disponible ».
- Les libellés `withdrawal_hold` « Retrait demandé » / `withdrawal_release` « Retrait remboursé » de l'historique existent déjà (L3).

### Constaté à l'implémentation (L5)
- Statut : **livré le 7/12/2026** (E2E `retrait.spec.ts`). Raccourcis de montant : 2 000 · 5 000 · 10 000 · 25 000 (filtrés par la plage) et « Tout retirer » (solde disponible, dans la plage).
- `AmountField` accepte des raccourcis propres à l'écran et un raccourci « tout le solde » ; `NetworkPicker` accepte tout `{ code, name }`. Le composant `WithdrawalStatus.svelte` porte les textes du suivi ; `lib/withdrawal/{fee,polling}.ts` : estimation « environ » (entiers, arrondi au franc supérieur) et cadence 5 s puis 30 s.
- Phase `returned` : le suivi n'affiche pas de solde (le portefeuille le donne). Phase `paid` : le solde est **relu** (`GET /api/wallet`).
- Annulation : un clic ouvre une confirmation (« Oui, j'annule » / « Non, je le garde ») ; un `withdrawal_not_cancellable` relit l'état réel.
- Aucun bénéficiaire n'est envoyé ni saisi ; le code de confirmation est vidé dès l'envoi (succès ou échec), et un défi `otp_locked`/`otp_expired` ramène à l'étape 1.

## 2 sexies. Écrans du lot L6 — Envol et « Vérifier une partie » (validé)

Surface **sombre** du catalogue (jeu), mobile d'abord. Règles : doc 09, 10/envol. Aucun texte, nom de jeu ni valeur de règle en dur : limites, RTP, plafonds et durées viennent du message `hello` (WebSocket) et de `games` ; textes dans `fr.ts`.

### Moteur `crash` (chargé par `import()` quand `status = live`, doc 11 § 2 « Page jeu »)
Composant `lib/engines/crash/Crash.svelte` : connexion WebSocket (`/api/games/<slug>/ws`), reconnexion 1, 2, 4, 8 puis 15 s, état affiché **uniquement** d'après les messages du serveur ; la courbe se dessine à partir de `startedAt` (heure serveur, décalage mesuré par `hello`/`ping`) et de `rateMicro`.

| État | Affichage |
|---|---|
| Connexion | « Connexion à la salle… » (`role="status"`) ; échec → message + « Réessayer » |
| Mises ouvertes | compte à rebours ; champ **Mise** (raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise, filtrés par `limits`), **Encaissement automatique** facultatif (champ `×`), bouton « Miser {montant} » ; avertissement « Si vous quittez la page, votre pari reste en jeu » ; nombre de paris et mise totale de la manche |
| Pari placé | « Pari accepté : {mise} », attente du départ ; mise modifiable **non** |
| En vol | multiplicateur géant ; sans pari : « Vous ne jouez pas cette manche » ; avec pari : bouton plein écran « Encaisser ×{x} · {gain} FCFA » (Espace/Entrée au clavier), gain recalculé à l'affichage seulement |
| Encaissé | « Encaissé à ×{m} : +{gain} FCFA » (valeur **du serveur**, `cashed_out`) puis solde **relu** par `GET /api/wallet` |
| Envolé | « Envolé à ×{M} » ; si pari perdu : « Perdu : −{mise} FCFA » ; lien « Vérifier cette manche » → `/verifier?round=<id>` |
| Reconnexion | bandeau « Connexion perdue, reconnexion… — votre pari reste actif » ; encaissement manuel désactivé tant que hors ligne |
| Maintenance | « Jeu en maintenance » (la manche en cours se termine) |

Historique : 20 pastilles de résultats (couleur **et** valeur, jamais la couleur seule). Accessibilité : `aria-live="polite"` pour les **changements de phase** et les résultats (jamais à chaque valeur) ; focus sur le titre de l'état ; cibles ≥ 44 px ; `prefers-reduced-motion` : nombre seul, sans animation ; contrastes vérifiés dans les deux thèmes ; aucun son. Le joueur ne voit **aucun** résultat à l'avance.

### `/verifier`
Public (sans session) : paramètre `round` facultatif (UUID validé) ; saisie ou récupération (`GET /api/games/<slug>/rounds/<id>`) de `commitment`, `serverSeed`, `nonce` ; le **navigateur** recalcule (`packages/shared`, WebCrypto) l'engagement et `M100` et affiche « Engagement conforme » / « Résultat conforme » ou la différence. Liste des 20 dernières manches avec lien. Aucun cookie requis, aucune donnée de joueur.

Points d'entrée : la page du jeu (lien « Vérifier ») et le pied de la fiche du jeu.

## 2 septies. Écrans du lot L7 — jeux instantanés (⏳ soumis le 11/12/2026)

Surface **sombre** du catalogue, mobile d'abord (Pixel 7, 412 px ; grille de 5 colonnes lisible dès 360 px). Règles : doc 09 § 14 et fiches `10-jeux/<slug>.md`. **Aucun nom de jeu, texte, valeur de règle, table de gains ni couleur en dur** : limites, multiplicateurs, segments, choix de pièges et durées viennent de `GET /api/games/:slug/rules` ; textes dans `fr.ts` (`jeu.*`, `equite.*`) ; couleurs `--vb-*`. Le front **n'a aucun générateur aléatoire utilisé pour un résultat** (les tours supplémentaires de la roue et le décor d'animation sont décoratifs).

### Moteurs (chargés par `import()` quand `status = live`, table `lib/engines/index.ts`)
`coinflip` → `engines/coinflip/Coinflip.svelte` · `dice` → `engines/dice/Dice.svelte` · `wheel` → `engines/wheel/Wheel.svelte` · `mines` → `engines/mines/Mines.svelte`. Composants **communs** (`engines/instant/`) : `BetForm.svelte` (mise, raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise **filtrés par `limits`**, bouton principal, erreur sous le champ, aucune requête hors bornes), `FairnessPanel.svelte` (« Équité » : engagement, graine client modifiable, lien « Vérifier mes parties », bouton « Changer de graine » avec explication), `ResultBanner.svelte` (gagné / perdu / mise rendue, **libellé calculé du signe de `payout − stake`**), `RecentBets.svelte` (10 derniers résultats, texte **et** pastille). Une requête `POST …/bets` par clic : le bouton est désactivé pendant l'appel (double clic = une seule requête, même `Idempotency-Key`, qui n'est pas persistée).

### Déroulé commun (jeux à règlement immédiat : Pile ou Face, Dés Duel, La Roue)
| État | Affichage |
|---|---|
| Chargement | « Chargement du jeu… » (`role="status"`) ; `rules` en échec → message + « Réessayer » |
| Prêt | formulaire de mise (+ côté pour Pile ou Face), règles courtes lues de `rules`, panneau « Équité » replié |
| Envoi | bouton désactivé « Lancement… » ; **aucune animation avant la réponse** |
| Animation | pièce **1,2 s** · dés **1,5 s** · roue **4 s** ; bouton « Passer » (Échap) ; `prefers-reduced-motion` : **aucun mouvement**, résultat immédiat (roue : secteur mis en évidence) |
| Résultat | bandeau annoncé en `aria-live="polite"` ; **le solde n'est relu (`GET /api/wallet`) qu'à la fin de l'animation** ; bouton « Rejouer · {dernière mise} » (nouvelle action explicite, jamais automatique) |
| Erreur | message du catalogue (`insufficient_funds` → lien « Déposer » vers `/caisse/depot`) ; réponse perdue → relire `GET …/bets` avant de proposer de rejouer |
| Indisponible | « Jeu momentanément indisponible » (`game_unavailable`) |

### Chasse au trésor (état ouvert)
Avant la partie : choix des pièges (radios issues de `rules.mineChoices`, défaut `defaultMines`), mise, tableau « Gains par case » (replié), bouton « Commencer · {mise} ». Pendant : grille 5 × 5 de boutons ≥ 48 px, chacun `aria-label` « Case N sur 25, non révélée / trésor » ; affichage du multiplicateur actuel, du gain actuel et du prochain palier **tels que renvoyés** ; bouton « Encaisser {gain} FCFA » (désactivé tant que `canCashOut = false`) ; texte « Si vous quittez la page, votre partie reste ouverte {durée lue de `openTtlMs`} puis est encaissée automatiquement ». Au chargement : `GET …/bets/open` rétablit la grille (aucune donnée de partie en `localStorage`/`sessionStorage`). Fin : disposition complète (icône **et** libellé « Piège » / « Trésor ») ; annonce `aria-live="polite"` à chaque case et à la fin. Une action en cours désactive la grille (pas de double révélation) ; une réponse perdue relit `GET …/bets/open`.

### `/verifier` — onglet « Mes parties » (session requise pour cet onglet seulement)
Public pour Envol (inchangé). Nouvel onglet : liste des paris terminés du joueur (`GET /api/games/:slug/bets`), pour chaque pari dont la paire est `REVEALED` : le **navigateur** recalcule (`packages/shared/src/games/*`, WebCrypto, même code que le Worker) l'engagement, puis le résultat depuis (graine serveur, graine client du pari, nonce, jeu, paramètres, **config du pari**) et affiche « Engagement conforme / Résultat conforme » ou la différence. Saisie manuelle (graine serveur, graine client, nonce, jeu) pour un visiteur ou une vérification externe. Pour une paire encore active : « Changez de graine pour pouvoir vérifier ces parties » + bouton (avec avertissement : c'est définitif pour la paire).

### Accessibilité et surface
Cibles ≥ 44 px ; un seul `h1` par écran, focus sur le titre à chaque changement d'état ; contrastes vérifiés dans les deux thèmes ; couleur **jamais seule** (côté, dés, multiplicateur, piège/trésor ont toujours un libellé) ; annonces d'état seulement (jamais à chaque image d'animation) ; aucun son ; aucun texte juridique (emplacement `<LegalNotice />`). Garde réseau : `lib/api/client.ts` n'autorise `cache: 'default'` que pour `GET /api/games` et `GET /api/games/:slug` (**correspondance exacte** : `/rules`, `/bets*` et `/api/seeds*` sont toujours `no-store`).

## 3. Composants (`apps/web/src/lib/components/`)

| Composant | Rôle |
|---|---|
| `GameCard.svelte` | Carte du § 2 (props : un `Game`) |
| `GameThumb.svelte` | Vignette réelle ou provisoire |
| `Badge.svelte` | Pastille « Bientôt » / « En maintenance » |
| `StatePanel.svelte` | Chargement, vide, erreur (`role="status"` / `role="alert"`) |
| `BalanceCard.svelte` *(L3)* | Bloc solde (props : `Wallet`) |
| `TransactionList.svelte` *(L3)* | Liste d'opérations (props : `WalletTransaction[]`) |
| `NetworkPicker.svelte` *(L4)* | Groupe radio des réseaux (props : `networks`, `value`) |
| `AmountField.svelte` *(L4)* | Montant, raccourcis, erreur de plage (props : `min`, `max`, `value`) |
| `DepositStatus.svelte` *(L4)* | Un état du suivi (props : `Deposit`, callbacks `onRefresh`, `onConfirmOtp`) |
| `WithdrawalStatus.svelte` *(L5)* | Un état du suivi d'un retrait (props : `Withdrawal`, `wallet`, `onCancel`) |
| `Turnstile.svelte`, `LegalNotice.svelte` | Déjà livrés (L1) |

Les composants ne contiennent **aucun** texte en dur (tout vient de `lib/i18n/fr.ts`) ni couleur (variables `--vb-*` des deux thèmes).

## 4. Thèmes et surfaces

- Deux thèmes, **encre** et **indigo**, répartis **50/50 pour tous** côté serveur (cookie `vb_theme`, DF-34) ; `?vb_theme=` force un thème pour la QA. Tokens dans `themes/` (synchronisés vers `static/themes/`).
- **Surface claire** (`surface-light.css`) réservée à la caisse et au légal ; le catalogue est sur la surface sombre.
- Les deux thèmes doivent satisfaire les contrastes du § 7 : tout écran est vérifié **dans les deux**.

## 5. Manifeste et Service Worker (livrés en L9, règles fixées ici)

| Route | Stratégie |
|---|---|
| `/_app/immutable/*`, `/icons/*`, `/themes/*` | CacheFirst (fichiers fingerprintés ou stables) |
| Navigations HTML | NetworkFirst, repli sur la **page hors ligne** (statique, sans donnée) |
| `GET /api/games`, `GET /api/games/:slug` | StaleWhileRevalidate, ancienneté max **60 s** |
| **Tout autre `/api/*`** | **NetworkOnly** (DF-32) : jamais de cache |
| Cookies et en-têtes `Set-Cookie` | jamais lus ni réécrits par le Service Worker |

Test L9 : aucune réponse `/api/*` hors catalogue n'est présente dans les caches du Service Worker.

## 6. Performance

- **Budget** (doc 17, L9) : ≤ **150 Ko de JS gzip** au premier chargement ; LCP < 2,5 s en « Fast 3G ». Dès L2 : le moteur d'un jeu est **toujours** chargé en `import()` dynamique ; pas de bibliothèque de composants ; polices système (aucune police web) ; images lazy.
- Mesure en CI à partir de L9 ; en L2, la taille du build est relevée dans le compte rendu de fin de lot.

## 7. Accessibilité (WCAG 2.1 AA)

- Contrastes : texte ≥ 4,5 : 1, composants et bords de champs ≥ 3 : 1, dans **les deux thèmes** (tokens validés par `docs/brand/`).
- **Clavier** : tout est atteignable et actionnable ; ordre logique ; anneau de focus visible (`:focus-visible`, token `--vb-focus`) ; le focus est déplacé à chaque changement d'étape ou d'erreur.
- **Cibles tactiles** ≥ 44 × 44 px (les boutons font 48 px) ; une carte entière est une cible.
- Sémantique : un seul `h1` par écran ; la grille est une liste (`<ul>`) de cartes ; badges lisibles au lecteur d'écran (pas d'information portée par la couleur seule) ; `lang="fr"`.
- `prefers-reduced-motion` : aucune animation non essentielle.

## 8. Textes d'interface

Tout le texte visible est dans `lib/i18n/fr.ts`, regroupé par écran (`catalogue.*`, `jeu.*`…). Les messages d'erreur d'API viennent du catalogue d'erreurs (champ `message`). **Aucun texte juridique** : seulement l'emplacement `<LegalNotice />` (DF-04, doc 15).

## 9. Critères d'acceptation (→ tests)

1. **Étant donné** un compte `ACTIVE` et la base seedée, **quand** il ouvre `/`, **alors** 5 cartes dans l'ordre de la base, chacune avec son nom, sa phrase et le badge « Bientôt ».
2. **Étant donné** un `UPDATE` du nom, de `sort_order` ou du `status` d'un jeu, **quand** la page est ouverte après expiration du cache (≤ 30 s, cache HTTP du navigateur : un simple rechargement ne revalide pas les sous-ressources), **alors** le changement est visible **sans redéploiement** ; un jeu passé `hidden` disparaît.
3. **Étant donné** un jeu en `engine_type = 'bingo'` (inconnu), **alors** la carte s'affiche et `/jeux/<slug>` montre « Bientôt disponible », sans erreur de console.
4. **Étant donné** `/jeux/inconnu`, **alors** « Jeu introuvable » avec retour au catalogue.
5. **Étant donné** une API en erreur, **alors** message + « Réessayer » ; au clic, la requête est rejouée.
6. **Étant donné** le code source du front, **alors** aucun nom de jeu n'y figure (test : `Envol`, `Dés Duel`, `La Roue`, `Pile ou Face`, `Chasse au trésor` absents de `apps/web/src`, hors tests).
7. **Étant donné** chaque écran du lot, **alors** aucune violation CSP ni erreur de console ; navigation au clavier complète ; contrastes conformes dans les deux thèmes (vérification manuelle consignée + test E2E de focus).
8. **Étant donné** le bundle de l'accueil, **alors** aucun code de moteur de jeu n'y est inclus (les moteurs sont des chunks séparés).

9. *(L3)* **Étant donné** un utilisateur neuf, **quand** il ouvre `/portefeuille`, **alors** « 0 FCFA », « Aucune opération pour le moment. » et aucun bouton de caisse.
10. *(L3)* **Étant donné** un dépôt de 5 000 et une mise de 1 000 postés en base, **alors** « Solde disponible 4 000 FCFA », deux lignes (`−1 000 FCFA` « Mise » en premier, `+5 000 FCFA` « Dépôt »), chacune avec sa date et « Solde : … ».
11. *(L3)* **Étant donné** 25 opérations, **alors** 20 lignes puis « Voir plus » en ajoute 5 et le bouton disparaît ; une erreur réseau sur « Voir plus » garde les 20 lignes et propose « Réessayer ».
12. *(L3)* **Étant donné** un retrait en cours de 3 000, **alors** la ligne « En cours de retrait : 3 000 FCFA » s'affiche ; à 0, elle disparaît.
13. *(L3)* **Étant donné** la déconnexion, **alors** aucun solde ne reste dans `localStorage`, `sessionStorage` (hors clés SvelteKit) ni dans le cache HTTP (en-tête `no-store`, requête rejouée sans cache) ; test unitaire : `formatSignedXof(5000) = "+5 000 FCFA"`, `formatSignedXof(-1000) = "−1 000 FCFA"`, `formatSignedXof(0) = "0 FCFA"` (sans signe).
14. *(L3)* **Étant donné** `/portefeuille` sans session, **alors** redirection vers `/connexion` ; `PENDING_PROFILE` → `/bienvenue` ; aucune erreur de console, navigation au clavier complète, contrastes conformes dans les deux thèmes.

15. *(L4)* **Étant donné** un joueur du Burkina, **quand** il ouvre `/caisse/depot`, **alors** Orange Money et Moov Money sont proposés (aucun présélectionné), le champ numéro est pré-rempli avec celui du compte et modifiable (un numéro invalide est refusé sous le champ), l'aide « De 2 000 à 1 000 000 FCFA » vient de l'API et le bouton « Payer » est désactivé tant que le formulaire est invalide.
16. *(L4)* **Étant donné** un joueur du Niger, **alors** « Airtel Money » est présélectionné et le message DF-07 « Seuls les comptes Airtel Money sont pris en charge au Niger pour le moment. » s'affiche sous la liste.
17. *(L4)* **Étant donné** Orange Money (pré-paiement), **alors** les consignes USSD de l'API s'affichent **avant** le champ de code et le bouton ; le code est vidé après l'envoi ; `otpInstructions` n'est jamais rendu comme HTML (test avec `<img onerror>`).
18. *(L4)* **Étant donné** 1 999, 1 000 001 ou 500 001 (réseau plafonné à 500 000), **alors** l'erreur de plage s'affiche sous le champ et aucun appel `POST` n'est émis ; aucun tarif n'est affiché.
19. *(L4)* **Étant donné** un dépôt `…0` via le faux SasPay, **alors** le suivi passe de « Validez le paiement sur votre téléphone » à « Dépôt confirmé : +5 000 FCFA » sans rechargement et `/portefeuille` affiche le nouveau solde ; `…1` → « Le paiement n'a pas abouti » ; `…9` → l'attente reste affichée.
20. *(L4)* **Étant donné** un réseau à redirection (faux `wave_ci`), **alors** « Continuer vers le paiement » ouvre la page du faux SasPay, qui ramène sur `/caisse/depot/[id]` ; **étant donné** `wizall_sn`, **alors** le champ de code apparaît et un mauvais code affiche « Code incorrect ou expiré. ».
21. *(L4)* **Étant donné** un onglet caché puis réaffiché, ou une panne réseau de 20 s, **alors** l'interrogation reprend sans erreur affichée ni requête en double ; à l'état final, plus aucune requête.
22. *(L4)* **Étant donné** la déconnexion ou la navigation, **alors** aucun montant, code ou identifiant de dépôt ne reste dans `localStorage`/`sessionStorage` ni dans le cache HTTP ; l'`Idempotency-Key` n'est pas persistée.
23. *(L4)* **Étant donné** un double clic sur « Payer », **alors** une seule requête effective (même clé) et un seul dépôt.
24. *(L4)* **Étant donné** chaque écran du lot, **alors** aucun texte, nom d'opérateur ou montant limite en dur (tout vient de `fr.ts` et de l'API), aucune erreur de console ni violation CSP, navigation au clavier complète, contrastes conformes dans les deux thèmes, cibles ≥ 44 px.

25. *(L6)* **Étant donné** Envol `live` et un joueur `ACTIVE`, **quand** il mise 1 000 puis encaisse pendant le vol, **alors** « Encaissé à ×… » (multiplicateur annoncé par le serveur) et le solde relu est cohérent avec le grand livre ; un joueur qui n'encaisse pas voit « Envolé à ×… » et « Perdu ».
26. *(L6)* **Étant donné** une coupure réseau pendant un pari, **alors** le bandeau de reconnexion s'affiche, l'encaissement manuel est désactivé, et à la reconnexion l'état du pari et de la manche est rétabli.
27. *(L6)* **Étant donné** une mise < 250 ou > 500 000 (limites reçues du serveur), **alors** erreur sous le champ, aucune requête de mise.
28. *(L6)* **Étant donné** une manche terminée, **alors** `/verifier?round=<id>` affiche « Engagement conforme » et « Résultat conforme » ; une graine modifiée d'un caractère → non conforme ; sans session, la page reste accessible.
29. *(L6)* **Étant donné** `prefers-reduced-motion`, **alors** aucune animation ; **étant donné** chaque écran du lot, **alors** aucun texte ni valeur de règle en dur, aucune erreur de console, navigation au clavier complète (Espace encaisse).
30. *(L7)* **Étant donné** Pile ou Face `live` et un joueur `ACTIVE` approvisionné, **quand** il choisit « Face », mise 1 000 et lance, **alors** aucune animation avant la réponse, puis « Gagné : +940 FCFA » ou « Perdu : −1 000 FCFA » selon la réponse du serveur ; le solde relu **après** l'animation est cohérent avec le grand livre ; sans côté choisi, le bouton reste désactivé.
31. *(L7)* **Étant donné** une mise < 250 ou > la limite reçue de `rules`, **alors** erreur sous le champ et **aucun** `POST` émis ; un double clic sur « Lancer » → une seule requête effective.
32. *(L7)* **Étant donné** Dés Duel, **alors** les quatre dés et les deux totaux affichés sont ceux de `result` ; une égalité affiche « Mise rendue » (pas « Gagné ») ; La Roue : le secteur d'arrêt est celui de `result.index` et la « Table des gains » textuelle vient de `rules.table`.
33. *(L7)* **Étant donné** `prefers-reduced-motion` ou « Passer », **alors** aucune animation et le résultat est annoncé immédiatement ; **étant donné** un `WON` dont le paiement est inférieur à la mise (La Roue ×0,5), **alors** « −… FCFA », jamais « Gagné ».
34. *(L7)* **Étant donné** Chasse au trésor, **quand** le joueur ouvre une partie (3 pièges), révèle une case sûre puis recharge la page, **alors** la grille et les valeurs sont rétablies depuis `GET …/bets/open` ; « Encaisser » est désactivé avant la première case ; aucun piège n'est visible ni présent dans le DOM, le réseau ou le stockage tant que la partie est ouverte (test : recherche des positions dans le DOM et les réponses).
35. *(L7)* **Étant donné** un piège révélé, **alors** disposition complète (« Piège » / « Trésor » en texte et icône), partie terminée, solde relu ; **étant donné** un encaissement automatique (plafond ou grille complète), **alors** le message l'explique.
36. *(L7)* **Étant donné** `/verifier` (onglet « Mes parties ») et une paire révélée par « Changer de graine », **alors** engagement et résultats de chaque pari sont confirmés ; une graine modifiée d'un caractère → « non conforme » ; pour une paire encore active, le message d'invitation à changer de graine ; sans session, la saisie manuelle reste utilisable.
37. *(L7)* **Étant donné** un jeu passé `maintenance`, **alors** « Jeu en maintenance » (jeux immédiats) ; une partie `mines` ouverte reste jouable et encaissable.
38. *(L7)* **Étant donné** chaque écran du lot, **alors** aucun texte, nom de jeu, valeur de règle ou couleur en dur, aucune erreur de console ni violation CSP, navigation au clavier complète, cibles ≥ 44 px, contrastes conformes dans les deux thèmes, aucun résultat ni graine dans `localStorage`/`sessionStorage` ni cache HTTP.


## 2 sexies bis. Constaté à l'implémentation (L6)

- Fichiers : `lib/engines/crash/{Crash.svelte,state.ts,connection.ts}` (réducteur pur testé, connexion WebSocket testée avec une fausse socket), `lib/api/rounds.ts`, `lib/format/multiplier.ts`, `lib/verifier/input.ts`, `routes/verifier/+page.svelte`. `lib/engines/index.ts` : `crash` → `Crash.svelte` (chargé par `import()` ; Envol reste en « Bientôt disponible » tant que `games.status ≠ live`).
- **`/verifier` est publique** : `lib/auth/guard.ts` expose `PUBLIC_PATHS = ['/verifier']` ; la page essaie les jeux `crash` du catalogue, recalcule l'engagement (`commitmentOf`) et le résultat (`crashRound`) avec le code partagé, propose la saisie manuelle et la liste des dernières manches.
- Le bouton « Encaisser » est **désactivé tant que le multiplicateur affiché ne dépasse pas ×1,00** ; les liens de vérification passent par `resolve('/verifier')` + `?round=<id>` ; chaque changement d'écran est annoncé dans une région `aria-live="polite"`.
- `formatXof` ajoute déjà « FCFA » : les textes de `fr.ts` ne le répètent pas (un test E2E vérifie l'absence de « FCFA FCFA »).
- Le test `no-hardcoded-games` compare par mot entier (le titre d'écran « Envolé » n'est pas le nom du jeu).

## 10. Interdits

- Aucun nom de jeu, texte d'interface ou couleur en dur dans les composants.
- Aucun appel réseau hors `lib/api/client.ts` ; aucun `localStorage`/`sessionStorage` pour des données utilisateur.
- Aucune donnée personnelle ou financière dans un cache (HTTP ou Service Worker), hors catalogue public.
- Aucune police ni script externe, sauf Turnstile (`challenges.cloudflare.com`, doc 13 § 1).
- Aucun contenu juridique rédigé par Claude.
- *(L3)* Aucun solde ni historique stocké hors de l'état du composant ; aucun calcul de solde côté client (on affiche `available`, `onHold` et `balanceAfter` tels que le serveur les renvoie) ; aucun montant formaté à la main (`formatXof` / `formatSignedXof`).
- *(L4)* Aucun code de paiement, identifiant de dépôt ou montant stocké hors de l'état du composant et de l'URL ; jamais de redirection automatique vers une URL reçue de l'API sans geste de l'utilisateur ; jamais de `{@html}` sur un texte venant de l'API ; jamais de déduction de l'opérateur depuis le numéro ; jamais de crédit « affiché » avant que l'API renvoie `CREDITED`.
- *(L7)* Aucun résultat, multiplicateur, table de gains, nombre de pièges ou durée de partie codé en dur ou calculé côté client ; jamais d'animation avant la réponse du serveur ; jamais de pari automatique ou en série ; jamais de graine ni de disposition de pièges stockée côté client ; jamais de couleur seule pour porter un résultat.
