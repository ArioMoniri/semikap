"""Make the Pages site's hero picture and its two Lottie animations.

Run from the repository root, with numpy, nibabel, scikit-image and pillow:

    pip install numpy nibabel scikit-image pillow
    python3 scripts/make-site-animations.py

Writes:
- site/img/hero-ct.png: slice 20 of examples/real/chest_ct.nii.gz (the app's
  shipped example, CC BY 4.0, credited on the page) in a lung window, shown in
  radiological orientation (patient's right on the left, front at the top).
- site/anim/hero.json: both lungs outlined on that slice, one after the other,
  then lightly filled, as a label map would be. The outlines are traced from
  the image itself (air below -400 HU inside the body), not drawn by hand.
- site/anim/arrow.json: the download arrow on the buttons dropping into its
  tray, played once on hover.
Both animations are written here from scratch; no third-party Lottie files.
"""

import json
import pathlib

import nibabel as nib
import numpy as np
from PIL import Image
from skimage import measure, morphology

ROOT = pathlib.Path(__file__).resolve().parents[1]
SLICE = 20
SCALE = 2  # the hero is drawn at twice the voxel grid
FPS = 30

# Label colours from the app's data palette (src/index.css --data-1, --data-2).
COLOURS = [(0x56, 0xB4, 0xE9), (0xE6, 0x9F, 0x00)]


def rgba(c):
    return [round(v / 255, 4) for v in c] + [1]


def ease():
    return {"i": {"x": [0.4], "y": [1]}, "o": {"x": [0.6], "y": [0]}}


def kf(*pairs):
    """Keyframes from (frame, value) pairs, eased in and out."""
    out = []
    for n, (t, v) in enumerate(pairs):
        k = {"t": t, "s": v if isinstance(v, list) else [v]}
        if n < len(pairs) - 1:
            k.update(ease())
        out.append(k)
    return {"a": 1, "k": out}


def static(v):
    return {"a": 0, "k": v}


def transform(p=(0, 0), o=100):
    return {
        "a": static([0, 0, 0]),
        "p": static([p[0], p[1], 0]),
        "s": static([100, 100, 100]),
        "r": static(0),
        "o": o if isinstance(o, dict) else static(o),
    }


def smooth_path(points):
    """A closed cubic path through the points (Catmull-Rom tangents)."""
    p = np.asarray(points, dtype=float)
    t = (np.roll(p, -1, axis=0) - np.roll(p, 1, axis=0)) / 6
    return {"c": True, "v": p.round(2).tolist(), "i": (-t).round(2).tolist(), "o": t.round(2).tolist()}


def ct_slice():
    vol = np.asarray(nib.load(ROOT / "examples/real/chest_ct.nii.gz").dataobj).astype(np.float32)
    # The file is LPS by voxel index (nibabel aff2axcodes): i runs to the
    # patient's left and j to the back. The transpose puts the front at the top
    # and keeps i = 0, the patient's right, on the left of the picture.
    assert nib.aff2axcodes(nib.load(ROOT / "examples/real/chest_ct.nii.gz").affine) == ("L", "P", "S")
    return vol[:, :, SLICE].T


def lungs(s):
    lab = measure.label(s < -400)
    edge = set(np.unique(np.concatenate([lab[0], lab[-1], lab[:, 0], lab[:, -1]])))
    regions = sorted((r for r in measure.regionprops(lab) if r.label not in edge), key=lambda r: -r.area)[:2]
    regions.sort(key=lambda r: r.centroid[1])  # patient's right lung (picture left) first
    out = []
    for r in regions:
        mask = morphology.closing(lab == r.label, morphology.disk(3))
        mask = morphology.remove_small_holes(mask, max_size=2000)
        contour = max(measure.find_contours(mask.astype(float), 0.5), key=len)
        contour = measure.approximate_polygon(contour, 0.8)[:-1]
        # Start each outline at its top point so the trace starts at the apex side.
        contour = np.roll(contour, -int(np.argmin(contour[:, 0])), axis=0)
        out.append((contour[:, ::-1] + 0.5) * SCALE)
    return out


