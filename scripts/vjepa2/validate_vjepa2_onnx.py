#!/usr/bin/env python3
"""
Compare an ONNX export of V-JEPA 2 (export_vjepa2_onnx.py) with the PyTorch model.

Checks, all on CPU with fixed seeds:
  encoder     random clips at several even frame counts (--frames), proving the dynamic
              frames axis; each output token compared by max |diff| and cosine
  still       synthetic still images preprocessed the way TAMIAS does in the browser
              (shortest-edge resize, centre crop, ImageNet normalisation, frame repeated
              to fill the tubelet) and mean-pooled, as the embedding benchmark uses them
  predictor   several context/target splits (contiguous halves, random subsets, a
              future-frame split) on encoder tokens from PyTorch

Pass/fail thresholds: fp32 needs max |diff| <= --atol on every token; every dtype needs
mean token cosine >= --min-mean-cosine and minimum token cosine >= --min-cosine. The report
is written as JSON (--report) and the exit code is 1 if any check fails.

Usage (repo root):
  python scripts/vjepa2/validate_vjepa2_onnx.py --onnx-dir out/vjepa2-vitl
  python scripts/vjepa2/validate_vjepa2_onnx.py --onnx-dir out/vjepa2-tiny     # after --self-test
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path
from typing import Any

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from reference_embeddings import formula_image, preprocess  # noqa: E402

IMAGENET_MEAN = [0.485, 0.456, 0.406]
IMAGENET_STD = [0.229, 0.224, 0.225]


def compare(ref: np.ndarray, got: np.ndarray) -> dict[str, float]:
    """Token-wise comparison of [..., D] arrays."""
    if ref.shape != got.shape:
        raise ValueError(f"shape mismatch: reference {ref.shape}, onnx {got.shape}")
    a = ref.reshape(-1, ref.shape[-1]).astype(np.float64)
    b = got.reshape(-1, got.shape[-1]).astype(np.float64)
    diff = np.abs(a - b)
    na = np.linalg.norm(a, axis=1)
    nb = np.linalg.norm(b, axis=1)
    cos = np.sum(a * b, axis=1) / np.maximum(na * nb, 1e-12)
    return {
        "maxAbs": float(diff.max()),
        "meanAbs": float(diff.mean()),
        "meanCosine": float(cos.mean()),
        "minCosine": float(cos.min()),
        "tokens": int(a.shape[0]),
    }


def verdict(stats: dict[str, float], *, fp32: bool, atol: float, min_cos: float, min_mean_cos: float) -> list[str]:
    problems = []
    if fp32 and not stats["maxAbs"] <= atol:
        problems.append(f"max |diff| {stats['maxAbs']:.3g} > {atol:g}")
    if not stats["meanCosine"] >= min_mean_cos:
        problems.append(f"mean cosine {stats['meanCosine']:.6f} < {min_mean_cos:g}")
    if not stats["minCosine"] >= min_cos:
        problems.append(f"min cosine {stats['minCosine']:.6f} < {min_cos:g}")
    return problems


def mask_cases(grid: tuple[int, int, int], seed: int) -> list[tuple[str, np.ndarray, np.ndarray]]:
    """Context/target index sets over a [t, h, w] token grid (row-major, time first)."""
    t, h, w = grid
    n = t * h * w
    rng = np.random.default_rng(seed)
    cases = [("halves", np.arange(0, n // 2), np.arange(n // 2, n))]
    perm = rng.permutation(n)
    k = max(1, n // 4)
    cases.append(("random-quarter", np.sort(perm[k:]), np.sort(perm[:k])))
    perm = rng.permutation(n)
    k = max(1, (3 * n) // 4)
    cases.append(("random-three-quarters", np.sort(perm[k:]), np.sort(perm[:k])))
    if t >= 2:
        per = h * w
        cases.append(("future-frame", np.arange(0, (t - 1) * per), np.arange((t - 1) * per, n)))
    return cases


def load_torch_model(model: str, revision: str | None):
    import torch
    from transformers import AutoModel

    kw: dict[str, Any] = {"attn_implementation": "eager", "torch_dtype": torch.float32}
    if revision and not Path(model).exists():
        kw["revision"] = revision
    return AutoModel.from_pretrained(model, **kw).eval()


def run(args: argparse.Namespace) -> dict[str, Any]:
    import onnxruntime as ort
    import torch

    manifest = json.loads((args.onnx_dir / "tamias-manifest.json").read_text())
    files = {f["role"]: f for f in manifest["files"]}
    fp32 = files["encoder"].get("dtype", "fp32") == "fp32"
    model_id = args.model
    revision = args.revision
    if model_id is None:
        if (args.onnx_dir / "torch-self-test").exists():
            model_id = str(args.onnx_dir / "torch-self-test")
        else:
            model_id = manifest.get("source", {}).get("hfRepo")
            revision = revision or manifest.get("source", {}).get("revision")
    if not model_id:
        raise SystemExit("no --model given and the manifest names no source.hfRepo")
    model = load_torch_model(model_id, revision)
    cfg = model.config
    crop, patch, tubelet = int(cfg.crop_size), int(cfg.patch_size), int(cfg.tubelet_size)
    so = ort.SessionOptions()
    so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
    enc = ort.InferenceSession(str(args.onnx_dir / files["encoder"]["path"]), so, providers=["CPUExecutionProvider"])
    pred = None
    if "predictor" in files:
        pred = ort.InferenceSession(str(args.onnx_dir / files["predictor"]["path"]), so,
                                    providers=["CPUExecutionProvider"])
    th = {"fp32": fp32, "atol": args.atol, "min_cos": args.min_cosine, "min_mean_cos": args.min_mean_cosine}
    checks: list[dict[str, Any]] = []

    def record(kind: str, label: str, stats: dict[str, float]) -> None:
        problems = verdict(stats, **th)
        checks.append({"check": kind, "case": label, **stats, "ok": not problems, "problems": problems})
        state = "ok  " if not problems else "FAIL"
        print(f"{state} {kind:9s} {label:28s} max|d| {stats['maxAbs']:.3g}  cos mean {stats['meanCosine']:.6f}"
              f" min {stats['minCosine']:.6f}" + ("" if not problems else "  " + "; ".join(problems)))

    g = torch.Generator().manual_seed(args.seed)
    tokens_for_predictor = None
    for t in args.frames:
        if t % tubelet:
            raise SystemExit(f"--frames values must be multiples of the tubelet size ({tubelet})")
        x = torch.randn(1, t, 3, crop, crop, generator=g)
        with torch.no_grad():
            ref = model(pixel_values_videos=x, skip_predictor=True).last_hidden_state
        got = enc.run(None, {"pixel_values_videos": x.numpy()})[0]
        record("encoder", f"random T={t}", compare(ref.numpy(), got))
        if t == args.predictor_frames:
            tokens_for_predictor = (ref, t)

    edge = int(crop * 256 / 224)
    for i in range(args.images):
        img = formula_image(i, args.image_size[0], args.image_size[1])
        frame = preprocess(img, crop, edge, IMAGENET_MEAN, IMAGENET_STD)  # [3, crop, crop]
        clip = np.repeat(frame[None, None], tubelet, axis=1).astype(np.float32)  # [1, T, 3, H, W]
        with torch.no_grad():
            ref = model(pixel_values_videos=torch.from_numpy(clip), skip_predictor=True).last_hidden_state.numpy()
        got = enc.run(None, {"pixel_values_videos": clip})[0]
        record("still", f"image {i} mean-pooled", compare(ref.mean(axis=1), got.mean(axis=1)))

    if pred is not None:
        if tokens_for_predictor is None:
            t = args.predictor_frames
            x = torch.randn(1, t, 3, crop, crop, generator=g)
            with torch.no_grad():
                tokens_for_predictor = (model(pixel_values_videos=x, skip_predictor=True).last_hidden_state, t)
        tokens, t = tokens_for_predictor
        grid = (t // tubelet, crop // patch, crop // patch)
        for label, ctx, tgt in mask_cases(grid, args.seed):
            c = torch.from_numpy(ctx.astype(np.int64))[None]
            tg = torch.from_numpy(tgt.astype(np.int64))[None]
            with torch.no_grad():
                ref = model.predictor(encoder_hidden_states=tokens, context_mask=[c], target_mask=[tg]).last_hidden_state
            got = pred.run(None, {"encoder_tokens": tokens.numpy(), "context_idx": c.numpy(), "target_idx": tg.numpy()})[0]
            record("predictor", f"{label} ({len(ctx)}->{len(tgt)})", compare(ref.numpy(), got))

    import onnxruntime
    import transformers

    return {
        "onnxDir": str(args.onnx_dir),
        "model": model_id,
        "revision": revision,
        "dtype": files["encoder"].get("dtype", "fp32"),
        "thresholds": {"atol": args.atol if fp32 else None, "minCosine": args.min_cosine,
                       "minMeanCosine": args.min_mean_cosine},
        "versions": {"torch": torch.__version__, "transformers": transformers.__version__,
                     "onnxruntime": onnxruntime.__version__},
        "checks": checks,
        "ok": all(c["ok"] for c in checks) and len(checks) > 0,
    }


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--onnx-dir", type=Path, required=True, help="folder written by export_vjepa2_onnx.py")
    p.add_argument("--model", default=None, help="PyTorch weights (default: the manifest's source, or the "
                                                  "self-test weights saved next to the export)")
    p.add_argument("--revision", default=None)
    p.add_argument("--frames", type=int, nargs="+", default=[2, 4, 8])
    p.add_argument("--predictor-frames", type=int, default=4)
    p.add_argument("--images", type=int, default=2, help="synthetic still images to check")
    p.add_argument("--image-size", type=int, nargs=2, default=[320, 300], metavar=("W", "H"))
    p.add_argument("--atol", type=float, default=5e-3, help="max |diff| for fp32 exports")
    p.add_argument("--min-cosine", type=float, default=0.99)
    p.add_argument("--min-mean-cosine", type=float, default=0.999)
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--report", type=Path, default=None, help="JSON report (default: <onnx-dir>/validation.json)")
    return p.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    report = run(args)
    out = args.report or (args.onnx_dir / "validation.json")
    out.write_text(json.dumps(report, indent=2, default=lambda v: None if isinstance(v, float) and math.isnan(v) else v)
                   + "\n")
    print(("PASS" if report["ok"] else "FAIL") + f": {sum(c['ok'] for c in report['checks'])}/"
          f"{len(report['checks'])} checks, report {out}")
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
