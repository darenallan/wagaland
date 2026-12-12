# 18 — Roadmap sans infrastructure

> **Statut :** feuille de route de travail, établie le 6/12/2026 · **Pour :** le porteur du projet et Claude Code.
> **Contexte :** pour l'instant, impossible de créer un projet Supabase, de créer un Worker Cloudflare ou d'ajouter des secrets GitHub. Ce document liste ce qu'on peut développer **avant** d'installer ces services, et ce qui restera à faire ensuite.
> **Référence :** le plan complet reste le [doc 17](17-plan-de-livraison.md). Ce document ne le remplace pas : il indique, lot par lot, la partie faisable dès maintenant.

## 1. Pourquoi c'est possible

Tout tourne **en local**, sans aucun compte (doc 14 § 1 et § 10) :

| Service réel (bloqué) | Remplaçant local |
|---|---|
| Supabase (PostgreSQL) | PostgreSQL 17 en Docker |
| Worker Cloudflare (déployé) | `wrangler dev` : Worker, Queues, Cron Triggers et Durable Objects émulés en local, sans compte |
| SMS OTP | Faux fournisseur SMS : code affiché dans les logs locaux |
| Turnstile | Clés de test publiques de Cloudflare (toujours valides) |
| SasPay (sandbox et live) | `tools/fake-saspay` (port 8788), écrit d'après la doc officielle SasPay |
| VPS du relais de payout | Relais Go lancé en local, faux relais intégré à `fake-saspay` |
| Secrets GitHub | Inutiles pour le CI : `vinbet-ci.yml` lance PostgreSQL en service, sans secret |

## 2. Ce qui est faisable, lot par lot

| Lot | Faisable maintenant | Ce qui reste bloqué |
|---|---|---|
| **L0** Squelette, CI, santé | ✅ Tout. Le doc 14 prévoit qu'L0 se termine « en local + CI » | Déploiement staging (domaine, compte Cloudflare) |
| **L1** Inscription OTP | ✅ Tout : écrans, API, sessions, délais progressifs, E2E (fait le 6/12/2026) | Vrais SMS, vraies clés Turnstile |
| **L2** Catalogue des 5 jeux | ✅ Tout (fait le 6/12/2026) | — |
| **L3** Grand livre et portefeuille | ✅ Tout, y compris les tests de concurrence et d'invariants | — |
| **L4** Dépôts SasPay | ✅ Tout le code, testé contre le faux SasPay (API, front, E2E) — fait le 7/12/2026 | Critère « scénarios sandbox » : **non validé en sandbox** tant que les clés sandbox (I-10) manquent |
| **L5** Retraits + relais Go | ✅ Relais Go complet, tests, unité systemd, écrans, E2E (fait le 7/12/2026) ; 🟡 validation réelle | VPS, IP déclarée chez SasPay, test sandbox, scan de ports |
| **L6** Socle de jeux + Envol | ✅ Tout, y compris la simulation de 1 M de manches | — |
| **L7** Les 4 autres jeux | ✅ Tout | — |
| **L8** Back-office | 🟡 Écrans, rôles, audit, emplacements conformité | Protection par Cloudflare Access (simulée en local seulement) |
| **L9** Finition PWA | 🟡 Service Worker, manifeste, performance, accessibilité, checklist sécurité | Alertes de prod, test de restauration des sauvegardes, mesures sur le vrai domaine |

Légende : ✅ entièrement faisable · 🟡 faisable en local, validation réelle à faire plus tard.

**Bloqué jusqu'à la création des comptes :** déploiements staging et prod, surveillance et alertes, sauvegardes. Les workflows de déploiement sont créés **désactivés** (doc 14 § 6).

## 3. Les vraies limites

1. **Les validations du porteur du projet.** Chaque lot exige des docs qui n'existent pas encore (04 schéma, 05 API, 06 auth, 07 grand livre, 08 paiements, 09 et 10 jeux, 11 front, 12 back-office, 13 sécurité, 15 conformité, 16 tests). Claude Code les rédige, mais doit les **soumettre et attendre la validation avant de coder** (procédure de `CLAUDE.md`). Décisions attendues du porteur du projet (Claude Code propose des valeurs chiffrées) :
   - montants minimum et maximum de dépôt et de retrait ;
   - seuils d'auto-approbation des retraits ;
   - mise minimum et maximum, gain maximum ;
   - RTP (avantage de la maison) de chaque jeu.
