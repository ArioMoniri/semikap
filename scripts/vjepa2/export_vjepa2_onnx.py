#!/usr/bin/env python3
"""
Export V-JEPA 2 (Hugging Face `VJEPA2Model`) to ONNX for TAMIAS, CPU only.

Writes, into --out:
  encoder.onnx           [B, T, 3, H, W] -> last_hidden_state [B, (T/2)(H/16)(W/16), D]
  predictor.onnx         (unless --no-predictor) full encoder tokens + context/target
                         indices -> predicted target tokens [B, K_tgt, D]
  *.onnx_data            external weights, only when a graph is over 1.9 GB
  tamias-manifest.json   tamias.foundation.v1 manifest with sha256 of every file
                         (task "world-model" with a predictor, "embedding" without)
  export-info.json       versions, arguments and file sizes

Why these choices (see docs/FOUNDATION_MODELS.md, "Exporting V-JEPA 2 to ONNX"):
  * torch.onnx with dynamo=False and opset 17. The dynamo exporter produced a graph
    with a dynamic frames axis that onnxruntime 1.32 could not load.
  * Export at T = 4 (--export-frames) with a dynamic frames axis. ViT-L at T = 16 ran
    out of memory at 16 GB during export; the graph then runs at any even T.
  * The predictor takes the full token tensor and applies the context mask itself, as
    the Hugging Face implementation does. Context tokens have attended to the targets
    (the encoder sees the whole clip), so the manifest sets "contextLeak": true.
  * optimum has no V-JEPA 2 exporter, hence torch.onnx directly.

Usage (repo root, inside a venv with scripts/vjepa2/requirements-vjepa2.txt):
  python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-vitl
  python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-vitl --fp16
  python scripts/vjepa2/export_vjepa2_onnx.py --out out/vjepa2-enc --no-predictor
  # no download: a tiny randomly initialised V-JEPA 2, to check the toolchain
  python scripts/vjepa2/export_vjepa2_onnx.py --self-test --out out/vjepa2-tiny

Then compare against PyTorch:
  python scripts/vjepa2/validate_vjepa2_onnx.py --onnx-dir out/vjepa2-vitl
"""
from __future__ import annotations

import argparse
import hashlib
import json
import platform
import sys
from pathlib import Path
from typing import Any

DEFAULT_MODEL = "facebook/vjepa2-vitl-fpc64-256"
# Commit of facebook/vjepa2-vitl-fpc64-256 (MIT) checked on 2026-12-07; --revision main takes the latest.
DEFAULT_REVISION = "b3c1679b7c34d3255ef3547f27c7b226aefab26f"
EXTERNAL_DATA_THRESHOLD = 1_900_000_000  # protobuf limit is 2 GiB

IMAGENET_MEAN = [0.485, 0.456, 0.406]
IMAGENET_STD = [0.229, 0.224, 0.225]