def hero(w, h, outlines):
    end = 6 * FPS
    layers = []
    for n, (pts, colour) in enumerate(zip(outlines, COLOURS)):
        start = 12 + n * 36
        layers.append(
            {
                "ddd": 0,
                "ind": n + 1,
                "ty": 4,
                "nm": ["right lung", "left lung"][n],
                "sr": 1,
                "ks": transform(o=kf((0, 100), (end - 26, 100), (end - 8, 0))),
                "ao": 0,
                "ip": 0,
                "op": end,
                "st": 0,
                "bm": 0,
                "shapes": [
                    {
                        "ty": "gr",
                        "nm": "outline",
                        "it": [
                            {"ty": "sh", "nm": "path", "ks": static(smooth_path(pts))},
                            {"ty": "fl", "nm": "fill", "c": static(rgba(colour)), "r": 1,
                             "o": kf((0, 0), (start + 66, 0), (start + 84, 22))},
                            {"ty": "st", "nm": "stroke", "c": static(rgba(colour)), "o": static(100),
                             "w": static(2.4), "lc": 2, "lj": 2, "ml": 4},
                            {"ty": "tr", **transform()},
                        ],
                    },
                    {"ty": "tm", "nm": "trace", "s": static(0), "o": static(0), "m": 1,
                     "e": kf((start, 0), (start + 60, 100))},
                ],
            }
        )
    return {"v": "5.12.2", "fr": FPS, "ip": 0, "op": end, "w": w, "h": h, "nm": "TAMIAS hero", "ddd": 0,
            "assets": [], "layers": layers}


def arrow():
    end = 24
    white = static([1, 1, 1, 1])

    def stroke():
        return {"ty": "st", "c": white, "o": static(100), "w": static(1.9), "lc": 2, "lj": 2, "ml": 4}

    def line(a, b):
        return {"ty": "sh", "ks": static({"c": False, "v": [a, b], "i": [[0, 0], [0, 0]], "o": [[0, 0], [0, 0]]})}

    def poly(pts):
        z = [[0, 0]] * len(pts)
        return {"ty": "sh", "ks": static({"c": False, "v": pts, "i": z, "o": z})}

    drop = {
        "ddd": 0, "ind": 1, "ty": 4, "nm": "arrow", "sr": 1, "ao": 0, "ip": 0, "op": end, "st": 0, "bm": 0,
        "ks": {
            **transform(),
            "p": {"a": 1, "k": [
                {"t": 0, "s": [0, 0, 0], "i": {"x": [0.5], "y": [0]}, "o": {"x": [0.7], "y": [0]}},
                {"t": 9, "s": [0, 5, 0], "h": 1},
                {"t": 10, "s": [0, -6, 0], **ease()},
                {"t": 22, "s": [0, 0, 0]},
            ]},
            "o": {"a": 1, "k": [
                {"t": 0, "s": [100], **ease()},
                {"t": 9, "s": [0], "h": 1},
                {"t": 10, "s": [0], **ease()},
                {"t": 18, "s": [100]},
            ]},
        },
        "shapes": [{"ty": "gr", "it": [line([10, 3.5], [10, 13]), poly([[5.8, 9], [10, 13.2], [14.2, 9]]),
                                       stroke(), {"ty": "tr", **transform()}]}],
    }
    tray = {
        "ddd": 0, "ind": 2, "ty": 4, "nm": "tray", "sr": 1, "ao": 0, "ip": 0, "op": end, "st": 0, "bm": 0,
        "ks": transform(),
        "shapes": [{"ty": "gr", "it": [line([4, 16.5], [16, 16.5]), stroke(), {"ty": "tr", **transform()}]}],
    }
    return {"v": "5.12.2", "fr": FPS, "ip": 0, "op": end, "w": 20, "h": 20, "nm": "download arrow", "ddd": 0,
            "assets": [], "layers": [drop, tray]}


def main():
    s = ct_slice()
    grey = (np.clip((s + 1350) / 1500, 0, 1) * 255).astype(np.uint8)
    h, w = grey.shape
    Image.fromarray(grey).resize((w * SCALE, h * SCALE), Image.LANCZOS).save(
        ROOT / "site/img/hero-ct.png", optimize=True
    )
    dump = lambda obj: json.dumps(obj, separators=(",", ":")) + "\n"
    (ROOT / "site/anim/hero.json").write_text(dump(hero(w * SCALE, h * SCALE, lungs(s))))
    (ROOT / "site/anim/arrow.json").write_text(dump(arrow()))
    print("site/img/hero-ct.png", w * SCALE, "x", h * SCALE)


if __name__ == "__main__":
    main()
