#!/usr/bin/env python3
"""Génère la famille de logos VinBet (style 1 : wordmark « VINBET. ») en SVG vectoriel.

Les lettres sont des contours de Space Grotesk Bold (SIL OFL 1.1, voir fonts/), convertis en tracés :
aucune police n'est nécessaire à l'affichage. Le point final est un cercle dessiné, couleur d'accent.
Usage : python build_logo.py   (sorties dans dist/)
"""
import io
from pathlib import Path

import uharfbuzz as hb
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont

HERE = Path(__file__).parent
OUT = HERE / "dist"
FONT = HERE / "fonts" / "space-grotesk-latin-700-normal.woff2"
TRACK = 0.0            # approche globale, en em (entre les lettres)
PAIR_KERN = {("N", "B"): 0.05, ("B", "E"): 0.01}   # corrections optiques, en em : les empattements N/B se touchaient
DOT_SCALE = 1.12       # diamètre du point = côté du point de la police x DOT_SCALE
DOT_GAP = 0.0          # espace supplémentaire avant le point, en em
PAD = 0.07             # marge de sécurité autour du tracé, en em

# Thèmes : (texte, accent). « encre » = thème actuel, « indigo » = thème C.
THEMES = {
    "encre":  {"text": "#F4EFE6", "accent": "#C8F53C", "bg": "#0E1B2C"},
    "indigo": {"text": "#ECEAF8", "accent": "#FF6F59", "bg": "#17163A"},
}
INK = "#0E1B2C"        # monochrome pour surfaces claires
WHITE = "#FFFFFF"


def load():
    tt = TTFont(FONT)
    tt.flavor = None
    buf = io.BytesIO()
    tt.save(buf)
    return tt, hb.Font(hb.Face(hb.Blob(buf.getvalue())))


def shape(tt, hbfont, text):
    upem = tt["head"].unitsPerEm
    buf = hb.Buffer()
    buf.add_str(text)
    buf.guess_segment_properties()
    hb.shape(hbfont, buf, {"kern": True, "liga": False})
    order = tt.getGlyphOrder()
    gs = tt.getGlyphSet()
    x = 0.0
    items = []
    n = len(buf.glyph_infos)
    for i, (info, pos) in enumerate(zip(buf.glyph_infos, buf.glyph_positions)):
        name = order[info.codepoint]
        items.append((name, x + pos.x_offset))
        extra = 0.0
        if i < n - 1:
            extra = TRACK + PAIR_KERN.get((text[i], text[i + 1]), 0.0)
        x += pos.x_advance + extra * upem
    return upem, gs, items


def compose(text="VINBET.", with_dot=True):
    """Retourne (chemins des lettres, (cx, cy, r) du point ou None, bbox) en unités de police, y vers le bas."""
    tt, hbfont = load()
    upem, gs, items = shape(tt, hbfont, text)
    letters, dot = [], None
    minx = miny = 1e9
    maxx = maxy = -1e9

    def grow(b):
        nonlocal minx, miny, maxx, maxy
        minx, maxx = min(minx, b[0]), max(maxx, b[2])
        miny, maxy = min(miny, -b[3]), max(maxy, -b[1])

    for idx, (name, x) in enumerate(items):
        is_dot = with_dot and text[idx] == "."
        bp = BoundsPen(gs)
        gs[name].draw(bp)
        if bp.bounds is None:
            continue
        x0, y0, x1, y1 = bp.bounds
        if is_dot:
            side = max(x1 - x0, y1 - y0) * DOT_SCALE
            cx = x + (x0 + x1) / 2 + DOT_GAP * upem
            cy = -side / 2                    # le cercle repose sur la ligne de base (y vers le bas)
            dot = (cx, cy, side / 2)
            minx, maxx = min(minx, cx - side / 2), max(maxx, cx + side / 2)
            miny, maxy = min(miny, cy - side / 2), max(maxy, cy + side / 2)
            continue
        sp = SVGPathPen(gs, ntos=lambda v: f"{v:.1f}".rstrip("0").rstrip("."))
        gs[name].draw(TransformPen(sp, (1, 0, 0, -1, x, 0)))
        letters.append(sp.getCommands())
        grow((x0 + x, y0, x1 + x, y1))
    return letters, dot, (minx, miny, maxx, maxy), upem


def svg(letters, dot, bbox, upem, text_fill, dot_fill, *, title="VinBet", extra_defs=""):
    pad = PAD * upem
    minx, miny, maxx, maxy = bbox
    vb = (minx - pad, miny - pad, (maxx - minx) + 2 * pad, (maxy - miny) + 2 * pad)
    d = "".join(letters)
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{vb[0]:.0f} {vb[1]:.0f} {vb[2]:.0f} {vb[3]:.0f}" role="img" aria-label="{title}">',
        f"<title>{title}</title>",
        f'<path fill="{text_fill}" d="{d}"/>',
    ]
    if dot:
        parts.append(f'<circle fill="{dot_fill}" cx="{dot[0]:.1f}" cy="{dot[1]:.1f}" r="{dot[2]:.1f}"/>')
    parts.append("</svg>")
    return "\n".join(parts) + "\n"


def avatar(theme, size=1024):
    """Pastille carrée « V. » (favicon, avatar, icône d'app)."""
    letters, dot, bbox, upem = compose("V.")
    minx, miny, maxx, maxy = bbox
    w, h = maxx - minx, maxy - miny
    target = size * 0.52
    k = target / w
    tx = size / 2 - (minx + w / 2) * k
    ty = size / 2 - (miny + h / 2) * k
    t = THEMES[theme]
    d = "".join(letters)
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" role="img" aria-label="VinBet">\n'
        f"<title>VinBet</title>\n"
        f'<rect width="{size}" height="{size}" rx="{size * 0.22:.0f}" fill="{t["bg"]}"/>\n'
        f'<g transform="translate({tx:.1f} {ty:.1f}) scale({k:.5f})">'
        f'<path fill="{t["text"]}" d="{d}"/>'
        f'<circle fill="{t["accent"]}" cx="{dot[0]:.1f}" cy="{dot[1]:.1f}" r="{dot[2]:.1f}"/></g>\n</svg>\n'
    )


def main():
    OUT.mkdir(exist_ok=True)
    letters, dot, bbox, upem = compose("VINBET.")
    files = {}
    for name, t in THEMES.items():
        files[f"vinbet-wordmark-{name}.svg"] = svg(letters, dot, bbox, upem, t["text"], t["accent"])
    # Version thémable : s'adapte aux variables CSS du thème quand le SVG est en ligne dans la page.
    files["vinbet-wordmark-themable.svg"] = svg(
        letters, dot, bbox, upem, "var(--vb-text, #F4EFE6)", "var(--vb-logo-dot, var(--vb-accent, #C8F53C))")
    files["vinbet-wordmark-mono-ink.svg"] = svg(letters, dot, bbox, upem, INK, INK)
    files["vinbet-wordmark-mono-white.svg"] = svg(letters, dot, bbox, upem, WHITE, WHITE)
    for name in THEMES:
        files[f"vinbet-avatar-{name}.svg"] = avatar(name)
    for fname, content in files.items():
        (OUT / fname).write_text(content, encoding="utf-8")
    print("écrit :", ", ".join(sorted(files)))
    print("bbox (unités police):", [round(v) for v in bbox], "upem", upem, "point", [round(v, 1) for v in dot])


if __name__ == "__main__":
    main()
