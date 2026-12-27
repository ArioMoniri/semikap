"""Draw the README and site download buttons as SVG files.

Run from the repository root, with fontTools and brotli installed:

    pip install fonttools brotli
    python3 scripts/make-buttons.py

The text is drawn as outlines from Inter (the app's typeface, OFL-1.1, read
from node_modules/@fontsource-variable/inter), so a button looks the same in
every browser and in GitHub's image proxy, which loads no web fonts.

Writes docs/assets/buttons/<id>-light.svg and <id>-dark.svg for each button in
site/downloads.json. "light" is for a light page (near-black button),
"dark" for a dark page (black button with a visible edge).
"""

import json
import pathlib

from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

ROOT = pathlib.Path(__file__).resolve().parents[1]
FONT = ROOT / "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"
OUT = ROOT / "docs/assets/buttons"

# Geometry, in CSS pixels. The site's .dl button (site/style.css) uses the same numbers.
HEIGHT = 44
RADIUS = 9
PAD_LEFT = 12
ICON = 20
GAP = 10
PAD_RIGHT = 15
TOP = dict(size=10, weight=500, baseline=18.5)
BOTTOM = dict(size=17, weight=650, baseline=35)

# App design tokens (src/index.css).
THEMES = {
    # Light page: the app's light-mode text colour as the button.
    "light": dict(fill="#14161F", edge=None, top="#C9CCD6", bottom="#FFFFFF", icon="#FFFFFF"),
    # Dark page: black, with --border-control as the edge so it reads on #0d1117.
    "dark": dict(fill="#000000", edge="#6670A0", top="#A3A1B0", bottom="#E6E7EC", icon="#E6E7EC"),
}

ICON_PATH = "M10 3.5V13 M5.8 9 10 13.2 14.2 9 M4 16.5H16"


def instance(weight):
    font = TTFont(FONT)
    return instantiateVariableFont(font, {"wght": weight})


def text_path(font, text, size, x, baseline):
    """Return (svg path data, advance width in px) for one line of text."""
    cmap = font.getBestCmap()
    glyphs = font.getGlyphSet()
    hmtx = font["hmtx"]
    scale = size / font["head"].unitsPerEm
    pen = SVGPathPen(glyphs)
    cursor = 0.0
    for ch in text:
        name = cmap[ord(ch)]
        tpen = TransformPen(pen, (scale, 0, 0, -scale, x + cursor, baseline))
        glyphs[name].draw(tpen)
        cursor += hmtx[name][0] * scale
    return pen.getCommands(), cursor


def fmt(d):
    # Two decimals are enough at this size and keep the files small.
    out, num = [], ""
    for c in d:
        if c in "0123456789.-":
            num += c
            continue
        if num:
            out.append(f"{float(num):.2f}".rstrip("0").rstrip("."))
            num = ""
        out.append(c)
    if num:
        out.append(f"{float(num):.2f}".rstrip("0").rstrip("."))
    return "".join(out)


def main():
    downloads = json.loads((ROOT / "site/downloads.json").read_text())["primary"]
    top_font = instance(TOP["weight"])
    bottom_font = instance(BOTTOM["weight"])
    OUT.mkdir(parents=True, exist_ok=True)
    tx = PAD_LEFT + ICON + GAP
    for item in downloads:
        top_d, top_w = text_path(top_font, item["top"], TOP["size"], tx, TOP["baseline"])
        bot_d, bot_w = text_path(bottom_font, item["bottom"], BOTTOM["size"], tx, BOTTOM["baseline"])
        width = round(tx + max(top_w, bot_w) + PAD_RIGHT)
        iy = (HEIGHT - ICON) / 2
        for theme, c in THEMES.items():
            edge = (
                f'<rect x=".5" y=".5" width="{width - 1}" height="{HEIGHT - 1}" rx="{RADIUS - 0.5}" '
                f'fill="none" stroke="{c["edge"]}"/>'
                if c["edge"]
                else ""
            )
            svg = (
                f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{HEIGHT}" '
                f'viewBox="0 0 {width} {HEIGHT}" role="img" aria-label="{item["label"]}">'
                f'<title>{item["label"]}</title>'
                f'<rect width="{width}" height="{HEIGHT}" rx="{RADIUS}" fill="{c["fill"]}"/>{edge}'
                f'<path transform="translate({PAD_LEFT} {iy})" d="{ICON_PATH}" fill="none" '
                f'stroke="{c["icon"]}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>'
                f'<path fill="{c["top"]}" d="{fmt(top_d)}"/>'
                f'<path fill="{c["bottom"]}" d="{fmt(bot_d)}"/>'
                "</svg>\n"
            )
            (OUT / f'{item["id"]}-{theme}.svg').write_text(svg)
            print(f'{item["id"]}-{theme}.svg  {width}x{HEIGHT}')


if __name__ == "__main__":
    main()
