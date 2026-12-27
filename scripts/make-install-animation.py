"""Make the macOS install guide animation (Lottie JSON).

Run from the repository root, with fonttools and brotli (to read Inter's woff2):

    pip install fonttools brotli
    python3 scripts/make-install-animation.py

Writes site/anim/install-mac.json: the installer window's content as the DMG
shows it (src-tauri/dmg/background.svg, the same colours and layout), then a
copy of the TAMIAS icon is dragged along the arrow into the Applications
folder, the folder gives a small drop bounce, and "TAMIAS is installed"
appears. 5 s at 30 fps, made to loop. Frame 0 is the still frame for
prefers-reduced-motion: the window before anything moves.

Written here from scratch; no third-party Lottie files. The icon is drawn from
src-tauri/icons/icon.svg; the folder is a plain stand-in, not Apple's icon. Text
is set in Inter (OFL-1.1, from node_modules/@fontsource-variable/inter) and
turned into outlines, so the animation needs no font at play time.

scripts/render-install-gif.mjs renders it to docs/assets/screenshots/readme-install.gif.
"""

import json
import math
import pathlib
import re

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONF = json.loads((ROOT / "src-tauri/tauri.conf.json").read_text())
DMG = CONF["bundle"]["macOS"]["dmg"]
W = DMG["windowSize"]["width"]
# Finder counts its title bar (about 32 pt) in the window size: the content is 368 pt tall.
H = DMG["windowSize"]["height"] - 32
APP = (DMG["appPosition"]["x"], DMG["appPosition"]["y"])
FOLDER = (DMG["applicationFolderPosition"]["x"], DMG["applicationFolderPosition"]["y"])
ICON = 128
FPS = 30
END = 150
FONT = ROOT / "node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2"

PAPER = "#F5F6F8"
BAND = "#4C74B8"
BAND_EDGE = "#3D62A3"
NAVY = "#0B1D3A"
ACCENT = "#1F62D0"
GUIDE = "#B4C0D6"
ICON_BLUE = "#4B9BFF"


def rgba(hex_colour, a=1):
    h = hex_colour.lstrip("#")
    return [round(int(h[i : i + 2], 16) / 255, 4) for i in (0, 2, 4)] + [a]


def static(v):
    return {"a": 0, "k": v}


EASE = {"i": {"x": [0.4], "y": [1]}, "o": {"x": [0.6], "y": [0]}}


def kf(*pairs, hold=False):
    """Keyframes from (frame, value) pairs, eased in and out."""
    out = []
    for n, (t, v) in enumerate(pairs):
        k = {"t": t, "s": v if isinstance(v, list) else [v]}
        if n < len(pairs) - 1:
            k.update({"h": 1} if hold else EASE)
        out.append(k)
    return {"a": 1, "k": out}


def transform(p=(0, 0), a=(0, 0), s=None, o=None):
    return {
        "a": static([a[0], a[1], 0]),
        "p": p if isinstance(p, dict) else static([p[0], p[1], 0]),
        "s": s if isinstance(s, dict) else static([100, 100, 100]),
        "r": static(0),
        "o": o if isinstance(o, dict) else static(100),
    }


def shape_tr():
    return {
        "ty": "tr",
        "p": static([0, 0]),
        "a": static([0, 0]),
        "s": static([100, 100]),
        "r": static(0),
        "o": static(100),
        "sk": static(0),
        "sa": static(0),
    }


def fill(colour):
    return {"ty": "fl", "c": static(rgba(colour)), "o": static(100), "r": 1}


def stroke(colour, width, dash=None):
    st = {"ty": "st", "c": static(rgba(colour)), "o": static(100), "w": static(width), "lc": 2, "lj": 2, "ml": 4}
    if dash:
        st["d"] = [{"n": "d", "nm": "dash", "v": static(dash[0])}, {"n": "g", "nm": "gap", "v": static(dash[1])}]
    return st


def rect(x, y, w, h, r=0):
    return {"ty": "rc", "p": static([x + w / 2, y + h / 2]), "s": static([w, h]), "r": static(r), "d": 1}


def ellipse(cx, cy, d):
    return {"ty": "el", "p": static([cx, cy]), "s": static([d, d]), "d": 1}


def group(name, items):
    return {"ty": "gr", "nm": name, "it": items + [shape_tr()]}


# ---------------------------------------------------------------- SVG paths --


