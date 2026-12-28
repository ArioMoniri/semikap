"""Write the made-up immunostain fixture of #288 E5 (tests/fixtures/cell-classes).

    python3 -I scripts/make_fixture_e5.py

Seven made-up slides of five made-up patients, each with reference and product cells (points) of
class positive, negative or excluded, placed so that the matching is known by construction: a
matched product cell sits 3 px right and 2 px down of its reference cell (1.80 um at 0.5 um per
pixel, inside the plan's 4 um), a duplicate 4 px left of it (2 um, lower score), and every false
positive and every cell below the operating point far from all reference cells (reference cells are
60 px, 30 um, apart). No image and no patient data: pure numbers.

Writes units.json (the slides as the results engine reads them) and counts.csv (what the matching
must give, per slide, from the construction alone, for scripts/stats_refs_e5.R): the reference cells
by class, the matched pairs (pair_<reference class>_<product class>), the false positives and
duplicates by product class, and the class of the reference cell each duplicate sits next to
(dupref_<product class>_<reference class>), which same-class matching needs.
"""
import json
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / "tests" / "fixtures" / "cell-classes"
CLASSES = ["positive", "negative", "excluded"]
LABELS = {"positive": ["Positive", "Tumor: Positive"], "negative": ["Negative"], "excluded": ["Stroma", "Lymphocyte"]}
MPP = 0.5
SHA = "b" * 64

# Per slide: patient, reference cells by class, matched pairs [ref class][product class],
# false positives and duplicates by product class, cells below the operating point, tissue mask pixels,
# and whether the product gave no output.
SLIDES = [
    ("slide-01", "patient-1", (12, 28, 5), [[10, 1, 0], [2, 25, 0], [0, 1, 3]], (2, 1, 1), (1, 0, 0), 2, 50000, False),
    ("slide-02", "patient-1", (30, 20, 4), [[27, 2, 0], [1, 16, 1], [0, 0, 4]], (1, 3, 0), (0, 1, 0), 1, 64000, False),
    ("slide-03", "patient-2", (5, 45, 10), [[4, 0, 0], [2, 40, 0], [0, 2, 7]], (3, 2, 2), (0, 0, 0), 3, 41000, False),
    ("slide-04", "patient-3", (40, 10, 2), [[36, 3, 0], [0, 9, 0], [1, 0, 1]], (4, 0, 1), (2, 0, 0), 0, 70000, False),
    ("slide-05", "patient-3", (20, 20, 6), [[0, 0, 0], [0, 0, 0], [0, 0, 0]], (0, 0, 0), (0, 0, 0), 0, 52000, True),
    ("slide-06", "patient-4", (8, 32, 3), [[6, 0, 1], [1, 30, 0], [0, 0, 2]], (1, 4, 0), (0, 0, 1), 1, 45000, False),
    ("slide-07", "patient-5", (25, 25, 0), [[20, 4, 0], [2, 22, 0], [0, 0, 0]], (2, 2, 1), (0, 0, 0), 2, 58000, False),
]


def image(slide):
    return {"kind": "slide-level0", "slideKey": slide, "dims": [20000, 20000], "mppX": MPP, "mppY": MPP, "mppSource": "file", "reader": "tamias"}


def finding(slide, fid, x, y, cls, n, product, score=None):
    f = {
        "id": fid,
        "image": image(slide),
        "shape": {"kind": "point", "x": x, "y": y},
        "label": LABELS[cls][n % len(LABELS[cls])],
        "product": product,
        "version": "1" if product == "A" else "",
        "source": {"format": "geojson", "fileSha256": ("c" if product == "A" else "d") * 64, "index": n},
    }
    if score is not None:
        f["score"] = score
    return f


