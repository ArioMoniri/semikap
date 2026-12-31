#!/usr/bin/env python3
"""
Reference outputs for the opt-in real-model tests of the pathology catalogue
(tests/pathology.model-catalog.real.test.ts, issue #372), made with each
publisher's own preprocessing in Python and onnxruntime:

  cx-tissue-seg     on examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD,
                    CC BY 4.0, 4 µm/px): downsampled 10x with a box filter to
                    the model's 40 µm/px, padded white to 512 x 512, RGB / 255
                    (conflux-segmentation 0.5.0 defaults), sigmoid >= 0.5.
  tia-resnet18-kather100k
                    on the seeded CRC-VAL-HE-7K sample of
                    scripts/fetch_kather_sample.py: RGB / 255, argmax.

  python3 scripts/build_pathology_model_refs.py --models DIR --kather DIR

DIR holds cx-tissue-seg.onnx (from huggingface.co, SHA-256 pinned in
src/lib/pathology/model-catalog.ts) and tia-resnet18-kather100k.onnx (from
scripts/export_pathology_onnx.py). Writes
tests/fixtures/pathology-models/references.json; no weights or images.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

import numpy as np
import onnxruntime as ort
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SLIDE = ROOT / "examples" / "pathology" / "colon_he_cptac_coad.jpg"
OUT = ROOT / "tests" / "fixtures" / "pathology-models" / "references.json"
KATHER_LABELS = ["BACK", "NORM", "DEB", "TUM", "ADI", "MUC", "MUS", "STR", "LYM"]


def sha256(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def rle(mask: np.ndarray) -> list[int]:
    """Row-major run lengths, starting with a run of 0."""
    flat = mask.astype(np.uint8).ravel()
    runs, cur, n = [], 0, 0
    for v in flat:
        if v == cur:
            n += 1
        else:
            runs.append(n)
            cur, n = v, 1
    runs.append(n)
    return runs


def cx(models: Path) -> dict:
    im = Image.open(SLIDE).convert("RGB")
    w, h = round(im.width * 4 / 40), round(im.height * 4 / 40)
    small = np.asarray(im.resize((w, h), Image.BOX))
    tile = np.full((512, 512, 3), 255, np.uint8)
    tile[:h, :w] = small
    x = tile.astype(np.float32).transpose(2, 0, 1)[None] / 255.0
    s = ort.InferenceSession(str(models / "cx-tissue-seg.onnx"), providers=["CPUExecutionProvider"])
    p = 1 / (1 + np.exp(-s.run(None, {"input": x})[0][0, 0, :h, :w]))
    m = p >= 0.5
    return {"model_sha256": sha256(models / "cx-tissue-seg.onnx"), "width": w, "height": h,
            "tissue_fraction": round(float(m.mean()), 5), "mask_rle": rle(m)}


def kather(models: Path, data: Path) -> dict:
    labels = json.loads((data / "labels.json").read_text())
    s = ort.InferenceSession(str(models / "tia-resnet18-kather100k.onnx"), providers=["CPUExecutionProvider"])
    rows = []
    for p in labels["patches"]:
        a = np.asarray(Image.open(data / p["file"]).convert("RGB"), dtype=np.float32) / 255.0
        y = s.run(None, {"input": a.transpose(2, 0, 1)[None]})[0][0]
        e = np.exp(y - y.max())
        rows.append({"file": p["file"], "label": p["label"], "pred": KATHER_LABELS[int(y.argmax())], "p": round(float(e.max() / e.sum()), 5)})
    acc = sum(r["pred"] == r["label"] for r in rows) / len(rows)
    return {"model_sha256": sha256(models / "tia-resnet18-kather100k.onnx"), "dataset": labels["dataset"], "revision": labels["revision"],
            "split": labels["split"], "license": labels["license"], "accuracy": round(acc, 5), "patches": rows}


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--models", required=True, type=Path)
    ap.add_argument("--kather", required=True, type=Path)
    a = ap.parse_args()
    out = {"made_by": "scripts/build_pathology_model_refs.py", "onnxruntime": ort.__version__,
           "cx_tissue_seg": cx(a.models), "tia_resnet18_kather100k": kather(a.models, a.kather)}
    OUT.write_text(json.dumps(out, indent=1) + "\n")
    print(f"wrote {OUT.relative_to(ROOT)}: tissue {out['cx_tissue_seg']['tissue_fraction']}, kather accuracy {out['tia_resnet18_kather100k']['accuracy']}")


if __name__ == "__main__":
    main()
