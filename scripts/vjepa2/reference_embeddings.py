#!/usr/bin/env python3
"""
Reference embeddings for an ONNX video encoder run on still images, computed with
NumPy preprocessing and onnxruntime (CPU). The unit tests compare TAMIAS's browser
pipeline (src/lib/foundation/preprocess.ts + engines/ort-engine.ts) against these
numbers, so the preprocessing here is written independently of the TypeScript code:

  1. synthetic RGB image, value (37 i + 11 c + 3 y + 7 x) mod 256 at pixel (x, y),
     channel c, for image number i;
  2. resize so the shorter side equals --shortest-edge (bilinear, half-pixel centres,
     no antialiasing; the longer side is int(edge * long / short)), then a centre crop
     of --size (offset floor((resized - size) / 2)), or a plain resize to --size when
     --shortest-edge is 0;
  3. v / 255, then (v - mean) / std per channel;
  4. the frame repeated --frames times: input [1, T, 3, H, W];
  5. the encoder's token output mean-pooled over tokens.

Usage (repo root; needs numpy and onnxruntime):
  python3 scripts/vjepa2/reference_embeddings.py --onnx examples/foundation/toy_jepa_encoder.onnx \\
      --size 16 --shortest-edge 18 --frames 2 --mean 0.5 0.5 0.5 --std 0.5 0.5 0.5 \\
      --width 24 --height 20 --count 3 --out tests/fixtures/foundation-sequence-embedding-refs.json
  python3 scripts/vjepa2/reference_embeddings.py --onnx /path/to/vjepa2/model.onnx \\
      --size 256 --shortest-edge 292 --frames 2 --width 320 --height 300 --count 2 --keep 16 --out refs.json
"""
from __future__ import annotations

import argparse
import json
import math
from pathlib import Path

import numpy as np
import onnxruntime as ort


def formula_image(i: int, width: int, height: int) -> np.ndarray:
    y, x, c = np.meshgrid(np.arange(height), np.arange(width), np.arange(3), indexing="ij")
    return ((37 * i + 11 * c + 3 * y + 7 * x) % 256).astype(np.float64)  # [H, W, 3]


def bilinear(img: np.ndarray, rh: int, rw: int, top: int, left: int, oh: int, ow: int) -> np.ndarray:
    """Sample the crop [top:top+oh, left:left+ow] of img resized to rh x rw."""
    h, w, _ = img.shape
    out = np.zeros((oh, ow, img.shape[2]))
    sy, sx = h / rh, w / rw
    for y in range(oh):
        fy = min(h - 1, max(0.0, (y + top + 0.5) * sy - 0.5))
        y0 = int(math.floor(fy))
        y1 = min(h - 1, y0 + 1)
        wy = fy - y0
        for x in range(ow):
            fx = min(w - 1, max(0.0, (x + left + 0.5) * sx - 0.5))
            x0 = int(math.floor(fx))
            x1 = min(w - 1, x0 + 1)
            wx = fx - x0
            top_row = img[y0, x0] * (1 - wx) + img[y0, x1] * wx
            bot_row = img[y1, x0] * (1 - wx) + img[y1, x1] * wx
            out[y, x] = top_row * (1 - wy) + bot_row * wy
    return out


def preprocess(img: np.ndarray, size: int, edge: int, mean: list[float], std: list[float]) -> np.ndarray:
    h, w, _ = img.shape
    if edge > 0:
        if h <= w:
            rh, rw = edge, int(edge * w / h)
        else:
            rh, rw = int(edge * h / w), edge
        top, left = (rh - size) // 2, (rw - size) // 2
    else:
        rh, rw, top, left = size, size, 0, 0
    v = bilinear(img, rh, rw, top, left, size, size) / 255.0
    v = (v - np.array(mean)) / np.array(std)
    return v.transpose(2, 0, 1).astype(np.float32)  # [3, H, W]


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--onnx", required=True, type=Path)
    ap.add_argument("--input-name", default="pixel_values_videos")
    ap.add_argument("--size", type=int, required=True)
    ap.add_argument("--shortest-edge", type=int, default=0)
    ap.add_argument("--frames", type=int, default=2)
    ap.add_argument("--mean", type=float, nargs=3, default=[0.485, 0.456, 0.406])
    ap.add_argument("--std", type=float, nargs=3, default=[0.229, 0.224, 0.225])
    ap.add_argument("--width", type=int, required=True)
    ap.add_argument("--height", type=int, required=True)
    ap.add_argument("--count", type=int, default=2)
    ap.add_argument("--keep", type=int, default=0, help="store only the first N values of each embedding (0 = all)")
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()

    sess = ort.InferenceSession(str(a.onnx), providers=["CPUExecutionProvider"])
    rows = []
    for i in range(a.count):
        frame = preprocess(formula_image(i, a.width, a.height), a.size, a.shortest_edge, a.mean, a.std)
        clip = np.repeat(frame[None, None], a.frames, axis=1)  # [1, T, 3, H, W]
        (tokens,) = sess.run(None, {a.input_name: clip})
        emb = tokens[0].astype(np.float64).mean(axis=0)
        rows.append({"norm": float(np.linalg.norm(emb)), "values": emb[: a.keep or None].tolist()})
    a.out.write_text(
        json.dumps(
            {
                "onnx": a.onnx.name,
                "onnxruntime": ort.__version__,
                "size": a.size,
                "shortestEdge": a.shortest_edge,
                "frames": a.frames,
                "width": a.width,
                "height": a.height,
                "embeddings": rows,
            },
            indent=1,
        )
        + "\n",
        encoding="utf-8",
    )
    print(f"wrote {a.out}: {len(rows)} embeddings of width {len(emb)}")


if __name__ == "__main__":
    main()
