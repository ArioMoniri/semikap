#!/usr/bin/env python3
"""
Export a pathology model from Hugging Face to ONNX on your own computer, with
the TAMIAS manifest that goes with it (issue #372).

Nothing here is redistributed: the weights are downloaded by you, from
huggingface.co, under your own account when the repository is gated
(set HF_TOKEN, or log in with `huggingface-cli login`), and the ONNX file is
written to a folder you choose. Add it in TAMIAS with Library > Add model >
local files. Licences that forbid sharing adapted material (CC BY-NC-ND and
similar) still apply to the exported file: keep it to yourself.

  python scripts/export_pathology_onnx.py --preset tia-resnet18-kather100k --out ./models
  python scripts/export_pathology_onnx.py --preset uni --out ./models        # gated, needs HF_TOKEN

Two kinds of output, per preset:
  classifier  a patch classifier: <id>.onnx and <id>.pathology.json
              (TAMIAS pathology manifest: classification, µm/px, patch, labels)
  encoder     a patch encoder: <id>-features.onnx and <id>-features.foundation.json
              (tamias.foundation.v1 embedding manifest, runtime "ort")

Each export is checked against PyTorch on a real H&E patch cut from
examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD, CC BY 4.0): the
largest absolute difference is printed and must be under 1e-3.

Needs: torch, timm (>= 1.0), onnx, onnxruntime, pillow, numpy, safetensors.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

HERE = Path(__file__).resolve().parent
EXAMPLE = HERE.parent / "examples" / "pathology" / "colon_he_cptac_coad.jpg"

KATHER_LABELS = ["BACK", "NORM", "DEB", "TUM", "ADI", "MUC", "MUS", "STR", "LYM"]
TIA_URL = "https://tia-toolbox.readthedocs.io/en/latest/pretrained.html"


@dataclass
class Preset:
    repo: str
    name: str
    version: str
    license: dict
    mpp: float
    size: int
    mean: tuple[float, float, float]
    std: tuple[float, float, float]
    kinds: tuple[str, ...]
    labels: list[str] = field(default_factory=list)
    timm_kwargs: dict = field(default_factory=dict)
    # How the encoder's embedding is read from the token sequence.
    pool: str = "timm"  # "timm" (the model's own pooled features) or "cls+mean" (Virchow)
    registers: int = 0


def lic(spdx: str, url: str, *, nc: bool = False, nd: bool = False, gated: bool = False, name: str | None = None) -> dict:
    return {
        "spdx": spdx,
        "name": name or spdx,
        "url": url,
        "nonCommercial": nc,
        "noDerivatives": nd,
        "gated": gated,
        "clinicalUse": "research-only",
    }


IMAGENET = ((0.485, 0.456, 0.406), (0.229, 0.224, 0.225))
NONE = ((0.0, 0.0, 0.0), (1.0, 1.0, 1.0))

PRESETS: dict[str, Preset] = {
    # TIAToolbox patch classifiers, timm ports on Hugging Face (weights CC BY 4.0 / CC0 1.0).
    "tia-resnet18-kather100k": Preset(
        repo="1aurent/resnet18.tiatoolbox-kather100k",
        name="ResNet-18 colorectal tissue classes (TIAToolbox, Kather100K)",
        version="tiatoolbox-kather100k",
        license=lic("CC-BY-4.0", "https://huggingface.co/1aurent/resnet18.tiatoolbox-kather100k"),
        mpp=0.5, size=224, mean=NONE[0], std=NONE[1], kinds=("classifier", "encoder"), labels=KATHER_LABELS,
    ),
    "tia-resnet18-pcam": Preset(
        repo="1aurent/resnet18.tiatoolbox-pcam",
        name="ResNet-18 lymph node metastasis (TIAToolbox, PCam)",
        version="tiatoolbox-pcam",
        license=lic("CC0-1.0", "https://huggingface.co/1aurent/resnet18.tiatoolbox-pcam"),
        mpp=1.0, size=96, mean=NONE[0], std=NONE[1], kinds=("classifier", "encoder"), labels=["normal", "tumour"],
    ),
    # Foundation encoders (weights downloaded by you; most are gated).
    "h-optimus-0": Preset(
        repo="bioptimus/H-optimus-0", name="H-optimus-0", version="c0891d9",
        license=lic("Apache-2.0", "https://huggingface.co/bioptimus/H-optimus-0", gated=True),
        mpp=0.5, size=224, mean=(0.707223, 0.578729, 0.703617), std=(0.211883, 0.230117, 0.177517), kinds=("encoder",),
        timm_kwargs={"init_values": 1e-5, "dynamic_img_size": False},
    ),
    "uni": Preset(
        repo="MahmoodLab/UNI", name="UNI", version="b55a5ec",
        license=lic("CC-BY-NC-ND-4.0", "https://huggingface.co/MahmoodLab/UNI", nc=True, nd=True, gated=True),
        mpp=0.5, size=224, mean=IMAGENET[0], std=IMAGENET[1], kinds=("encoder",),
        timm_kwargs={"init_values": 1e-5, "dynamic_img_size": True},
    ),
    "uni2-h": Preset(
        repo="MahmoodLab/UNI2-h", name="UNI2-h", version="d517a8d",
        license=lic("CC-BY-NC-ND-4.0", "https://huggingface.co/MahmoodLab/UNI2-h", nc=True, nd=True, gated=True),
        mpp=0.5, size=224, mean=IMAGENET[0], std=IMAGENET[1], kinds=("encoder",),
        timm_kwargs={
            "img_size": 224, "patch_size": 14, "depth": 24, "num_heads": 24, "init_values": 1e-5, "embed_dim": 1536,
            "mlp_ratio": 2.66667 * 2, "num_classes": 0, "no_embed_class": True, "reg_tokens": 8, "dynamic_img_size": True,
            "_swiglu": True,
        },
    ),
    "virchow2": Preset(
        repo="paige-ai/Virchow2", name="Virchow2", version="3158645",
        license=lic("CC-BY-NC-ND-4.0", "https://huggingface.co/paige-ai/Virchow2", nc=True, nd=True, gated=True),
        mpp=0.5, size=224, mean=IMAGENET[0], std=IMAGENET[1], kinds=("encoder",),
        timm_kwargs={"_swiglu": True}, pool="cls+mean", registers=4,
    ),
}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def real_patch(size: int):
    """A size x size RGB patch from the example slide's tissue (no drawing), as float32 NCHW in [0, 1]."""
    import numpy as np
    from PIL import Image

    im = Image.open(EXAMPLE).convert("RGB")
    # Inside the main tissue section of the example (x 1400-1656, y 300-556 at 4 µm/px).
    crop = im.crop((1400, 300, 1656, 556)).resize((size, size), Image.BICUBIC)
    a = np.asarray(crop, dtype=np.float32) / 255.0
    return a.transpose(2, 0, 1)[None].copy()