def arc_to_cubics(x0, y0, rx, ry, phi, large, sweep, x1, y1):
    """SVG elliptical arc to cubic Béziers (SVG spec, appendix F.6)."""
    if rx == 0 or ry == 0:
        return [((x0, y0), (x1, y1), (x1, y1))]
    phi = math.radians(phi)
    cp, sp = math.cos(phi), math.sin(phi)
    dx, dy = (x0 - x1) / 2, (y0 - y1) / 2
    x1p, y1p = cp * dx + sp * dy, -sp * dx + cp * dy
    rx, ry = abs(rx), abs(ry)
    lam = x1p**2 / rx**2 + y1p**2 / ry**2
    if lam > 1:
        rx, ry = rx * math.sqrt(lam), ry * math.sqrt(lam)
    num = rx**2 * ry**2 - rx**2 * y1p**2 - ry**2 * x1p**2
    den = rx**2 * y1p**2 + ry**2 * x1p**2
    coef = math.sqrt(max(0, num / den)) * (-1 if large == sweep else 1)
    cxp, cyp = coef * rx * y1p / ry, -coef * ry * x1p / rx
    cx, cy = cp * cxp - sp * cyp + (x0 + x1) / 2, sp * cxp + cp * cyp + (y0 + y1) / 2

    def ang(ux, uy, vx, vy):
        a = math.atan2(ux * vy - uy * vx, ux * vx + uy * vy)
        return a

    t1 = ang(1, 0, (x1p - cxp) / rx, (y1p - cyp) / ry)
    dt = ang((x1p - cxp) / rx, (y1p - cyp) / ry, (-x1p - cxp) / rx, (-y1p - cyp) / ry)
    if not sweep and dt > 0:
        dt -= 2 * math.pi
    elif sweep and dt < 0:
        dt += 2 * math.pi
    n = max(1, math.ceil(abs(dt) / (math.pi / 2)))
    step = dt / n
    k = 4 / 3 * math.tan(step / 4)
    out = []

    def pt(t):
        return (cx + rx * math.cos(t) * cp - ry * math.sin(t) * sp, cy + rx * math.cos(t) * sp + ry * math.sin(t) * cp)

    def deriv(t):
        return (-rx * math.sin(t) * cp - ry * math.cos(t) * sp, -rx * math.sin(t) * sp + ry * math.cos(t) * cp)

    for i in range(n):
        a, b = t1 + i * step, t1 + (i + 1) * step
        pa, pb, da, db = pt(a), pt(b), deriv(a), deriv(b)
        out.append(((pa[0] + k * da[0], pa[1] + k * da[1]), (pb[0] - k * db[0], pb[1] - k * db[1]), pb))
    return out


def svg_path(d, scale=1.0, dx=0.0, dy=0.0):
    """An SVG path (M L H V C A Z, absolute or relative) as Lottie shapes, one per contour."""
    tokens = re.findall(r"[MmLlHhVvCcAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?", d)
    i = 0
    contours = []  # each: (start, [segments as (c1, c2, end)], closed)
    cur = (0.0, 0.0)
    start = cur
    segs = []
    cmd = None

    def num():
        nonlocal i
        v = float(tokens[i])
        i += 1
        return v

    def finish(closed):
        nonlocal segs
        if segs:
            contours.append((start, segs, closed))
        segs = []

    while i < len(tokens):
        if re.match(r"[A-Za-z]", tokens[i]):
            cmd = tokens[i]
            i += 1
            if cmd in "Zz":
                if cur != start:
                    segs.append((cur, start, start))
                finish(True)
                cur = start
                continue
        rel = cmd.islower()
        ox, oy = cur if rel else (0, 0)
        c = cmd.upper()
        if c == "M":
            finish(False)
            cur = (ox + num(), oy + num())
            start = cur
            cmd = "l" if rel else "L"
        elif c == "L":
            p = (ox + num(), oy + num())
            segs.append((cur, p, p))
            cur = p
        elif c == "H":
            p = ((ox if rel else 0) + num(), cur[1])
            segs.append((cur, p, p))
            cur = p
        elif c == "V":
            p = (cur[0], (oy if rel else 0) + num())
            segs.append((cur, p, p))
            cur = p
        elif c == "C":
            c1 = (ox + num(), oy + num())
            c2 = (ox + num(), oy + num())
            p = (ox + num(), oy + num())
            segs.append((c1, c2, p))
            cur = p
        elif c == "A":
            rx, ry, phi, large, sweep = num(), num(), num(), num(), num()
            p = (ox + num(), oy + num())
            segs.extend(arc_to_cubics(cur[0], cur[1], rx, ry, phi, int(large), int(sweep), p[0], p[1]))
            cur = p
    finish(False)
    return [bezier(st, sg, cl, scale, dx, dy) for st, sg, cl in contours]


