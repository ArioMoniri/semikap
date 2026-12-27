#!/usr/bin/env python3
"""
Build the images of the Foundation toy demo (examples/foundation/images and
examples/foundation/clip) from the two real images that ship with the app:

  examples/real/chest_ct.nii.gz              chest CT, Lung-PET-CT-Dx via NCI IDC, CC BY 4.0
  examples/pathology/colon_he_cptac_coad.jpg colon H&E, CPTAC-COAD via NCI IDC, CC BY 4.0

Nothing is drawn. Every output is a crop (and for the clip a block average)
of one of those files, chosen by the fixed rules below, so the script gives
the same files every run (--check compares them with the committed ones).

Outputs:
  images/<class>_NN.png + labels.csv  24 labelled 32 x 32 RGB patches, 8 per class:
      lung   chest CT, 32 x 32 voxels (42 mm) of lung, one window for every CT patch
      bone   chest CT, 32 x 32 voxels of bone (spine, ribs, sternum), same window
      colon  colon H&E, 32 x 32 px (128 um) of stained tissue, as in the JPEG
  clip/frame_N.png                    4 consecutive axial CT slices (z 18 to 21),
                                      the central 192 x 192 voxels averaged in
                                      12 x 12 blocks to 16 x 16
  SOURCES.json                        where each file comes from and how it was cut

The encoders that read these images are still the made-up ones of
scripts/build_foundation_fixtures.py: the demo shows how the pages work, not a
real foundation model.

Requirements: numpy, pillow. Run from the repo root:
  python3 scripts/build_foundation_images.py           (writes the files)
  python3 scripts/build_foundation_images.py --check   (fails if a file differs)
"""
from __future__ import annotations

import gzip
import hashlib
import io
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "examples" / "foundation"
CT_FILE = ROOT / "examples" / "real" / "chest_ct.nii.gz"
HE_FILE = ROOT / "examples" / "pathology" / "colon_he_cptac_coad.jpg"

CLASSES = ["lung", "bone", "colon"]
PER_CLASS = 8
SIDE = 32
# One CT window for every CT patch and frame: level -300 HU, width 1600 HU (-1100 to 500 HU).
WINDOW_LOW, WINDOW_HIGH = -1100.0, 500.0
# The axial slices the CT patches come from, one lung and one bone patch per slice.
CT_SLICES = [10, 13, 16, 19, 22, 25, 28, 31]
CLIP_SLICES = [18, 19, 20, 21]
CLIP_SIDE = 16


def read_ct() -> np.ndarray:
    """The chest CT as int16 HU, indexed [z, y, x] (slope 1, intercept 0, checked)."""
    raw = gzip.decompress(CT_FILE.read_bytes())
    nx, ny, nz = (int(v) for v in np.frombuffer(raw[42:48], dtype="<i2"))
    datatype = int(np.frombuffer(raw[70:72], dtype="<i2")[0])
    offset = int(np.frombuffer(raw[108:112], dtype="<f4")[0])
    slope, inter = np.frombuffer(raw[112:120], dtype="<f4")
    assert datatype == 4 and slope == 1 and inter == 0, "chest_ct.nii.gz is no longer int16 HU"
    return np.frombuffer(raw[offset : offset + 2 * nx * ny * nz], dtype="<i2").reshape(nz, ny, nx)


def windowed(hu: np.ndarray) -> np.ndarray:
    """HU to 8-bit grey with the fixed window, as RGB."""
    g = np.clip((hu.astype(np.float64) - WINDOW_LOW) / (WINDOW_HIGH - WINDOW_LOW), 0, 1)
    g = np.round(g * 255).astype(np.uint8)
    return np.stack([g, g, g], axis=-1)


def best_patch(sl: np.ndarray, score, x_range: tuple[int, int]) -> tuple[int, int]:
    """Top-left (y, x) of the 32 x 32 patch on an 8-voxel grid with the highest score; first in row order on a tie."""
    best = None
    ny, nx = sl.shape
    for y in range(0, ny - SIDE + 1, 8):
        for x in range(x_range[0], min(x_range[1], nx - SIDE) + 1, 8):
            s = score(sl[y : y + SIDE, x : x + SIDE])
            if best is None or s > best[0]:
                best = (s, y, x)
    assert best is not None
    return best[1], best[2]