def main():
    units = []
    rows = []
    for slide, patient, ref, pairs, fp, dup, below, mask, failed in SLIDES:
        refs, preds = [], []
        k = 0
        for ci, cls in enumerate(CLASSES):
            # The reference cells of this class; the first ones are matched, by product class, in order.
            plan = [pc for pc in range(3) for _ in range(pairs[ci][pc])]
            plan += [None] * (ref[ci] - len(plan))
            assert len(plan) == ref[ci]
            for j, pc in enumerate(plan):
                x, y = 200 + 60 * (k % 100), 200 + 60 * (k // 100)
                rid = f"{slide}-r{k:03d}"
                refs.append(finding(slide, rid, x, y, cls, j, "reference"))
                if pc is not None and not failed:
                    preds.append(finding(slide, f"{slide}-m{k:03d}", x + 3, y + 2, CLASSES[pc], j, "A", 0.9))
                k += 1
        # Duplicates: next to the first matched reference cells whose product cell has their class.
        # dupref[product class][reference class]: the class of the reference cell each duplicate sits on.
        d = 0
        dupref = [[0, 0, 0] for _ in range(3)]
        ref_class = {r["id"]: next(c for c in CLASSES if r["label"] in LABELS[c]) for r in refs}
        for pc, cls in enumerate(CLASSES):
            hosts = [p for p in preds if p["id"].startswith(f"{slide}-m") and p["label"] in LABELS[cls]]
            for i in range(dup[pc]):
                h = hosts[i]
                preds.append(finding(slide, f"{slide}-d{d:03d}", h["shape"]["x"] - 7, h["shape"]["y"] - 2, cls, i, "A", 0.7))
                dupref[pc][CLASSES.index(ref_class[h["id"].replace("-m", "-r")])] += 1
                d += 1
        q = 0
        for pc, cls in enumerate(CLASSES):
            for i in range(fp[pc]):
                preds.append(finding(slide, f"{slide}-f{q:03d}", 12000 + 60 * q, 12000, cls, i, "A", 0.8))
                q += 1
        for i in range(below):
            preds.append(finding(slide, f"{slide}-b{i:03d}", 12000 + 60 * i, 15000, CLASSES[i % 3], i, "A", 0.3))
        pos = sum(pairs[r][0] for r in range(3)) + fp[0] + dup[0]
        neg = sum(pairs[r][1] for r in range(3)) + fp[1] + dup[1]
        score = None if failed else round(pos / (pos + neg), 6)
        units.append({
            "unitId": slide,
            "clusterId": patient,
            "level": "slide",
            "strata": {},
            "reference": {"positive": ref[0] / (ref[0] + ref[1]) >= 0.2, "findings": refs},
            "scores": {"A": score},
            **({} if failed else {"findings": {"A": preds}}),
            "tissue": {"maskPixels": mask, "mpp": {"x": MPP, "y": MPP, "source": "file"}, "downsample": {"x": 16, "y": 16}, "source": "tissue-model", "sha256": SHA, "threshold": 0.5},
        })
        area = mask * (MPP * 16) * (MPP * 16) * 1e-6
        rows.append([slide, patient, int(failed), f"{area:.6f}", *ref, *[pairs[r][c] for r in range(3) for c in range(3)], *fp, *dup, *[dupref[a][b] for a in range(3) for b in range(3)]])
    head = ["slide", "patient", "failed", "area_mm2", "ref_pos", "ref_neg", "ref_exc"]
    head += [f"pair_{a}_{b}" for a in ("pos", "neg", "exc") for b in ("pos", "neg", "exc")]
    head += ["fp_pos", "fp_neg", "fp_exc", "dup_pos", "dup_neg", "dup_exc"]
    head += [f"dupref_{a}_{b}" for a in ("pos", "neg", "exc") for b in ("pos", "neg", "exc")]
    (OUT / "units.json").write_text(json.dumps(units, separators=(",", ":")) + "\n")
    (OUT / "counts.csv").write_text(",".join(head) + "\n" + "".join(",".join(map(str, r)) + "\n" for r in rows))


if __name__ == "__main__":
    main()
