# 07 — Grand livre

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (les 8 décisions du § 12) · **implémenté en L3 le 7/12/2026** (§ 13) · **Lot :** L3 · **Prérequis :** docs 01 (DF-06, DF-30, DF-32), 02 § 4, 04 § 2 ter, 05 § 3 ter, 13, 14 § 5.
> **Principe :** des soldes qui ne mentent jamais. Toute variation d'un solde est une **écriture** en partie double, ajoutée une fois pour toutes, qui ne se modifie ni ne se supprime. Un solde n'est jamais « calculé » par le front, ni écrit directement par une route.

## 1. Vocabulaire et conventions

- **Compte** (`ledger_accounts`) : un solde en XOF. **Écriture** (`ledger_entries`) : un événement métier (un dépôt, une mise…). **Ligne** (`ledger_postings`) : la variation d'un compte dans une écriture.
- **Montants** : entiers XOF (DF-06), `bigint` en base, `number` entier sûr en TypeScript (`parseBigint` lève au-delà de `Number.MAX_SAFE_INTEGER`). Une ligne vaut au plus **10¹² XOF** en valeur absolue (garde-fou contre une erreur de saisie ou d'unité) ; zéro est interdit.
- **Signe** : une ligne **positive augmente** le solde du compte, une ligne **négative le diminue**. Une écriture est valide si la somme de ses lignes vaut **0** : ce qui entre quelque part sort d'ailleurs.
- **Une seule devise** : `XOF`. Le champ `currency` existe (CHECK `= 'XOF'`) pour que l'ajout d'une devise soit un jour une migration, pas une refonte.
- **Date** : `created_at` = début de la transaction (`now()`). Elle sert à l'affichage ; **l'ordre d'un compte est donné par `account_seq`** (§ 4), jamais par la date.

## 2. Plan de comptes

| Compte (`kind`) | Portée | Signification | Peut être négatif ? |
|---|---|---|---|
| `user_cash` | un par utilisateur | Argent **disponible** : celui que le joueur peut miser ou demander à retirer | **non** (contrainte) |
| `user_withdraw_hold` | un par utilisateur | Argent **réservé** à un retrait en cours (sorti du disponible, pas encore payé) | **non** (contrainte) |
| `house` | un seul | La banque : reçoit les mises, paie les gains | oui |
| `psp_clearing` | un seul | Contrepartie des mouvements d'argent avec SasPay (dépôts reçus, retraits payés) | oui |
| `psp_fees` | un seul | Frais SasPay (écritures définies par le doc 08, L4/L5) : le compte existe, **aucune écriture de L3 ne l'utilise** | oui |
| `adjustment` | un seul | Contrepartie des **écritures d'ajustement** (§ 3, correction manuelle auditée) | oui |

Lecture des comptes système : `psp_clearing` **négatif** = argent encaissé via SasPay pour le compte des joueurs ; `house` **positif** = gains cumulés de la banque (mises perdues). Leurs soldes peuvent osciller ; seule la somme de **tous** les comptes vaut toujours 0 (§ 6, invariant I1).

Création :
- les 4 comptes système sont insérés **par la migration** (données de référence, comme `games`) ;
- les 2 comptes d'un utilisateur sont créés **par la base** : un trigger `AFTER INSERT ON users` les insère dans la même transaction que l'utilisateur. Ainsi aucun chemin (inscription, seed, test, futur back-office) ne peut produire un utilisateur sans comptes. La migration crée aussi les comptes des utilisateurs déjà existants.

## 3. Écritures exactes par opération

Chaque opération est une **fonction pure** de `modules/wallet/operations.ts` qui renvoie l'écriture à poster (kind, ref, clé d'idempotence, lignes). `A` = montant en XOF, entier > 0. `ref` = l'objet métier à l'origine (`ref_type`, `ref_id`).