def build_model(p: Preset, kind: str):
    import timm
    import torch

    kwargs = dict(p.timm_kwargs)
    if kwargs.pop("_swiglu", False):
        from timm.layers import SwiGLUPacked

        kwargs.update(mlp_layer=SwiGLUPacked, act_layer=torch.nn.SiLU)
    if kind == "encoder":
        kwargs["num_classes"] = 0
    return timm.create_model(f"hf-hub:{p.repo}", pretrained=True, **kwargs).eval()


class CombinedPool:
    """Virchow-style embedding: class token concatenated with the mean of the patch tokens."""

    def __new__(cls, model, registers: int):
        import torch

        class Wrap(torch.nn.Module):
            def __init__(self) -> None:
                super().__init__()
                self.m = model

            def forward(self, x):
                t = self.m.forward_features(x)
                return torch.cat([t[:, 0], t[:, 1 + registers :].mean(1)], dim=-1)

        return Wrap().eval()


def export(p: Preset, kind: str, out: Path, ident: str) -> dict:
    import numpy as np
    import onnxruntime as ort
    import torch

    model = build_model(p, kind)
    if kind == "encoder" and p.pool == "cls+mean":
        model = CombinedPool(model, p.registers)
    mean = torch.tensor(p.mean).view(1, 3, 1, 1)
    std = torch.tensor(p.std).view(1, 3, 1, 1)
    x01 = torch.from_numpy(real_patch(p.size))
    x = (x01 - mean) / std
    with torch.no_grad():
        ref = model(x).numpy()
    stem = ident if kind == "classifier" else f"{ident}-features"
    onnx_path = out / f"{stem}.onnx"
    torch.onnx.export(
        model, (x,), str(onnx_path), input_names=["input"], output_names=["output"],
        dynamic_axes={"input": {0: "batch"}, "output": {0: "batch"}}, opset_version=17, dynamo=False,
    )
    sess = ort.InferenceSession(str(onnx_path), providers=["CPUExecutionProvider"])
    got = sess.run(None, {"input": x.numpy()})[0]
    diff = float(np.abs(got - ref).max())
    print(f"{onnx_path.name}: output {list(got.shape)}, max |onnx - torch| = {diff:.2e}")
    if diff > 1e-3:
        sys.exit(f"{onnx_path.name}: the export does not match PyTorch ({diff:.2e} > 1e-3)")
    digest = sha256(onnx_path)
    if kind == "classifier":
        manifest = {
            "name": p.name,
            "version": p.version,
            "license": p.license["spdx"],
            "sha256": digest,
            "mpp": p.mpp,
            "patch": [p.size, p.size],
            "stride": [p.size, p.size],
            "channelOrder": "rgb",
            "normalization": {"type": "imagenet", "mean": list(p.mean), "std": list(p.std)},
            "activation": "softmax",
            "output": {"type": "classification", "labels": {str(i): l for i, l in enumerate(p.labels)}},
            "preferredEP": "auto",
        }
        path = out / f"{stem}.pathology.json"
    else:
        manifest = {
            "schema": "tamias.foundation.v1",
            "task": "embedding",
            "runtime": "ort",
            "name": f"{p.name} features",
            "version": p.version,
            "family": "other",
            "license": p.license,
            "files": [{"role": "encoder", "path": onnx_path.name, "sha256": digest, "dtype": "fp32"}],
            "input": {
                "kind": "image", "name": "input", "layout": "NCHW", "size": [p.size, p.size], "channels": 3,
                "rescale": 1 / 255, "mean": list(p.mean), "std": list(p.std),
            },
            "output": {"name": "output", "pool": "none", "dim": int(got.shape[-1]), "normalize": False},
            "mpp": p.mpp,
        }
        path = out / f"{stem}.foundation.json"
    path.write_text(json.dumps(manifest, indent=2) + "\n")
    print(f"{path.name}: sha256 {digest}")
    return manifest


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--preset", required=True, choices=sorted(PRESETS))
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--kind", choices=["classifier", "encoder", "both"], default="both")
    a = ap.parse_args()
    p = PRESETS[a.preset]
    if p.license.get("nonCommercial"):
        print(f"{p.name}: licence {p.license['spdx']} ({p.license['url']}). Non-commercial research only; do not share the export.")
    if p.license.get("gated") and not (os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")):
        print("This repository is gated: accept its terms on huggingface.co and set HF_TOKEN (or log in) first.")
    a.out.mkdir(parents=True, exist_ok=True)
    kinds = p.kinds if a.kind == "both" else tuple(k for k in p.kinds if k == a.kind)
    if not kinds:
        sys.exit(f"{a.preset} has no {a.kind} export")
    for kind in kinds:
        export(p, kind, a.out, a.preset)


if __name__ == "__main__":
    main()