def bezier(start, segs, closed, scale=1.0, dx=0.0, dy=0.0):
    """Lottie path from a start point and cubic segments (c1, c2, end)."""
    T = lambda p: (p[0] * scale + dx, p[1] * scale + dy)  # noqa: E731
    v = [T(start)]
    ins = [(0, 0)]
    outs = []
    for c1, c2, end in segs:
        c1, c2, end = T(c1), T(c2), T(end)
        outs.append((c1[0] - v[-1][0], c1[1] - v[-1][1]))
        v.append(end)
        ins.append((c2[0] - end[0], c2[1] - end[1]))
    outs.append((0, 0))
    if closed and len(v) > 1 and math.dist(v[0], v[-1]) < 1e-6:
        ins[0] = ins[-1]
        v, ins, outs = v[:-1], ins[:-1], outs[:-1]
    r = lambda pts: [[round(x, 2), round(y, 2)] for x, y in pts]  # noqa: E731
    return {"ty": "sh", "ks": static({"c": closed, "v": r(v), "i": r(ins), "o": r(outs)})}


# ---------------------------------------------------------------------- Text --


class ContourPen(BasePen):
    def __init__(self, glyphset):
        super().__init__(glyphset)
        self.contours = []
        self.segs = []
        self.start = None

    def _moveTo(self, p):
        self.start = p
        self.segs = []

    def _lineTo(self, p):
        self.segs.append((p, p, p))

    def _curveToOne(self, c1, c2, p):
        self.segs.append((c1, c2, p))

    def _qCurveToOne(self, c, p):
        p0 = self._getCurrentPoint()
        c1 = (p0[0] + 2 / 3 * (c[0] - p0[0]), p0[1] + 2 / 3 * (c[1] - p0[1]))
        c2 = (p[0] + 2 / 3 * (c[0] - p[0]), p[1] + 2 / 3 * (c[1] - p[1]))
        self.segs.append((c1, c2, p))

    def _closePath(self):
        if self.segs and self.segs[-1][2] != self.start:
            self.segs.append((self.start, self.start, self.start))
        self.contours.append((self.start, self.segs))
        self.segs = []

    _endPath = _closePath


_fonts = {}


def font(weight):
    if weight not in _fonts:
        f = TTFont(FONT)
        _fonts[weight] = instancer.instantiateVariableFont(f, {"wght": weight})
    return _fonts[weight]


def text(s, size, weight, cx, baseline, colour, tracking=0.0, name=None):
    """A line of text as filled outlines, centred on cx."""
    f = font(weight)
    upm = f["head"].unitsPerEm
    cmap = f.getBestCmap()
    gs = f.getGlyphSet()
    k = size / upm
    names = [cmap[ord(ch)] for ch in s]
    width = sum(f["hmtx"][g][0] * k for g in names) + tracking * (len(s) - 1)
    x = cx - width / 2
    shapes = []
    for g in names:
        pen = ContourPen(gs)
        gs[g].draw(pen)
        for start, segs in pen.contours:
            flip = lambda p, x=x: (x + p[0] * k, baseline - p[1] * k)  # noqa: E731
            shapes.append(bezier(flip(start), [tuple(flip(q) for q in sg) for sg in segs], True))
        x += f["hmtx"][g][0] * k + tracking
    return group(name or s, shapes + [fill(colour)])


# --------------------------------------------------------------------- Parts --

ICON_SVG = (ROOT / "src-tauri/icons/icon.svg").read_text()


def app_icon():
    """The TAMIAS icon from icon.svg, 128 pt, centred on (0, 0)."""
    k = ICON / 1024
    t = re.search(r'translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)', ICON_SVG)
    tx, ty, ts = (float(v) for v in t.groups())
    mark = []
    for d in re.findall(r'<path fill="#4B9BFF" d="([^"]+)"', ICON_SVG):
        mark += svg_path(d, scale=ts * k, dx=tx * k - ICON / 2, dy=ty * k - ICON / 2)
    tile = rect(100 * k - ICON / 2, 100 * k - ICON / 2, 824 * k, 824 * k, 185 * k)
    return [group("mark", mark + [fill(ICON_BLUE)]), group("tile", [tile, fill(NAVY)])]


def folder_icon():
    """A plain folder with four tiles (a stand-in), 128 pt, centred on (0, 0)."""
    o = -ICON / 2
    tiles = [rect(o + x, o + y, 12, 12, 3) for x, y in ((50, 56), (66, 56), (50, 72), (66, 72))]
    return [
        group("tiles", tiles + [fill("#4E98D6")]),
        group("front", [rect(o + 12, o + 40, 104, 70, 8), fill("#7CC0F2")]),
        group("back", svg_path("M12 30a8 8 0 0 1 8-8h30l10 10h48a8 8 0 0 1 8 8v8H12z", dx=o, dy=o) + [fill("#5AA6E6")]),
    ]


def layer(ind, name, shapes, ks=None, ip=0, op=END):
    return {
        "ddd": 0,
        "ind": ind,
        "ty": 4,
        "nm": name,
        "sr": 1,
        "ks": ks or transform(),
        "ao": 0,
        "shapes": shapes,
        "ip": ip,
        "op": op,
        "st": 0,
        "bm": 0,
    }


