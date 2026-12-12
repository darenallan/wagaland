# 08 — Logo style 1 : outils, prompt et itération

## 1. Les outils installés peuvent-ils créer les logos ?
**Non pour la génération d'images IA, oui pour ce logo avec une autre méthode (déjà faite).**

| Outil | Verdict |
|---|---|
| **ComfyUI** (installé) | **Ne peut pas générer pour l'instant** : aucun modèle installé, pas de GPU, et le téléchargement de modèles est bloqué (Hugging Face, CivitAI). |
| Même avec un modèle | **Déconseillé pour le logo final** : lettres souvent fausses, couleurs approximatives, résultat en pixels (pas en vecteur), non reproductible. Utile seulement pour explorer des ambiances. |
| **OpenKatana** (installé) | Outil de montage et d'animation vidéo, pas de conception de logo. Utile **ensuite** : animation du logo (par exemple pulsation du point), intro vidéo, export MP4. |

**Ce que j'ai fait à la place** (réalisé et vérifié) : pipeline vectoriel avec `fonttools`, HarfBuzz et Chromium (Playwright). Livré dans `vinbet/brand/logo/` : wordmark pour les deux thèmes, version « themable » (inline), monochromes, pastille « V. », PNG, favicons. Voir `brand/logo/README.md`.

**Limite honnête** : les lettres viennent d'une police ouverte (Space Grotesk Bold, licence OFL) ; seul le point est dessiné. C'est propre et cohérent, mais **peu protégeable comme marque** et non unique. Pour un logo distinctif, personnaliser les lettres (par exemple le V et le B) ou le faire redessiner par un graphiste.

### Outils supplémentaires (selon votre ambition)
| Besoin | Outil | Remarque |
|---|---|---|
| Retoucher les nœuds / personnaliser les lettres | **Inkscape** (gratuit) ou **Figma** | Figma est accessible via le connecteur de cette session si votre compte est connecté |
| Optimiser les SVG | `svgo` (npm) | Léger |
| Exploration IA de pistes (hors dépôt) | Recraft (sortie vectorielle), Ideogram, Midjourney | **Comptes payants** : à votre décision, je n'utilise aucune API payante |
Pour d'autres formats (empilé, bannière, image de partage), je peux les ajouter au script, sans nouvel outil.

## 2. Prompt prêt à l'emploi (générateurs d'images IA)
À coller dans Recraft / Ideogram / Midjourney. En anglais, car les générateurs suivent mieux l'anglais. Joindre `dist/vinbet-wordmark-encre-1600.png` comme **image de référence** si l'outil l'accepte.

```
Flat vector brand logotype, the word "VINBET" in uppercase followed by a solid circular full stop.
Typeface character: bold geometric grotesque with slightly squared curves, tight but open spacing,
cap-height proportions like Space Grotesk Bold; the letters N and B must not touch.
The full stop is a perfect solid circle, about 30% of the cap height, sitting on the baseline,
and it is the only accent element.
Exactly two flat colors: letters in warm ivory #F4EFE6, the circular full stop in lime #C8F53C,
on a flat solid background #0E1B2C. Centered, wide horizontal lockup, generous empty margin around it.
Clean vector shapes, perfectly sharp edges, flat design, minimalist, premium, modern, calm and trustworthy.
No gradients, no shadows, no glow, no 3D, no bevel, no outline, no texture, no mockup.
No casino clichés: no dice, no cards, no coins, no chips, no crown, no stars, no flames.
No extra text, no tagline, no symbol, no icon, no watermark.
```
**Variante 2 (thème C)** : même prompt, avec lettres `#ECEAF8`, point `#FF6F59`, fond `#17163A`.
**Variante pastille** : « the letter V followed by the same solid circular full stop, centered in a rounded-square tile, same two colors ».
**Negative prompt** (outils qui en proposent) : `gradient, shadow, glow, 3d, bevel, outline, texture, mockup, dice, cards, coins, chips, crown, stars, flames, extra text, tagline, watermark, blurry, low contrast, misspelled`.

## 3. Pourquoi ce prompt s'adapte aux deux thèmes
- **Deux aplats seulement** : une couleur de texte neutre et **un** accent séparé (le point). Pour passer d'un thème à l'autre il suffit de changer ces deux valeurs : aucun dégradé ni effet à refaire.
- Le logo s'appuie sur la **relation texte / accent** des deux thèmes (Ivoire + Citron, Lavande + Corail), pas sur une couleur unique.
- Les deux fonds sont sombres, donc la même forme fonctionne. Pour les surfaces claires : version monochrome Encre (voir `brand/logo/README.md`).
- Contrastes calculés : point / fond 13,7 : 1 (encre) et 6,3 : 1 (indigo).

## 4. Consignes de cadrage et d'itération
**Cadrage** : demander un lockup horizontal large, un fond plat uni, sans mise en scène. Générer d'abord le thème « encre », puis recolorer ou régénérer pour « indigo ».
**Itération** (changer un seul paramètre à la fois) :
1. Espacement : « slightly more open letter spacing » ou « tighter ».
2. Épaisseur : « one step bolder » ou « medium weight ».
3. Point : « slightly smaller dot » (par exemple 25 % de la hauteur des capitales).
4. Caractère : « more geometric / rounder curves » ou « more squared, technical ».
**Critères d'acceptation** (à vérifier sur le résultat) :
- Le mot est exact : V I N B E T, sans lettre déformée ; N et B ne se touchent pas.
- Exactement deux couleurs, aplats nets, aucun effet.
- Le point est un cercle parfait, seul élément d'accent.
- Lisible à 80 px de large et en niveaux de gris ; le point reste visible.
- Aucun symbole de casino.
**Après génération** : l'image est en pixels. La **redessiner en vectoriel** (Inkscape, Figma ou le script de `brand/logo/`), sinon pas de livraison propre ; ne jamais utiliser directement un PNG IA comme logo final. Vérifier l'absence de ressemblance avec une marque existante (recherche d'antériorité, hors de mon périmètre).