2. **La doc SasPay.** Le lot L4 exige une copie locale dans `docs/vendor/saspay/`. Il faut que la session puisse joindre `docs.saspay.me`, sinon le porteur du projet fournit la doc. À vérifier au début de L4.
3. **Le risque de reprise sur L4 et L5.** Ils sont testés contre un faux SasPay. Quand les clés sandbox existeront, il faudra repasser les tests réels : quelques ajustements probables, pas de refonte.
4. **L'outillage de la session.** Au début de L0, vérifier que la session dispose de Docker (ou d'un PostgreSQL local), de Node 24 et de Go.

## 4. Ordre recommandé

1. **L0 → L1 → L2 → L3** : entièrement faisables, et c'est le cœur le plus sensible (auth et argent).
2. **L6 → L7** (jeux) : entièrement faisables, ils ne dépendent que du grand livre, pas de SasPay.
3. **L4 → L5** en local, marqués « non validés en sandbox ».
4. **L8**, puis **L9** pour la partie faisable.
5. **Quand les comptes existent** : remplir le doc 14 § 10, activer le déploiement staging, repasser les tests sandbox de L4 et L5, terminer L9.

> ⚠️ **Décision en attente :** l'ordre ci-dessus place L6 et L7 **avant** L4 et L5, contrairement au doc 17. À confirmer par le porteur du projet ; sinon, on garde l'ordre strict du doc 17. Si l'inversion est validée, l'inscrire dans le doc 17.

## 5. Prochaine étape

L0 à L5 sont terminés en local + CI (L4 et L5 non validés en sandbox). Le porteur du projet a fourni ses montants le 7/12/2026.