def build():
    art = (ROOT / "src-tauri/dmg/background.svg").read_text()
    arrow_d = re.search(r'id="arrow" d="([^"]+)"', art).group(1)
    head_d = re.search(r'id="arrow-head" d="([^"]+)"', art).group(1)
    guide_d = re.search(r'id="guide" d="([^"]+)"', art).group(1)
    band_y = float(re.search(r'<rect y="([\d.]+)" width="660" height="154"', art).group(1))

    # The drag: lift (18-26), along an arc over the arrow (26-70), drop into the folder (70-80).
    lift, go, drop, gone = 18, 26, 70, 80
    path_kf = [
        {"t": 0, "s": [APP[0], APP[1], 0], "h": 1},
        {"t": go, "s": [APP[0], APP[1], 0], "to": [70, -46, 0], "ti": [-70, -46, 0], **EASE},
        {"t": drop, "s": [FOLDER[0], FOLDER[1] - 6, 0]},
    ]
    drag = transform(
        p={"a": 1, "k": path_kf},
        s=kf((0, [100, 100, 100]), (lift, [100, 100, 100]), (go, [94, 94, 100]), (drop, [86, 86, 100]), (gone, [36, 36, 100])),
        o=kf((0, 0), (lift, 0), (go, 72), (drop, 72), (gone, 0)),
    )
    # The folder takes it: a small squash and bounce, from its base.
    base = (FOLDER[0], FOLDER[1] + 46)
    bounce = transform(
        p=base,
        a=(0, 46),
        s=kf(
            (0, [100, 100, 100]),
            (drop + 2, [100, 100, 100]),
            (drop + 6, [107, 92, 100]),
            (drop + 12, [96, 106, 100]),
            (drop + 18, [101, 99, 100]),
            (drop + 22, [100, 100, 100]),
        ),
    )
    # "TAMIAS is installed", with a check, on the band between the labels and the note.
    shown, hidden = 92, 140
    caption_ks = transform(
        p=kf((0, [0, 8, 0]), (shown, [0, 8, 0]), (shown + 10, [0, 0, 0])),
        o=kf((0, 0), (shown, 0), (shown + 10, 100), (hidden, 100), (END - 2, 0)),
    )
    cy = 298
    check = group(
        "check",
        [
            group("tick", svg_path("M-4.5 0.5 L -1.2 3.8 L 5 -3") + [stroke(BAND, 2.2)]),
            group("disc", [ellipse(0, 0, 18), fill("#FFFFFF")]),
        ],
    )
    caption_text = text("TAMIAS is installed", 15, 600, W / 2 + 13, cy + 5.5, "#FFFFFF")
    check["it"][-1]["p"] = static([W / 2 - 78, cy])

    labels = [
        text(CONF["productName"], 13, 400, APP[0], APP[1] + ICON / 2 + 20, "#000000", name="app label"),
        text("Applications", 13, 400, FOLDER[0], FOLDER[1] + ICON / 2 + 20, "#000000", name="folder label"),
    ]
    words = [
        text("INSTALL", 11, 600, W / 2, 42, ACCENT, tracking=1.6),
        text("Drag TAMIAS to Applications", 20, 600, W / 2, 68, NAVY),
        text("Research use only. Not a medical device.", 12, 500, W / 2, 334, "#FFFFFF"),
    ]
    layers = [
        layer(1, "caption", [check, caption_text], caption_ks),
        layer(2, "dragged icon", app_icon(), drag),
        layer(3, "folder", folder_icon(), bounce),
        layer(4, "app icon", app_icon(), transform(p=APP)),
        layer(5, "labels", labels),
        layer(
            6,
            "arrow",
            [
                group("arrow", svg_path(arrow_d) + svg_path(head_d) + [stroke(NAVY, 2.5)]),
                group("guide", svg_path(guide_d) + [stroke(GUIDE, 2, dash=(0.5, 7))]),
            ],
        ),
        layer(7, "words", words),
        layer(
            8,
            "window",
            [
                group("band edge", [rect(0, band_y, W, 2), fill(BAND_EDGE)]),
                group("band", [rect(0, band_y, W, H - band_y), fill(BAND)]),
                group("paper", [rect(0, 0, W, H), fill(PAPER)]),
            ],
        ),
    ]
    return {"v": "5.9.0", "fr": FPS, "ip": 0, "op": END, "w": W, "h": H, "nm": "TAMIAS install guide", "ddd": 0, "assets": [], "layers": layers}


if __name__ == "__main__":
    out = ROOT / "site/anim/install-mac.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(build(), separators=(",", ":")))
    print(f"wrote {out.relative_to(ROOT)} ({out.stat().st_size // 1024} KB)")