def ct_patches(ct: np.ndarray) -> tuple[list[np.ndarray], list[np.ndarray], list[dict]]:
    lung, bone, notes = [], [], []
    nx = ct.shape[2]
    for i, z in enumerate(CT_SLICES):
        sl = ct[z]
        # Lung: the most voxels between -950 and -500 HU, right and left lung in turn.
        half = (0, nx // 2 - SIDE) if i % 2 == 0 else (nx // 2, nx)
        y, x = best_patch(sl, lambda p: float(np.mean((p > -950) & (p < -500))), half)
        lung.append(windowed(sl[y : y + SIDE, x : x + SIDE]))
        notes.append({"file": f"images/lung_{i:02d}.png", "from": "chest_ct.nii.gz", "slice_z": z, "rows": [y, y + SIDE], "columns": [x, x + SIDE]})
        # Bone: the most voxels over 200 HU anywhere on the slice.
        y, x = best_patch(sl, lambda p: float(np.mean(p > 200)), (0, nx))
        bone.append(windowed(sl[y : y + SIDE, x : x + SIDE]))
        notes.append({"file": f"images/bone_{i:02d}.png", "from": "chest_ct.nii.gz", "slice_z": z, "rows": [y, y + SIDE], "columns": [x, x + SIDE]})
    return lung, bone, notes


def he_patches() -> tuple[list[np.ndarray], list[dict]]:
    """Eight 32 x 32 crops of stained tissue, evenly spread over the slide's tissue."""
    rgb = np.asarray(Image.open(HE_FILE).convert("RGB"))
    ny, nx, _ = rgb.shape
    candidates = []
    for y in range(0, ny - SIDE + 1, SIDE):
        for x in range(0, nx - SIDE + 1, SIDE):
            p = rgb[y : y + SIDE, x : x + SIDE].astype(np.float64)
            # Tissue: nearly every pixel clearly darker than bare glass.
            if np.mean(p.mean(axis=-1) < 220) >= 0.9:
                candidates.append((y, x))
    assert len(candidates) >= PER_CLASS, "too little tissue in the H&E image"
    picks = [candidates[round(k * (len(candidates) - 1) / (PER_CLASS - 1))] for k in range(PER_CLASS)]
    out, notes = [], []
    for i, (y, x) in enumerate(picks):
        out.append(rgb[y : y + SIDE, x : x + SIDE].copy())
        notes.append({"file": f"images/colon_{i:02d}.png", "from": "colon_he_cptac_coad.jpg", "rows": [y, y + SIDE], "columns": [x, x + SIDE]})
    return out, notes


def clip_frames(ct: np.ndarray) -> tuple[list[np.ndarray], list[dict]]:
    _, ny, nx = ct.shape
    crop = 192
    y0, x0 = (ny - crop) // 2, (nx - crop) // 2
    block = crop // CLIP_SIDE
    out, notes = [], []
    for t, z in enumerate(CLIP_SLICES):
        c = ct[z, y0 : y0 + crop, x0 : x0 + crop].astype(np.float64)
        small = c.reshape(CLIP_SIDE, block, CLIP_SIDE, block).mean(axis=(1, 3))
        out.append(windowed(small))
        notes.append({"file": f"clip/frame_{t}.png", "from": "chest_ct.nii.gz", "slice_z": z, "rows": [y0, y0 + crop], "columns": [x0, x0 + crop], "block_average": [block, block]})
    return out, notes


def png_bytes(a: np.ndarray) -> bytes:
    buf = io.BytesIO()
    Image.fromarray(a, "RGB").save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def build() -> dict[str, bytes]:
    ct = read_ct()
    lung, bone, ct_notes = ct_patches(ct)
    colon, he_notes = he_patches()
    frames, clip_notes = clip_frames(ct)
    files: dict[str, bytes] = {}
    by_class = {"lung": lung, "bone": bone, "colon": colon}
    rows = []
    for cls in CLASSES:
        for i, a in enumerate(by_class[cls]):
            name = f"{cls}_{i:02d}.png"
            files[f"images/{name}"] = png_bytes(a)
            rows.append(f"{name},{cls}")
    files["images/labels.csv"] = ("file,label\n" + "\n".join(rows) + "\n").encode()
    for t, a in enumerate(frames):
        files[f"clip/frame_{t}.png"] = png_bytes(a)
    notes = {n["file"]: n for n in ct_notes + he_notes + clip_notes}
    sources = {
        "schema": "tamias.example-sources.v1",
        "about": (
            "Where the images of the Foundation toy demo come from. Every image is a crop of one of the two real "
            "images that ship with the app; nothing is drawn. Built by scripts/build_foundation_images.py. The "
            "encoders (toy_encoder*.onnx, toy_jepa*.onnx) are made up and are not described here: see "
            "scripts/build_foundation_fixtures.py. Written for maintainers; the app does not load this file."
        ),
        "sources": {
            "chest_ct.nii.gz": {
                "path": "examples/real/chest_ct.nii.gz",
                "license": "CC BY 4.0",
                "attribution": "Chest CT from the collection Lung-PET-CT-Dx (Li, Wang, Li, Lu, HuangFu and Wang, 2020, The Cancer Imaging Archive, https://doi.org/10.7937/TCIA.2020.NNC2-0461), obtained from the NCI Imaging Data Commons. Licensed under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/).",
                "record": "examples/real/SOURCES.json",
            },
            "colon_he_cptac_coad.jpg": {
                "path": "examples/pathology/colon_he_cptac_coad.jpg",
                "license": "CC BY 4.0",
                "attribution": "Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024). DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo. https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0.",
                "record": "examples/pathology/SOURCES.json",
            },
        },
        "derived": {
            "built_by": "scripts/build_foundation_images.py",
            "ct_window_hu": [WINDOW_LOW, WINDOW_HIGH],
            "steps": [
                "CT patches: 32 x 32 voxels (1.316 mm each) of one axial slice, values mapped from -1100..500 HU to 0..255 grey, saved as RGB PNG.",
                "Lung patches: on slices z 10, 13, ..., 31, the patch on an 8-voxel grid with the most voxels between -950 and -500 HU, right and left half of the image in turn.",
                "Bone patches: on the same slices, the patch with the most voxels over 200 HU.",
                "Colon patches: 32 x 32 px crops (4 um/px) of the H&E JPEG on a 32-px grid where at least 90% of pixels are darker than bare glass (mean RGB under 220), eight spread evenly over those crops in row order.",
                "Clip: axial slices z 18 to 21, the central 192 x 192 voxels averaged in 12 x 12 blocks to 16 x 16, same window.",
            ],
            "changes": "Cropped, windowed and (clip only) averaged. Changes were made; the licensors do not endorse TAMIAS or this use.",
        },
        "files": [{**notes[f], "sha256": sha256(b)} for f, b in files.items() if f in notes],
    }
    files["SOURCES.json"] = (json.dumps(sources, indent=2) + "\n").encode()
    return files


def main() -> None:
    files = build()
    if "--check" in sys.argv:
        bad = [f for f, b in files.items() if not (OUT / f).is_file() or (OUT / f).read_bytes() != b]
        if bad:
            sys.exit(f"Differ from the build: {', '.join(bad)}. Run python3 scripts/build_foundation_images.py")
        print("examples/foundation images match the build.")
        return
    for d in ("images", "clip"):
        for old in (OUT / d).glob("*.png"):
            old.unlink()
    for f, b in files.items():
        (OUT / f).parent.mkdir(parents=True, exist_ok=True)
        (OUT / f).write_bytes(b)
    print(f"Wrote {len(files)} files under {OUT.relative_to(ROOT)}.")


if __name__ == "__main__":
    main()
