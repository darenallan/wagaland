# 07 — Deux thèmes et test A/B 50 / 50

Décision : tester le **thème actuel (« encre »)** contre la **piste C (« indigo »)**. Chaque visiteur voit un seul thème, de façon stable.

## Ce qui est livré (dans `vinbet/themes/`)
| Fichier | Rôle |
|---|---|
| `themes.css` | Tokens des deux thèmes (`--vb-bg`, `--vb-text`, `--vb-accent`…) et composants de base (bouton principal, états, focus, erreur) |
| `ab-theme.js` | Attribution 50 / 50 persistante, avant le premier affichage, sans dépendance |
| `demo.html` | Page de démonstration (logo inline, CTA, cartes, résultat de session, erreur, pied de page) |
| `test-ab.cjs` | Tests de l'attribution (`node test-ab.cjs`) |

Intégration : `<link rel="stylesheet" href="themes.css">` puis `<script src="ab-theme.js"></script>` **synchrone dans le `<head>`**. Toute couleur doit passer par les tokens.

## Comment fonctionne l'attribution
Priorité : 1) `?vb_theme=encre|indigo` (QA, non persistant, hors expérience) → 2) attribution **serveur** (`<html data-theme="…" data-theme-server>`) → 3) cookie `vb_theme` existant → 4) tirage aléatoire cryptographique 50 / 50, stocké 90 jours (`SameSite=Lax`, `Secure` en HTTPS).
Sans consentement : thème actuel, **aucun cookie**, visiteur **hors expérience** (réglable via `VB_AB_CONFIG.requireConsent`).

## Vérifié
- **Simulation** (100 000 visites) : 49,9 % en « indigo » (écart non significatif, z = −0,5). Persistance, mode QA, consentement, attribution serveur, cookie invalide : 6 tests OK.
- **Navigateur réel** (Chromium) : 40 visiteurs neufs, répartition 24 / 16 (variation normale sur 40), thème conservé après rechargement 40 / 40, aucun cookie sans consentement.
- **Contrastes calculés** pour les deux thèmes : texte ≥ 12,9 : 1 · secondaire ≥ 6,1 : 1 · libellé de CTA ≥ 6,3 : 1 (4,9 : 1 à l'état actif de « indigo ») · accent / fond ≥ 5,6 : 1 · erreur ≥ 6,5 : 1.

## À faire avant la mise en production (non fait, hors de ce dépôt)
1. **Mesure** : joindre `VB_AB.theme` et `VB_AB.experiment` à **tous** les événements, et n'analyser que les visiteurs où `VB_AB.inExperiment()` est vrai. Aucun outil de mesure n'est branché ici.
2. **Attribution côté serveur** pour les comptes connectés (même thème sur tous leurs appareils). Une attribution cookie seule change de thème d'un appareil à l'autre.
3. **Consentement** (décision du 6/12/2026 : **pas de consentement préalable**, test ouvert à tous ; `requireConsent=false` via `vb-ab-config.js`) : le stockage d'un identifiant d'expérience peut exiger un consentement selon votre pays (ePrivacy/RGPD). À valider avec votre conseil juridique ; le défaut est prudent.
4. **Taille et durée** : calculer la taille d'échantillon avant de lancer (elle dépend de votre trafic et de l'écart attendu) ; ne pas arrêter dès qu'un résultat paraît favorable ; couvrir au moins plusieurs cycles hebdomadaires.
5. **Interrupteur d'arrêt** : possibilité de désactiver l'expérience et de forcer « encre » pour tous.

## Mesures recommandées (confort et jeu responsable, pas seulement conversion)
| Type | Exemples |
|---|---|
| Clarté / confiance | Réussite de tâches (trouver un jeu, déposer, ouvrir ses limites), temps et erreurs, abandons de formulaire |
| Parcours | Inscription, premier dépôt, clics sur le CTA principal |
| **Garde-fous** | Usage des outils de limites et de pause, plaintes/contacts support, distribution de la durée de session |
Règle : **ne pas retenir un thème parce qu'il fait jouer plus longtemps ou plus**. Un thème qui améliore la conversion mais dégrade les garde-fous ne doit pas être retenu.

## Limites
- Un test visuel mesure la **perception et la clarté**, pas l'effet « d'une couleur » en soi (voir document 05).
- Un thème plus engageant peut aussi mesurer un surcroît de risque : à surveiller, pas à viser.
- Le thème « indigo » : erreur en rose `#FF9FB0` (distincte du corail) ; l'icône et le texte restent obligatoires.
- Un thème clair dérivé (caisse, légal) n'est pas défini ici.