| Opération (`kind`) | Lignes | `ref` | `idempotency_key` | Quand (lot) |
|---|---|---|---|---|
| **Dépôt crédité** (`deposit`) | `user_cash` **+A** · `psp_clearing` **−A** | `deposit` / id du dépôt | `deposit:<id>:credit` | après `/verify/` = `SUCCESS` (L4) |
| **Blocage d'un retrait** (`withdrawal_hold`) | `user_cash` **−A** · `user_withdraw_hold` **+A** | `withdrawal` / id | `withdrawal:<id>:hold` | à la demande, OTP step-up validé (L5) |
| **Règlement d'un retrait** (`withdrawal_settle`) | `user_withdraw_hold` **−A** · `psp_clearing` **+A** | `withdrawal` / id | `withdrawal:<id>:settle` | payout vérifié `SUCCESS` (L5) |
| **Libération d'un retrait** (`withdrawal_release`) | `user_withdraw_hold` **−A** · `user_cash` **+A** | `withdrawal` / id | `withdrawal:<id>:release` | retrait refusé, échoué ou annulé (L5) |
| **Mise** (`bet_stake`) | `user_cash` **−S** · `house` **+S** | `bet` / id du pari | `bet:<id>:stake` | placement du pari (L6) |
| **Gain** (`bet_win`) | `house` **−W** · `user_cash` **+W** | `bet` / id | `bet:<id>:win` | règlement gagnant (L6) |
| **Annulation de manche** (`bet_refund`) | `house` **−S** · `user_cash` **+S** | `bet` / id | `bet:<id>:refund` | manche annulée (L6) |
| **Ajustement** (`adjustment`), crédit | `user_cash` **+A** · `adjustment` **−A** | `adjustment` / uuid généré | `adjustment:<uuid>` | back-office (L8), **testé dès L3** |
| **Ajustement**, débit | `user_cash` **−A** · `adjustment` **+A** | idem | idem | idem |

Règles :
- **Gain `W` = paiement total** (mise × multiplicateur, mise comprise) : la mise a déjà été encaissée par la banque lors de `bet_stake`. Le gain net de la banque sur un pari = `S − W`. Une mise perdue n'a **aucune** écriture supplémentaire.
- **Au plus une** écriture parmi `bet_win` et `bet_refund` par pari ; **au plus une** parmi `withdrawal_settle` et `withdrawal_release` par retrait, et seulement après `withdrawal_hold`. La garantie principale est la machine d'état de l'objet métier (`UPDATE … WHERE status = …` dans la **même transaction** que l'écriture) ; l'invariant I6 la contrôle après coup.
- **Ajustement** : réservé au futur back-office ; ne touche que `user_cash` ; `note` **obligatoire** (1 à 200 caractères, sans donnée personnelle) ; un débit supérieur au solde est refusé comme toute écriture (`insufficient_funds`). L'acteur est tracé par l'`audit_log` (`wallet.adjustment`, L8). **Corriger = ajouter une écriture** ; jamais de modification ni de suppression (DF-30).
- Le **dépôt ne crédite jamais** sans `/verify/` à `SUCCESS` (règle de `CLAUDE.md`) : `postEntry()` n'a pas à le savoir, c'est l'appelant (L4) qui le garantit et qui a son test.

## 4. `postEntry()` — la seule porte d'écriture

```ts
// apps/api/src/modules/wallet/post-entry.ts
export type PostingInput = { accountId: string; amount: Xof };            // signé, entier, ≠ 0
export type EntryInput = {
  kind: LedgerEntryKind; refType: string; refId: string;
  idempotencyKey: string; note?: string; postings: PostingInput[];        // ≥ 2 lignes, Σ = 0
};
export type PostedEntry = { entryId: string; replayed: boolean };
export function postEntry(tx: Sql, entry: EntryInput): Promise<PostedEntry>;
```

Règles :
1. **`tx` est une transaction ouverte par l'appelant.** `postEntry()` ne fait ni `BEGIN` ni `COMMIT` : le changement d'état métier (dépôt `PENDING → SUCCEEDED`…) et l'écriture se valident ou s'annulent **ensemble**. Aucun appel réseau dans la transaction.
2. **Validation en amont** (avant tout SQL) : `kind` connu, ≥ 2 lignes, montants entiers sûrs ≠ 0 et ≤ 10¹², somme = 0, comptes distincts, clé d'idempotence `^[a-z_]+:[A-Za-z0-9-]{1,64}(:[a-z_]+)?$` ≤ 100 caractères, `note` présente si `kind = 'adjustment'`. Sinon `LedgerError('invalid_entry')` (erreur de programmation : 500, jamais affichée).
3. **Idempotence** : `INSERT INTO ledger_entries … ON CONFLICT (idempotency_key) DO NOTHING RETURNING id`. Aucune ligne retournée = **rejeu** : on relit l'écriture existante, on vérifie qu'elle porte les **mêmes `kind`, `ref` et lignes** (sinon `LedgerError('idempotency_conflict')`) et on renvoie `{ entryId, replayed: true }` **sans toucher aucun solde**. Deux rejeux simultanés : le second attend la validation du premier (index unique) puis rejoue.
4. **Verrouillage ordonné** : `SELECT id FROM ledger_accounts WHERE id = ANY($1) ORDER BY id FOR UPDATE` verrouille les comptes **par `id` croissant**, toujours dans cet ordre, puis les lignes sont insérées dans ce même ordre. Deux transactions qui partagent des comptes ne peuvent donc pas s'attendre en cercle (pas d'interblocage). Un compte absent → `invalid_entry`.
5. **Mise à jour du solde par la base, pas par le code** : l'insertion d'une ligne déclenche (`BEFORE INSERT` sur `ledger_postings`) `UPDATE ledger_accounts SET balance = balance + amount, version = version + 1`, et recopie `balance` → `balance_after` et `version` → `account_seq` dans la ligne. Le solde ne peut donc **pas** diverger de la somme des lignes. Si `balance >= 0` est violé (SQLSTATE `23514`, contrainte `ledger_accounts_nonneg`), `postEntry()` lève `LedgerError('insufficient_funds')` : la transaction de l'appelant est à annuler, et l'API répond `422 insufficient_funds`.
6. À la validation (`COMMIT`), des triggers **différés** contrôlent : Σ des lignes de l'écriture = 0, au moins 2 lignes, toutes dans la même devise. Une violation annule toute la transaction.
7. **Seul le module `wallet` écrit** dans `ledger_*` : un test (`no-direct-ledger-write.test.ts`) échoue si `INSERT INTO ledger_`, `UPDATE ledger_` ou `DELETE FROM ledger_` apparaît ailleurs dans `apps/api/src` (hors `modules/wallet/`).
8. **Journal** : `postEntry()` ne journalise que `kind`, `entryId` et `replayed` (jamais un numéro de téléphone). Pas de ligne d'`audit_log` par écriture : le grand livre **est** la trace. Seul l'ajustement ajoute un événement d'audit (L8).