- **L4 — terminé le 7/12/2026 en local + CI, scénarios sandbox non validés (I-10)** : `docs/specs/08-paiements-saspay.md` (partie dépôt), copie de la doc SasPay dans `docs/vendor/saspay/` (récupérée de `docs.saspay.me`, le 7/12/2026), compléments 04 § 2 quater (`deposits`, `webhook_events`), 05 § 3 quater, 11 § 2 quater (Caisse → Dépôt), 13 § V4 ter, 14 (crons, secrets, I-14). **Valeurs reçues :** dépôt minimum **2 000 XOF**, maximum **1 000 000 XOF**. **Décisions du doc 08 § 14 : D-1 à D-4, D-6 à D-8 et D-10 validées le 7/12/2026 (D-1 : le joueur saisit le numéro à débiter ; D-2 : pas d'estimation de frais ; domaine `vinvest.win`) ; D-5 et D-9 validées à leur tour (7/12/2026)** : le code de L4 a été écrit. **Réalisé :** migration `deposits` + `webhook_events`, adaptateur `providers/saspay`, `tools/fake-saspay` (port 8788), module `deposits` (options, création, `settleDeposit`, rafraîchissement, webhook + file + consommateur, crons de réconciliation, d'expiration et de rapprochement), écrans `/caisse/depot` et `/caisse/depot/[id]`, lien « Déposer » du portefeuille, tests d'API, tests unitaires du front et E2E (`depot.spec.ts` : BF Moov/Orange, CI Wave, SN Wizall, NE Airtel). **Reste :** rejouer les scénarios `…0/1/2/9` en sandbox (clés I-10) ; domaine de staging à confirmer (`vinbet.vinvest.win` est celui de la production).
- **L5 — terminé le 7/12/2026 en local + CI, non validé en sandbox (I-11)** : doc 08 §§ 16 à 27 (retraits, relais, décisions W-1 à W-9), compléments 04 § 2 quinquies (`withdrawals`, step-up), 05 § 3 quinquies, 06 § 6 bis, 11 § 2 quinquies, 13 § V4 quater, 14 §§ 4 et 8. Décisions W-1 à W-9 validées sans modification. **Réalisé :** migration `withdrawals` + step-up de `otp_challenges`, relais Go (`apps/payout-relay` : ordres signés, journal, plafonds), faux SasPay (payouts) et faux relais, client du relais côté Worker, module `withdrawals` (options, step-up, création, approbation, envoi, règlement, file, crons, rapprochement), script d'approbation `tools/scripts/withdrawals.mjs`, écrans `/caisse/retrait` et `/caisse/retrait/[id]`, bouton « Retirer » du portefeuille, tests d'API (402 au total), tests Go et E2E (`retrait.spec.ts`). Les écarts avec le texte validé sont dans le doc 08 § 28. **Reste :** VPS, IP déclarée chez SasPay, scan de ports, test sandbox (clé `PAYOUT`, I-11).
- **L6 — terminé le 8/12/2026 (en local + CI), docs validés le 8/12/2026** : [09 (socle des jeux)](09-socle-jeux.md), [10/envol (fiche complète)](10-jeux/envol.md), compléments 04 § 2 sexies (`game_rounds`, `bets`, `games.config`), 05 § 3 sexies, 11 § 2 sexies, 13 § V4 quinquies, 14. Décisions G-1 à G-10 et E-1 à E-10 validées sans modification. (Rappel de la rédaction initiale : **Valeurs déjà reçues (7/12/2026), à reprendre dans ces docs :** mise minimum **250 XOF**, mise maximum **500 000 XOF**, RTP d'Envol **97 %** (le message disait « L7 » : Envol relève de L6, à confirmer). **Reste à décider :** le gain maximum par pari, et si les bornes de mise valent pour les 5 jeux. *Fixés par G-1 et G-2 du doc 09 (paiement maximal 5 000 000 XOF).*)

- **L7 — docs soumis le 11/12/2026** : [09 § 14](09-socle-jeux.md) (paire de graines par joueur, pari instantané en une transaction, mise maximale effective, parties `mines`), fiches complètes des 4 jeux ([10-jeux](10-jeux/00-index.md)), compléments 04 § 2 septies, 05 § 3 septies, 07 (I6c), 11 § 2 septies, 13 § V4 sexies, 14. **Valeurs proposées (à valider) :** Pile ou Face ×1,94 (97,00 %) ; Dés Duel 2 dés, égalité = mise rendue, ×1,93 (96,89 %) ; La Roue 50 segments, ×0 à ×10 (97,00 %) ; Chasse au trésor 5 × 5, 1/3/5/10 pièges (≤ 97 %, ≥ 96,25 % par palier) ; mise 250 à 500 000, paiement max. 5 000 000 pour les 4. **Reste :** validation, puis code.

## 6. Suivi

Mettre à jour cette colonne à la fin de chaque lot.

| Lot | État |
|---|---|
| L0 | **terminé le 6/12/2026 — en local + CI** (déploiement staging en attente du § 10 du doc 14) |
| L1 | **terminé le 6/12/2026 — en local + CI** (reste : vrais SMS I-08, vraies clés Turnstile I-09, déploiement staging) |
| L2 | **terminé le 6/12/2026 — en local + CI** (docs 04, 05, 10, 11 validés le 6/12/2026) |
| L3 | **terminé le 7/12/2026 — en local + CI** (docs 07, 04 § 2 ter, 05 § 3 ter, 11 § 2 ter validés le 6/12/2026 ; reste : `REVOKE` du rôle applicatif à la création de l'infrastructure, I-06) |
| L4 | **terminé le 7/12/2026 — en local + CI**, contre le faux SasPay ; **scénarios sandbox non validés** (clés I-10) ; reste aussi le domaine de staging (I-14 : `vinvest.win` fourni, sous-domaine staging à confirmer) |
| L5 | **terminé le 7/12/2026 — en local + CI**, contre le faux SasPay et le faux relais ; **non validé en sandbox** (VPS, IP, clé `PAYOUT` : I-11) |
| L6 | **terminé le 8/12/2026 — en local + CI** ; Envol `coming_soon` (E-10) |
| L7 | **terminé en local + CI le 12/12/2026** (docs validés : 09 § 14, 10/* ×4, compléments 04/05/07/11/13/14) ; les 4 jeux restent `coming_soon` (J-12) |
| L8 | à faire |
| L9 | à faire |
