# 04 — Audit critique de la palette initiale (Encre Marine · Ivoire Sable · Signal Citron)

> Méthode : j'ai mesuré ma propre livraison (script sur l'artefact et calculs de contraste WCAG), puis confronté mes choix aux sources du document 05.
> Légende : **[Fait]** mesuré ou sourcé · **[Hypothèse]** interprétation de DA/marketing · **[Limite]** ce que je ne sais pas.

## Verdict en bref
La palette est **cohérente et accessible**, mais **moins rigoureuse que je ne l'ai présentée**, et **moins distinctive** qu'elle n'en a l'air.
Trois de mes affirmations ne tiennent pas : « 2 + 1 strict », « 60/30/10 » et « pas de rouge/vert = plus responsable ».

## 1. La règle 2 + 1 est-elle respectée ? Non, pas strictement
| # | Constat | Type | Gravité |
|---|---|---|---|
| 1 | L'artefact utilisait **13 valeurs HEX distinctes** (script de comptage). Les docs listent 7 tokens + 2 états. En réalité : 2 couleurs structurantes + 1 accent **+ une rampe de tons bleutés (`#16283D`, `#2A4260`, `#9AA7B8`…) + un corail d'erreur (`#FF8A7A`)**. Parler de « tons dérivés » ne change pas le fait qu'il y a plus de 3 teintes à l'écran. | Fait | Moyenne |
| 2 | **Deux CTA Citron sur le même écran** (« S'inscrire » dans l'en-tête et « Jouer maintenant » dans le hero), alors que ma règle 1 dit « un seul CTA Citron par écran ». | Fait | Haute (je ne respecte pas ma propre règle) |
| 3 | Le Citron apparaît aussi **hors CTA** : pastille « Live », bouton de carte au survol, et surtout **les logos** (le style 2 est un grand losange Citron). L'accent n'est donc pas « réservé aux CTA ». | Fait | Moyenne |
| 4 | « 60 / 30 / 10 » est **fictif en mode sombre** : l'Ivoire n'y sert presque que de couleur de texte (quelques % de surface), pas 30 %. La barre de répartition de l'artefact est un objectif, pas une mesure. | Fait (sur la maquette) / Hypothèse (sur le site réel) | Moyenne |

**Conclusion sur la règle :** elle est *efficace comme principe* (un point focal clair) mais *dérive* dans l'exécution. Il faut la reformuler honnêtement : **« 2 couleurs de marque + 1 accent + une rampe neutre + des couleurs fonctionnelles »**, avec un budget et une règle d'exclusivité de l'accent.

## 2. Points faibles de la palette elle-même
1. **Éblouissement potentiel du Citron.** [Fait] Luminance relative du Citron ≈ 0,78 contre ≈ 0,011 pour l'Encre (13,7 : 1, saturation ≈ 90 %). Sur un bouton plein-largeur mobile, de nuit, c'est un très gros aplat lumineux. [Limite] Je n'ai trouvé **aucune étude** sur l'éblouissement d'un accent précis ; c'est une alerte de prudence, pas un résultat.
2. **Sombre uniquement : choix non démontré.** [Fait] La littérature est partagée : un résumé NN/g d'une étude conclut que la polarité positive (texte sombre sur fond clair) est meilleure pour l'acuité et la relecture, y compris la nuit ; d'autres études sur tablette trouvent un effet de fatigue variable ou nul. Les affirmations sur l'astigmatisme (texte clair « bavant » sur fond sombre) proviennent surtout de presse grand public, pas d'essais contrôlés. Voir document 05.
3. **Banalité / familiarité.** [Hypothèse] « Fond très sombre + accent néon » est un code courant du numérique et du jeu (les contenus de design de casino décrivent souvent une base sombre avec or, bleu ou néon). Le Citron sur Encre est propre mais **reconnaissable comme tendance**, pas comme signature. [Limite] Source = contenus SEO/affiliés, valeur probante faible ; je n'ai pas fait d'étude de marché systématique.
4. **Crédibilité ambiguë.** [Hypothèse] Le néon sur sombre peut se lire « crypto/offshore » pour certains publics, et « moderne » pour d'autres. Aucune donnée ici ne tranche.
5. **Pas assez « casino » ?** [Hypothèse] L'absence de chaleur (or, cuivre, rouge) peut réduire la perception d'exclusivité ou de « salon ». C'était un choix assumé de différenciation, mais c'est aussi une prise de risque.

## 3. Une erreur de fond : l'asymétrie gain / perte
Dans le document 01, j'ai écrit : un gain s'affiche en Ivoire gras, une perte en `text-muted`.
**C'est vraisemblablement l'inverse d'une bonne pratique de jeu responsable.**
[Fait] La littérature sur la conception de jeux d'argent signale les « pertes déguisées en gains » et les signaux audiovisuels survalorisant le positif (voir document 05). [Interprétation de ma part] Atténuer visuellement les pertes les rend **moins saillantes que les gains** et va dans le même sens. Je n'ai pas de source mesurant spécifiquement l'effet d'un gris atténué sur les pertes.
**Correction proposée :** gains et pertes au **même poids typographique**, avec **libellé + signe + icône** (« − 20,00 € »), sans dramatiser ni minimiser ; solde net et dépenses de session toujours visibles.
Même point : « pas de rouge/vert » est défendable (daltonisme, sobriété) mais **n'a pas de preuve** d'effet « responsable » ; ce qui compte est le contenu et la saillance de l'information.

## 4. Autres angles morts
- **Marché inconnu.** [Limite] Les significations de couleur varient selon la culture et le contexte (ex. le rouge, lié à la chance dans certains contextes chinois et à l'alerte en Occident ; les résultats varient selon la mesure et la population). Sans marché cible, ma palette est « sans contexte ».
- **Aucun test.** [Limite] Aucun test utilisateur, aucun test sur écrans réels (OLED, faible luminosité), aucune simulation de daltonisme.
- **États de survol/actif** (`#D6FA63`, `#B2DB2B`) : choisis à l'œil.
- **Un seul scénario** : je n'ai pas exploré de variante claire, ni de variante chaude.

## 5. Ce qui tient quand même
- Contrastes calculés corrects (texte ≥ 7 : 1, CTA 13,7 : 1) ; conforme WCAG AA/AAA pour le texte et les composants.
- Principe « un point focal » : cohérent avec ce que disent les sources sur l'**isolement/contraste** (voir 05).
- L'interdit « Citron en texte sur Ivoire » (1,1 : 1) est juste.

## 6. Correctifs minimaux si on garde cette palette
1. Un seul CTA plein par écran ; « S'inscrire » en en-tête passe en contour si « Jouer » est dans le hero.
2. Réserver l'accent aux actions ; logo : accent limité à un petit élément.
3. Atténuer le Citron en grande surface (`#B7E02E` ou version moins saturée) et tester la luminosité mobile.
4. Gains/pertes à poids égal (voir §3).
5. Écrire la règle comme « budget de couleurs » (nombre de teintes, part de l'accent), et **la mesurer sur les vraies pages**.
