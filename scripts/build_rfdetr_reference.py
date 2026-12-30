#!/usr/bin/env python3
"""
Build the RF-DETR reference fixtures in tests/fixtures/rfdetr/: the raw
outputs of a real RF-DETR ONNX model on two real public images, and the boxes
the official RF-DETR decoder makes of them. tests/boxes-detr.test.ts checks
TAMIAS's decoder (src/lib/boxes/detr.ts) and slice preprocessing against them.

The model is not committed. Make it with the official exporter (Apache-2.0,
https://github.com/roboflow/rf-detr), from the RF-DETR Nano COCO checkpoint
(Apache-2.0, downloaded by the rfdetr package from repo.roboflow.com):

  python3 -m venv .venv-rfdetr
  .venv-rfdetr/bin/pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision
  .venv-rfdetr/bin/pip install "rfdetr[onnx]==1.14.1" nibabel
  .venv-rfdetr/bin/python -c "from rfdetr import RFDETRNano; RFDETRNano().export(output_dir='rfdetr-onnx')"

Then, from the repository root:

  .venv-rfdetr/bin/python scripts/build_rfdetr_reference.py rfdetr-onnx/rfdetr-nano.onnx

Images (both already in the repository, real, de-identified, CC BY 4.0):
  he   examples/pathology/colon_he_cptac_coad.jpg, the whole image, RGB
  ct   examples/real/chest_ct.nii.gz, axial slice 20 in file order, soft-tissue
       window (level 40, width 400), grey copied to R, G and B

Files written (float32 little-endian, row-major):
  <img>.dets.f32     [300, 4]  the "dets" output (normalised cx, cy, w, h)
  <img>.labels.f32   [300, 91] the "labels" output (class logits)
  rfdetr-reference.json        shapes, model hash, input samples, expected boxes
"""
import hashlib
import json
import sys
from pathlib import Path

import nibabel as nib
import numpy as np
import onnxruntime as ort
import torch
import torchvision.transforms.functional as F
from PIL import Image
from rfdetr.export._runtime.decode import decode_detections
from rfdetr.export._runtime.preprocess import IMAGENET_MEAN, IMAGENET_STD, preprocess_to_nchw

OUT = Path("tests/fixtures/rfdetr")
HE = Path("examples/pathology/colon_he_cptac_coad.jpg")
CT = Path("examples/real/chest_ct.nii.gz")
CT_SLICE = 20
WINDOW = (40.0, 400.0)
# Expected boxes are written for each of these (threshold, top-k) settings.
SETTINGS = [(0.05, 300), (0.05, 20), (0.3, 300)]
# Input-tensor positions sampled for the preprocessing check: (channel, y, x).
SAMPLE_SEED = 7
SAMPLES = 400


def ct_slice_grey() -> np.ndarray:
    img = nib.load(str(CT))
    vox = np.asarray(img.dataobj).astype(np.float32)
    slope, inter = img.header.get_slope_inter()
    if slope not in (None, 1.0) or inter not in (None, 0.0):
        vox = vox * (slope or 1.0) + (inter or 0.0)
    # nibabel's [i, j, k]: i along a row of the stored slice (columns), j down (rows).
    s = vox[:, :, CT_SLICE].T  # [rows, columns]
    level, width = WINDOW
    lo = level - width / 2
    return np.clip((s - lo) / width, 0.0, 1.0).astype(np.float32)


def ct_input(h: int, w: int) -> np.ndarray:
    grey = torch.from_numpy(ct_slice_grey())[None].repeat(3, 1, 1)
    with torch.no_grad():
        t = F.resize(grey, [h, w], antialias=False)
        t = F.normalize(t, IMAGENET_MEAN, IMAGENET_STD)
    return t.unsqueeze(0).numpy().astype(np.float32)