> Écart avec l'esquisse du doc d'architecture § 3.5 (« `UPDATE ledger_accounts SET balance = balance + delta` » écrit par le code) : le solde est tenu **par un trigger**, ce qui rend la dérive impossible même si un futur développeur oublie une étape. Le verrouillage ordonné décrit par l'esquisse est conservé.

## 5. Contention et performance

- `house` est un **point de sérialisation** : chaque mise et chaque gain verrouille sa ligne pour la durée de la transaction. Au démarrage (~5 000 utilisateurs) c'est sans effet ; la transaction est courte (3 requêtes SQL). **Seuil de surveillance** : p95 d'une transaction du grand livre > 150 ms (doc d'architecture § 4.3) → étudier alors la répartition de `house` en N sous-comptes (`house:0..N-1`), sans changer le contrat de `postEntry()`.
- Index : l'unicité `(account_id, account_seq)` sert l'historique d'un compte (parcours inverse) ; aucun index supplémentaire.

## 6. Invariants

| # | Invariant | Garanti par | Vérifié par |
|---|---|---|---|
| I1 | Σ de **toutes** les lignes = 0, et Σ des lignes de chaque écriture = 0 | trigger différé | `check:invariants` + tests |
| I2 | `balance` d'un compte = Σ de ses lignes ; `version` = nombre de ses lignes ; `account_seq` va de 1 à `version` sans trou ; `balance_after` de la dernière ligne = `balance` | trigger `BEFORE INSERT` | `check:invariants` |
| I3 | `user_cash` et `user_withdraw_hold` ≥ 0 | contrainte `CHECK` | `check:invariants` |
| I4 | Une écriture a ≥ 2 lignes, toutes en `XOF` | trigger différé | `check:invariants` |
| I5 | Aucune écriture ni ligne n'est modifiée ou supprimée (aucun `UPDATE`/`DELETE`/`TRUNCATE`, même propriétaire) ; un compte ne change que par ses lignes | triggers | tests de migration |
| I6 | Par retrait : Σ des lignes `user_withdraw_hold` ∈ {0, A} (jamais négative) et pas de `settle` **et** `release` ; par pari : pas de `bet_win` **et** `bet_refund` ; pas de `bet_win`/`bet_refund` sans `bet_stake` | machine d'état applicative | `check:invariants` |
| I7 | `idempotency_key` unique | index unique | tests |

`npm run check:invariants` (script dans `tools/scripts/`, SQL **partagé avec les tests**, une seule définition) se connecte à `DATABASE_URL` en **lecture seule**, exécute I1 à I4 et I6, affiche pour chaque contrôle `OK` ou les 20 premiers écarts (identifiants uniquement : aucun nom, téléphone ni montant d'un tiers), et sort avec le code **1** au premier écart, **0** sinon. Il sera exécuté chaque nuit par le cron (doc 14 § 3, dès L4) ; une violation déclenche l'alerte « invariant du grand livre violé » (doc 14 § 7).

## 7. Tests exigés (→ lot L3)

- **Propriétés** (`wallet.property.test.ts`) : générateur pseudo-aléatoire **à graine** (PRNG maison, sans nouvelle dépendance ; la graine est affichée en cas d'échec et rejouable via `PROPERTY_SEED`). Par défaut **50 séquences × 40 opérations** (≈ 2 000 opérations, < 60 s) ; `PROPERTY_RUNS` pour en faire plus (CI nocturne). Opérations tirées au hasard parmi les 9 du § 3, **plus** des rejeux d'une clé déjà utilisée et des opérations impossibles (solde insuffisant, retrait déjà réglé). Après chaque séquence : **modèle en mémoire** = soldes en base, et `check:invariants` sans écart.
- **Concurrence** (`wallet.concurrency.test.ts`) : (a) 20 débits simultanés de 1 000 XOF sur un solde de 5 000 → exactement 5 réussissent, 15 `insufficient_funds`, solde final 0 ; (b) 40 opérations simultanées mélangeant mises et gains sur le même utilisateur et `house`, avec les lignes déclarées dans un ordre aléatoire → aucun interblocage (`40P01`), invariants intacts ; (c) la **même clé d'idempotence** envoyée 10 fois en parallèle → 1 écriture, solde modifié une seule fois, 9 `replayed: true`.
- **Idempotence** : rejouer une écriture identique ne change rien ; la rejouer avec un autre montant ou une autre référence → `idempotency_conflict`.
- **Migration / base** : voir doc 04 § 4, critères 12 à 20.
- **Ajustement** : crédit puis débit sur un compte, `note` obligatoire, débit supérieur au solde refusé.

## 8. Critères d'acceptation (→ tests)

1. **Étant donné** un dépôt de 5 000 pour un utilisateur neuf, **quand** `postEntry(deposit)`, **alors** `user_cash` = 5 000, `psp_clearing` diminue de 5 000, l'écriture a 2 lignes et `check:invariants` ne signale rien.
2. **Étant donné** 5 000 disponibles, **quand** blocage de 3 000, **alors** `user_cash` = 2 000 et `user_withdraw_hold` = 3 000 ; **quand** règlement, **alors** `user_withdraw_hold` = 0 et `psp_clearing` augmente de 3 000 ; **ou quand** libération, **alors** `user_cash` = 5 000.
3. **Étant donné** une mise de 1 000 puis un gain de 1 800, **alors** `user_cash` varie de +800 net et `house` de −800 net ; une annulation de manche à la place du gain rend exactement 1 000.
4. **Étant donné** un solde de 1 000, **quand** une mise de 1 001, **alors** `LedgerError('insufficient_funds')`, aucune ligne écrite, solde inchangé.
5. **Étant donné** une écriture déjà postée, **quand** `postEntry` avec la même clé et le même contenu, **alors** `replayed: true` et aucun solde ne change ; avec un contenu différent → `idempotency_conflict`.
6. **Étant donné** des lignes dont la somme ≠ 0, un seul compte, un montant non entier, nul ou > 10¹², **alors** `invalid_entry` sans SQL exécuté.
7. **Étant donné** un `INSERT` SQL direct de lignes de somme ≠ 0 (hors `postEntry`), **alors** la transaction échoue au `COMMIT`.
8. **Étant donné** un `UPDATE` direct de `balance` ou un `UPDATE`/`DELETE`/`TRUNCATE` d'écritures ou de lignes, **alors** exception, même avec le rôle propriétaire.
9. **Étant donné** les tests de propriétés et de concurrence du § 7, **alors** ils passent avec la graine par défaut et avec 5 graines aléatoires consignées dans le compte rendu de fin de lot.
10. **Étant donné** un ajustement sans `note`, **alors** `invalid_entry` ; avec `note`, **alors** écriture sur `user_cash` et `adjustment` uniquement.
11. **Étant donné** `INSERT INTO ledger_` ailleurs que dans `modules/wallet/`, **alors** le test de garde échoue.
12. **Étant donné** un écart provoqué volontairement (compte corrompu dans une transaction de test annulée ensuite), **alors** `check:invariants` sort avec le code 1 et nomme le contrôle en échec.

## 9. Interdits

- Écrire dans `ledger_*` autrement que par `postEntry()` ; modifier ou supprimer une écriture ou une ligne ; corriger un solde par `UPDATE`.
- Calculer ou stocker un solde côté client ; faire confiance à un montant, un compte ou un identifiant d'utilisateur venant du client.
- Un montant flottant, une conversion en chaîne décimale hors `providers/saspay` (DF-06).
- Un appel réseau, un `sleep` ou un traitement long dans une transaction du grand livre.
- Poster une écriture de dépôt ou de règlement avant la vérification `SUCCESS` auprès de SasPay.
- Une écriture sans clé d'idempotence ; une clé construite à partir d'une donnée personnelle.
- Utiliser `psp_fees` avant que le doc 08 n'en définisse les écritures.

## 10. Rôle de base de données (à la création de l'infrastructure, I-06)

En plus des triggers (valables pour tout rôle) : `REVOKE UPDATE, DELETE, TRUNCATE ON ledger_entries, ledger_postings FROM vinbet_app` ; sur `ledger_accounts`, `REVOKE DELETE, TRUNCATE` ; le rôle n'est pas propriétaire des tables et n'a aucun droit DDL (doc 14 § 5). À consigner dans le doc 14 § 10 à ce moment-là.

## 11. Fichiers prévus pour L3 (pour relecture)

| Zone | Fichiers |
|---|---|
| Base | `db/migrations/20261206150000_ledger.sql` (doc 04 § 2 ter) |
| Partagé | `packages/shared/src/ledger.ts` (types `LedgerEntryKind`, `WalletTransactionKind`, plafond 10¹²), `schemas/wallet.ts` (Valibot), `money.ts` (+ `formatSignedXof`) |
| API | `apps/api/src/modules/wallet/{post-entry,operations,accounts,invariants,routes}.ts` ; montage de `/api/wallet` dans `app.ts` ; mappage de `LedgerError` dans `onError` |
| Outils | `tools/scripts/check-invariants` + script npm `check:invariants` |
| Tests | `wallet.property.test.ts`, `wallet.concurrency.test.ts`, `wallet.postentry.test.ts`, `wallet.routes.test.ts`, `ledger-migration.test.ts`, `no-direct-ledger-write.test.ts` |
| Web | `routes/portefeuille/+page.svelte`, `lib/api/wallet.ts`, `components/{BalanceCard,TransactionList}.svelte`, textes `portefeuille.*` dans `fr.ts`, lien dans l'en-tête de `/` |
| E2E | `e2e/portefeuille.spec.ts` (solde et historique d'un utilisateur dont le grand livre est alimenté en SQL) |

Aucune dépendance npm nouvelle.

## 12. Décisions validées par le porteur du projet (6/12/2026)

| # | Décision proposée | Alternative écartée |
|---|---|---|
| 1 | Le solde est tenu **par un trigger** de la base (la ligne postée met à jour le compte) : la dérive est impossible, même par oubli | Mise à jour par le code de `postEntry()` (esquisse du doc d'architecture) |
| 2 | Les comptes d'un joueur sont créés **par un trigger sur `users`** (aucun utilisateur sans comptes, y compris seed et tests) | Création explicite dans le code d'inscription |
| 3 | Le gain `bet_win` verse le **paiement total** (mise × multiplicateur, mise incluse) | Verser seulement le profit et rendre la mise à part |
| 4 | L'historique du joueur = les mouvements de son **solde disponible** ; le règlement d'un retrait n'y apparaît pas (il sera visible dans l'historique des retraits, L5) | Afficher aussi les mouvements du compte « en cours de retrait » |
| 5 | Ajustement : contrepartie = compte système `adjustment`, `user_cash` seulement, `note` obligatoire | Contrepartie `house`, ou ajustement possible sur le compte réservé |
| 6 | Garde-fou : une ligne ≤ 10¹² XOF. **Aucun minimum ni maximum métier** ici : dépôt et retrait en L4/L5 (doc 08), mise et gain en L6 (doc 09) | Plafonds dans le grand livre |
| 7 | Écran Portefeuille : solde + historique, **sans boutons de caisse** (L4/L5) ; l'accueil n'affiche qu'un lien, pas le solde | Solde affiché dans l'en-tête de l'accueil |
| 8 | Tests de propriétés avec un **générateur à graine maison**, sans bibliothèque supplémentaire | Ajouter `fast-check` |

## 13. Ce qui a réellement été fait (L3, 7/12/2026)

- **Conforme au doc**, sans écart de fond : migration `20261206150000_ledger.sql` (identique au doc 04 § 2 ter), `postEntry()` (`modules/wallet/post-entry.ts`), 8 builders purs (`operations.ts`), `invariants.ts`, `GET /api/wallet` et `/transactions`, écran `/portefeuille`.
- **`check:invariants`** : le script Node (`tools/scripts/check-invariants.mjs`) importe directement `apps/api/src/modules/wallet/invariants.ts` (Node ≥ 22.18 supprime les types ; le fichier n'importe que des types). `npm run check:invariants` vise `DATABASE_URL`, `-- --test` vise `TEST_DATABASE_URL`. Les 8 contrôles sont I1a, I1b, I2a, I2b, I3, I4, I6a, I6b (I5 et I7 relèvent des tests de migration). *(L7, ✅ validé le 12/12/2026, livré)* **I6c** s'ajoute à I6b : tout pari instantané `WON` (`round_id IS NULL`) vérifie `payout = ⌊stake × cashed_m100 / 100⌋` et porte une écriture `bet_win` de ce montant ; un pari instantané `PLACED` n'est jamais plus ancien que `openTtlMs` + 1 h (alerte, pas d'écart bloquant). La CI l'exécute sur la base de test après les tests de propriétés.
- **Tests** : propriétés 50 séquences × 40 opérations par défaut (≈ 4 s ; `PROPERTY_RUNS`, `PROPERTY_SEED` via les `bindings` de `vitest.config.ts`) ; **5 graines × 200 séquences** supplémentaires passées sans écart (1, 777, 424242, 99, 31337), en plus de la graine par défaut 20261206. Concurrence : (a) 20 débits → 5 réussis / 15 `insufficient_funds`, (b) 80 opérations mêlées sans interblocage, (c) 10 rejeux simultanés → 1 écriture. **Contrôle de mutation** fait à la main : sans verrouillage ordonné, le test (b) échoue.
- **Conséquence pour les tests et l'E2E** : les utilisateurs ne se suppriment plus (FK du grand livre + triggers). `resetDb()` et `POST /api/_dev/auth-reset` « retirent » donc les anciens utilisateurs (`src/dev/reset.ts` : numéro libéré en `+999…`, sessions et défis supprimés). Le helper `count('users')` ignore ces comptes retirés.
- Le test de corruption de `check:invariants` désactive un trigger **dans une transaction annulée** (`ALTER TABLE … DISABLE TRIGGER`, possible au propriétaire des tables sans être superutilisateur).
- À faire avec l'infrastructure (I-06) : les `REVOKE` du § 10.