# Small enough to export in seconds; same code paths as ViT-L. Head sizes stay at 48 and
# 32 (ViT-L: 64 and 32): the 3D rotary embedding splits each head in three.
SELF_TEST_CONFIG: dict[str, Any] = {
    "patch_size": 16,
    "crop_size": 64,
    "frames_per_clip": 8,
    "tubelet_size": 2,
    "hidden_size": 96,
    "num_attention_heads": 2,
    "num_hidden_layers": 2,
    "pred_hidden_size": 64,
    "pred_num_attention_heads": 2,
    "pred_num_hidden_layers": 2,
    "pred_num_mask_tokens": 10,
    "num_pooler_layers": 1,
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def resize_edge(crop: int) -> int:
    """Shortest edge before the centre crop, as VJEPA2VideoProcessor computes it."""
    return int(crop * 256 / 224)


def build_manifest(
    *,
    model_id: str,
    revision: str,
    crop: int,
    patch: int,
    tubelet: int,
    hidden: int,
    frames: int,
    encoder_file: dict[str, Any],
    predictor_file: dict[str, Any] | None,
    dtype: str,
    self_test: bool,
) -> dict[str, Any]:
    """tamias.foundation.v1 manifest for the exported files (see src/lib/foundation/manifest.ts)."""
    if frames % tubelet:
        raise ValueError(f"frames ({frames}) must be a multiple of the tubelet size ({tubelet})")
    if crop % patch:
        raise ValueError(f"crop size ({crop}) must be a multiple of the patch size ({patch})")
    short = model_id.rsplit("/", 1)[-1]
    if self_test:
        license_block = {
            "spdx": "MIT",
            "name": "MIT (random weights, toolchain self-test)",
            "nonCommercial": False,
            "noDerivatives": False,
            "gated": False,
            "clinicalUse": "prohibited",
        }
    else:
        license_block = {
            "spdx": "MIT",
            "name": "MIT",
            "url": f"https://huggingface.co/{model_id}",
            "nonCommercial": False,
            "noDerivatives": False,
            "gated": False,
            "clinicalUse": "research-only",
            "notice": "Exported locally from Meta's MIT-licensed weights with scripts/vjepa2.",
        }
    image_input: dict[str, Any] = {
        "kind": "image-sequence",
        "name": "pixel_values_videos",
        "layout": "NTCHW",
        "frames": frames,
        "tubeletSize": tubelet,
        "size": [crop, crop],
        "resize": {"shortestEdge": resize_edge(crop)},
        "channels": 3,
        "rescale": 1 / 255,
        "mean": IMAGENET_MEAN,
        "std": IMAGENET_STD,
    }
    m: dict[str, Any] = {
        "schema": "tamias.foundation.v1",
        "runtime": "ort",
        "version": f"self-test-{dtype}" if self_test else f"{revision[:12]}-{dtype}",
        "family": "jepa",
        "license": license_block,
        "preferredEP": "auto",
    }
    if not self_test:
        m["source"] = {"hfRepo": model_id} | ({"revision": revision} if revision != "main" else {})
    files = [encoder_file] + ([predictor_file] if predictor_file else [])
    m["files"] = files
    if predictor_file:
        m["task"] = "world-model"
        m["name"] = f"V-JEPA 2 {short} (local export)" if not self_test else "V-JEPA 2 tiny (self-test)"
        m["input"] = image_input
        m["tokens"] = {
            "output": "last_hidden_state",
            "grid": [frames // tubelet, crop // patch, crop // patch],
            "dim": hidden,
            "dynamicFrames": True,
        }
        m["predictor"] = {
            "tokens": "encoder_tokens",
            "contextIdx": "context_idx",
            "targetIdx": "target_idx",
            "output": "predicted_tokens",
            "contextLeak": True,
        }
        m["targetNorm"] = "layernorm"
    else:
        m["task"] = "embedding"
        m["name"] = f"V-JEPA 2 {short} encoder (local export)" if not self_test else "V-JEPA 2 tiny encoder (self-test)"
        m["input"] = image_input
        m["output"] = {"name": "last_hidden_state", "pool": "mean", "dim": hidden, "normalize": False}
        m["maxBatch"] = 1
    # Stable key order makes diffs of re-exports readable.
    order = ["schema", "task", "runtime", "name", "version", "family", "license", "source", "files",
             "input", "tokens", "predictor", "targetNorm", "output", "maxBatch", "preferredEP"]
    return {k: m[k] for k in order if k in m}


def file_entry(out: Path, name: str, role: str, dtype: str) -> dict[str, Any]:
    entry: dict[str, Any] = {"role": role, "path": name, "sha256": sha256_file(out / name), "dtype": dtype}
    data = out / f"{name}_data"
    if data.exists():
        entry["externalData"] = [{"path": data.name, "sha256": sha256_file(data)}]
    return entry


def finalise_onnx(path: Path, fp16: bool, slim: bool) -> None:
    """Optional slimming and fp16 conversion; moves weights to external data past 1.9 GB."""
    import onnx

    model = onnx.load(str(path), load_external_data=True)
    if slim:
        import onnxslim

        model = onnxslim.slim(model)
    if fp16:
        from onnxruntime.transformers.onnx_model import OnnxModel

        # fp16 weights and compute, fp32 inputs and outputs (the app feeds Float32Array).
        # The converter appends its Cast nodes at the end of the graph: sort afterwards.
        om = OnnxModel(model)
        om.convert_float_to_float16(use_symbolic_shape_infer=False, keep_io_types=True)
        om.topological_sort()
        model = om.model
    data = path.with_name(path.name + "_data")
    if data.exists():
        data.unlink()
    big = model.ByteSize() > EXTERNAL_DATA_THRESHOLD
    onnx.save_model(model, str(path), save_as_external_data=big, all_tensors_to_one_file=True,
                    location=data.name if big else None)
    onnx.checker.check_model(str(path))


def load_model(args: argparse.Namespace):
    import torch
    from transformers import AutoModel, VJEPA2Config, VJEPA2Model

    if args.self_test:
        torch.manual_seed(args.seed)
        cfg = VJEPA2Config(**SELF_TEST_CONFIG)
        cfg._attn_implementation = "eager"
        model = VJEPA2Model(cfg).eval()
        # Saved so validate_vjepa2_onnx.py can reload the same random weights.
        model.save_pretrained(args.out / "torch-self-test")
        return model
    return AutoModel.from_pretrained(args.model, revision=args.revision, attn_implementation="eager",
                                     dtype=torch.float32).eval()


def export(args: argparse.Namespace) -> dict[str, Any]:
    import torch
    import torch.nn as nn

    model = load_model(args)
    cfg = model.config
    crop, patch, tubelet, hidden = int(cfg.crop_size), int(cfg.patch_size), int(cfg.tubelet_size), int(cfg.hidden_size)
    if args.export_frames % tubelet:
        raise SystemExit(f"--export-frames must be a multiple of the tubelet size ({tubelet})")

    class Encoder(nn.Module):
        def __init__(self, m: nn.Module):
            super().__init__()
            self.m = m

        def forward(self, pixel_values_videos: torch.Tensor) -> torch.Tensor:
            return self.m(pixel_values_videos=pixel_values_videos, skip_predictor=True).last_hidden_state

    class Predictor(nn.Module):
        def __init__(self, m: nn.Module):
            super().__init__()
            self.p = m.predictor

        def forward(self, encoder_tokens: torch.Tensor, context_idx: torch.Tensor, target_idx: torch.Tensor):
            return self.p(encoder_hidden_states=encoder_tokens, context_mask=[context_idx],
                          target_mask=[target_idx]).last_hidden_state

    args.out.mkdir(parents=True, exist_ok=True)
    g = torch.Generator().manual_seed(args.seed)
    x = torch.randn(1, args.export_frames, 3, crop, crop, generator=g)
    enc = Encoder(model).eval()
    with torch.no_grad():
        torch.onnx.export(
            enc, (x,), str(args.out / "encoder.onnx"), opset_version=args.opset, dynamo=False,
            input_names=["pixel_values_videos"], output_names=["last_hidden_state"],
            dynamic_axes={"pixel_values_videos": {0: "batch", 1: "frames"},
                          "last_hidden_state": {0: "batch", 1: "tokens"}},
        )
    dtype = "fp16" if args.fp16 else "fp32"
    finalise_onnx(args.out / "encoder.onnx", args.fp16, args.slim)
    predictor_entry = None
    if not args.no_predictor:
        with torch.no_grad():
            tokens = enc(x)
        n = tokens.shape[1]
        ctx = torch.arange(0, n // 2).unsqueeze(0)
        tgt = torch.arange(n // 2, n).unsqueeze(0)
        with torch.no_grad():
            torch.onnx.export(
                Predictor(model).eval(), (tokens, ctx, tgt), str(args.out / "predictor.onnx"),
                opset_version=args.opset, dynamo=False,
                input_names=["encoder_tokens", "context_idx", "target_idx"], output_names=["predicted_tokens"],
                dynamic_axes={"encoder_tokens": {0: "batch", 1: "tokens"}, "context_idx": {0: "batch", 1: "k_ctx"},
                              "target_idx": {0: "batch", 1: "k_tgt"}, "predicted_tokens": {0: "batch", 1: "k_tgt"}},
            )
        finalise_onnx(args.out / "predictor.onnx", args.fp16, args.slim)
        predictor_entry = file_entry(args.out, "predictor.onnx", "predictor", dtype)
    manifest = build_manifest(
        model_id=args.model, revision=args.revision, crop=crop, patch=patch, tubelet=tubelet, hidden=hidden,
        frames=args.manifest_frames, encoder_file=file_entry(args.out, "encoder.onnx", "encoder", dtype),
        predictor_file=predictor_entry, dtype=dtype, self_test=args.self_test,
    )
    (args.out / "tamias-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    import onnx
    import transformers

    info = {
        "model": "self-test (random weights)" if args.self_test else args.model,
        "revision": args.revision,
        "exportFrames": args.export_frames,
        "manifestFrames": args.manifest_frames,
        "opset": args.opset,
        "dtype": dtype,
        "slim": args.slim,
        "files": {p.name: p.stat().st_size for p in sorted(args.out.iterdir()) if p.is_file()},
        "versions": {"python": platform.python_version(), "torch": torch.__version__,
                     "transformers": transformers.__version__, "onnx": onnx.__version__},
    }
    (args.out / "export-info.json").write_text(json.dumps(info, indent=2) + "\n")
    return manifest


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--model", default=DEFAULT_MODEL, help="Hugging Face repo id or local folder")
    p.add_argument("--revision", default=DEFAULT_REVISION, help="commit to pin (written into the manifest)")
    p.add_argument("--out", type=Path, required=True)
    p.add_argument("--export-frames", type=int, default=4, help="frames in the dummy export input (even)")
    p.add_argument("--manifest-frames", type=int, default=16, help="clip length TAMIAS samples (even)")
    p.add_argument("--opset", type=int, default=17)
    p.add_argument("--fp16", action="store_true", help="convert weights to fp16 (inputs and outputs stay fp32)")
    p.add_argument("--slim", action="store_true", help="run onnxslim before saving")
    p.add_argument("--no-predictor", action="store_true", help="encoder only; writes an embedding manifest")
    p.add_argument("--self-test", action="store_true", help="tiny random model, no download")
    p.add_argument("--seed", type=int, default=0)
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    manifest = export(args)
    print(json.dumps({"out": str(args.out), "task": manifest["task"],
                      "files": [f["path"] for f in manifest["files"]]}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
