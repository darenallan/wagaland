# Logo VinBet — style 1 (wordmark « VINBET. »)

Famille de logos **vectorielle et reproductible**. Les lettres sont des contours de Space Grotesk Bold (licence SIL OFL 1.1, voir `fonts/`), le point est un cercle dessiné.

| Fichier (dist/) | Usage |
|---|---|
| `vinbet-wordmark-encre.svg` | Thème actuel : lettres Ivoire `#F4EFE6`, point Citron `#C8F53C` |
| `vinbet-wordmark-indigo.svg` | Thème C : lettres Lavande `#ECEAF8`, point Corail `#FF6F59` |
| `vinbet-wordmark-themable.svg` | À **inclure en ligne** dans la page : prend `--vb-text` et `--vb-accent` du thème actif |
| `vinbet-wordmark-mono-ink.svg` / `-mono-white.svg` | Une seule couleur : surfaces claires, impression, tampon / sur photo ou fond coloré |
| `vinbet-avatar-*.svg`, `*.png`, `favicon-*.ico` | Pastille « V. » : avatar, favicon, icône d'app |

> `vinbet-wordmark-themable.svg` ne s'adapte **que** s'il est inline (`<svg>` dans le HTML) : via `<img src>` les variables CSS de la page ne s'appliquent pas. Utiliser alors les variantes `encre` / `indigo`.

## Règles d'usage
- Zone de protection : au moins la hauteur du point (≈ 30 % de la hauteur des capitales) de chaque côté.
- Taille minimale : 80 px de large pour le wordmark ; en dessous, utiliser la pastille « V. ». À 16 px (favicon) le point devient très petit : tester sur l'écran réel.
- Jamais d'ombre, dégradé ni contour. Pas de point Citron/Corail sur fond clair (contraste insuffisant) : utiliser `mono-ink`, ou la version « themable » dans une surface claire (`data-surface="light"`), où le point prend la couleur du texte via `--vb-logo-dot`.

## Régénérer
```bash
python -m venv .venv && . .venv/bin/activate && pip install fonttools uharfbuzz brotli pillow
python build_logo.py      # SVG
node export_png.cjs       # PNG (Chromium via Playwright)
python make_ico.py        # favicons
```