def softmax_detr(boxes: np.ndarray, logits: np.ndarray, size, threshold: float, top_k: int):
    """facebookresearch/detr PostProcess: softmax, drop the last (no-object) class,
    best class per query; then the top-k queries by score and the threshold."""
    z = logits - logits.max(-1, keepdims=True)
    p = np.exp(z) / np.exp(z).sum(-1, keepdims=True)
    p = p[:, :-1]
    scores = p.max(-1)
    labels = p.argmax(-1)
    order = np.lexsort((np.arange(len(scores)), -scores))[:top_k]
    keep = [i for i in order if scores[i] > threshold]
    w, h = size
    out = []
    for q in keep:
        cx, cy, bw, bh = boxes[q]
        x0 = np.clip((cx - bw / 2) * w, 0, w)
        y0 = np.clip((cy - bh / 2) * h, 0, h)
        x1 = np.clip((cx + bw / 2) * w, 0, w)
        y1 = np.clip((cy + bh / 2) * h, 0, h)
        out.append({"query": int(q), "label": int(labels[q]), "score": float(scores[q]), "xyxy": [float(x0), float(y0), float(x1), float(y1)]})
    return out


def main(model_path: str) -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    model_bytes = Path(model_path).read_bytes()
    sess = ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])
    inp = sess.get_inputs()[0]
    _, _, H, W = inp.shape
    names = [o.name for o in sess.get_outputs()]
    meta = json.loads(sess.get_modelmeta().custom_metadata_map.get("rfdetr_inference", "{}"))

    he_img = Image.open(HE).convert("RGB")
    images = {
        "he": (preprocess_to_nchw(he_img, H, W), he_img.size),
        "ct": (ct_input(H, W), ct_slice_grey().shape[::-1]),
    }
    rng = np.random.default_rng(SAMPLE_SEED)
    ref = {
        "model": {
            "file": Path(model_path).name,
            "sha256": hashlib.sha256(model_bytes).hexdigest(),
            "producer": meta.get("producer_version"),
            "variant": meta.get("variant"),
            "input": {"name": inp.name, "shape": list(inp.shape)},
            "outputs": names,
        },
        "images": {},
    }
    for key, (x, size) in images.items():
        dets, labels = sess.run(["dets", "labels"], {inp.name: x})
        dets, labels = dets[0].astype(np.float32), labels[0].astype(np.float32)
        (OUT / f"{key}.dets.f32").write_bytes(dets.astype("<f4").tobytes())
        (OUT / f"{key}.labels.f32").write_bytes(labels.astype("<f4").tobytes())
        pos = np.stack([rng.integers(0, 3, SAMPLES), rng.integers(0, H, SAMPLES), rng.integers(0, W, SAMPLES)], 1)
        entry = {
            "imageSize": [int(size[0]), int(size[1])],
            "dets": list(dets.shape),
            "labels": list(labels.shape),
            "inputMean": float(x.mean()),
            "inputSamples": [[int(c), int(y), int(xx), float(x[0, c, y, xx])] for c, y, xx in pos],
            "sigmoid": [],
            "softmax": [],
        }
        for threshold, top_k in SETTINGS:
            d = decode_detections(dets, labels, (int(size[0]), int(size[1])), threshold=threshold, num_select=top_k)
            entry["sigmoid"].append(
                {
                    "threshold": threshold,
                    "topK": top_k,
                    "boxes": [
                        {"query": int(q), "label": int(c), "score": float(s), "xyxy": [float(v) for v in b]}
                        for b, s, c, q in zip(d.xyxy, d.confidence, d.class_id, d.query_index)
                    ],
                }
            )
            entry["softmax"].append(
                {"threshold": threshold, "topK": top_k, "boxes": softmax_detr(dets, labels, size, threshold, top_k)}
            )
        ref["images"][key] = entry
        print(key, size, "boxes at 0.05/300:", len(entry["sigmoid"][0]["boxes"]), "top:", entry["sigmoid"][0]["boxes"][:1])
    (OUT / "rfdetr-reference.json").write_text(json.dumps(ref, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    main(sys.argv[1])
