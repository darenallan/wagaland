#!/usr/bin/env python3
"""Assemble les favicons .ico (16/32/48) à partir des PNG d'avatar. Lancer après export_png.cjs."""
from pathlib import Path
from PIL import Image
D = Path(__file__).parent / "dist"
for theme in ("encre", "indigo"):
    base = Image.open(D / f"vinbet-avatar-{theme}-512.png").convert("RGBA")
    base.save(D / f"favicon-{theme}.ico", sizes=[(16, 16), (32, 32), (48, 48)])
    print("écrit", f"favicon-{theme}.ico")
