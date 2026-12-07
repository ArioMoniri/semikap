#!/usr/bin/env python3
"""
Build the tiny foundation-model fixtures under examples/foundation/.

Everything here is synthetic and exists to exercise TAMIAS's foundation-model
code paths (embedding extraction, kNN / linear probe / retrieval / CKA,
JEPA-style latent prediction) in unit and end-to-end tests. None of it is a
medical model.

Outputs (all a few KB):
  toy_encoder.onnx          embedding encoder A: 8x8 average pool -> 48 -> 16, tanh
  toy_encoder_int8.onnx     encoder A after onnxruntime dynamic int8 quantisation
                            (benchmark a model against its own quantisation)
  toy_encoder_b.onnx        embedding encoder B: 4x4 average pool -> 192 -> 16, relu
                            (benchmark two different models against each other)
  toy_jepa_encoder.onnx     JEPA-style encoder: 4x4 patches per frame -> 8-d tokens
  toy_jepa_predictor.onnx   JEPA-style predictor: for each target token, mixes the
                            token at the same position one frame earlier with the
                            mean of the context tokens
  *.json                    tamias.foundation.v1 manifests with sha256
  images/*.png + labels.csv 24 labelled 32x32 RGB images, 3 classes
  clip/frame_*.png          4-frame 16x16 clip of a square moving right

Requirements: numpy, onnx, onnxruntime, pillow.
Run from the repo root: python3 scripts/build_foundation_fixtures.py
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper
from PIL import Image

OUT = Path(__file__).resolve().parent.parent / "examples" / "foundation"
OPSET = 17
RESCALE = 1.0 / 255.0

LICENSE = {
    "spdx": "Apache-2.0",
    "name": "Apache-2.0 (synthetic test fixture)",
    "nonCommercial": False,
    "noDerivatives": False,
    "gated": False,
    "clinicalUse": "prohibited",
}


def save_model(graph: onnx.GraphProto, path: Path) -> None:
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", OPSET)], producer_name="tamias-fixtures")
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, path)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


# ---------------------------------------------------------------------------
# Embedding encoders
# ---------------------------------------------------------------------------

def build_encoder(path: Path, pool: int, dim_out: int, act: str, seed: int) -> None:
    side = 32 // pool
    feat = 3 * side * side
    rng = np.random.default_rng(seed)
    w = (rng.normal(size=(feat, dim_out)) / np.sqrt(feat) * 2.0).astype(np.float32)
    b = (rng.normal(size=(dim_out,)) * 0.05).astype(np.float32)
    x = helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, ["N", 3, 32, 32])
    y = helper.make_tensor_value_info("embeddings", TensorProto.FLOAT, ["N", dim_out])
    nodes = [
        helper.make_node("AveragePool", ["pixel_values"], ["pooled"], kernel_shape=[pool, pool], strides=[pool, pool]),
        helper.make_node("Flatten", ["pooled"], ["flat"], axis=1),
        helper.make_node("MatMul", ["flat", "W"], ["proj"]),
        helper.make_node("Add", ["proj", "b"], ["pre"]),
        helper.make_node("Tanh" if act == "tanh" else "Relu", ["pre"], ["embeddings"]),
    ]
    graph = helper.make_graph(
        nodes, f"ToyEncoder_pool{pool}", [x], [y],
        initializer=[numpy_helper.from_array(w, "W"), numpy_helper.from_array(b, "b")],
    )
    save_model(graph, path)


def quantize_int8(src: Path, dst: Path) -> None:
    from onnxruntime.quantization import QuantType, quantize_dynamic

    quantize_dynamic(str(src), str(dst), weight_type=QuantType.QInt8, op_types_to_quantize=["MatMul"])


def embedding_manifest(name: str, version: str, file: Path, dtype: str, dim: int) -> dict:
    return {
        "schema": "tamias.foundation.v1",
        "task": "embedding",
        "runtime": "ort",
        "name": name,
        "version": version,
        "family": "other",
        "license": LICENSE,
        "files": [{"role": "encoder", "path": file.name, "sha256": sha256(file), "dtype": dtype}],
        "input": {
            "kind": "image",
            "name": "pixel_values",
            "size": [32, 32],
            "channels": 3,
            "rescale": RESCALE,
            "mean": [0.5, 0.5, 0.5],
            "std": [0.5, 0.5, 0.5],
            "layout": "NCHW",
        },
        "output": {"name": "embeddings", "pool": "none", "dim": dim, "normalize": False},
        "preferredEP": "wasm",
    }


# ---------------------------------------------------------------------------
# JEPA-style encoder + predictor
# ---------------------------------------------------------------------------
PATCH = 4
SIDE = 16
GRID = SIDE // PATCH  # 4 x 4 tokens per frame
TOK_PER_FRAME = GRID * GRID
TOK_DIM = 8


def build_jepa_encoder(path: Path, seed: int) -> None:
    rng = np.random.default_rng(seed)
    w = (rng.normal(size=(3 * PATCH * PATCH, TOK_DIM)) / np.sqrt(48) * 2.0).astype(np.float32)
    x = helper.make_tensor_value_info("pixel_values_videos", TensorProto.FLOAT, [1, "T", 3, SIDE, SIDE])
    y = helper.make_tensor_value_info("last_hidden_state", TensorProto.FLOAT, [1, "tokens", TOK_DIM])
    shape7 = np.array([1, -1, 3, GRID, PATCH, GRID, PATCH], dtype=np.int64)
    shape3 = np.array([1, -1, 3 * PATCH * PATCH], dtype=np.int64)
    nodes = [
        helper.make_node("Reshape", ["pixel_values_videos", "shape7"], ["split"]),
        # [B, T, C, PY, Y, PX, X] -> [B, T, PY, PX, C, Y, X]
        helper.make_node("Transpose", ["split"], ["patches"], perm=[0, 1, 3, 5, 2, 4, 6]),
        helper.make_node("Reshape", ["patches", "shape3"], ["flat"]),
        helper.make_node("MatMul", ["flat", "W"], ["last_hidden_state"]),
    ]
    graph = helper.make_graph(
        nodes, "ToyJepaEncoder", [x], [y],
        initializer=[
            numpy_helper.from_array(shape7, "shape7"),
            numpy_helper.from_array(shape3, "shape3"),
            numpy_helper.from_array(w, "W"),
        ],
    )
    save_model(graph, path)


def build_jepa_predictor(path: Path) -> None:
    tokens = helper.make_tensor_value_info("encoder_tokens", TensorProto.FLOAT, [1, "N", TOK_DIM])
    ctx = helper.make_tensor_value_info("context_idx", TensorProto.INT64, [1, "k_ctx"])
    tgt = helper.make_tensor_value_info("target_idx", TensorProto.INT64, [1, "k_tgt"])
    out = helper.make_tensor_value_info("predicted_tokens", TensorProto.FLOAT, [1, "k_tgt", TOK_DIM])
    inits = [
        numpy_helper.from_array(np.array(TOK_PER_FRAME, dtype=np.int64), "per_frame"),
        numpy_helper.from_array(np.array([1], dtype=np.int64), "one_idx"),
        numpy_helper.from_array(np.array(0.8, dtype=np.float32), "alpha"),
        numpy_helper.from_array(np.array(0.2, dtype=np.float32), "beta"),
    ]
    nodes = [
        # N = shape(encoder_tokens)[1]
        helper.make_node("Shape", ["encoder_tokens"], ["tok_shape"]),
        helper.make_node("Gather", ["tok_shape", "one_idx"], ["n_vec"], axis=0),
        helper.make_node("Squeeze", ["n_vec"], ["n"]),
        # previous-frame index, wrapping frame 0 to the last frame
        helper.make_node("Sub", ["target_idx", "per_frame"], ["prev_raw"]),
        helper.make_node("Add", ["prev_raw", "n"], ["prev_wrap"]),
        helper.make_node("GreaterOrEqual", ["target_idx", "per_frame"], ["has_prev"]),
        helper.make_node("Where", ["has_prev", "prev_raw", "prev_wrap"], ["prev_idx"]),
        # encoder_tokens[0] : [N, D]
        helper.make_node("Squeeze", ["encoder_tokens", "zero_axis"], ["tok2d"]),
        helper.make_node("Gather", ["tok2d", "prev_idx"], ["prev_tok"], axis=0),  # [1, k_tgt, D]
        helper.make_node("Gather", ["tok2d", "context_idx"], ["ctx_tok"], axis=0),  # [1, k_ctx, D]
        helper.make_node("ReduceMean", ["ctx_tok"], ["ctx_mean"], axes=[1], keepdims=1),  # [1, 1, D]
        helper.make_node("Mul", ["prev_tok", "alpha"], ["a_part"]),
        helper.make_node("Mul", ["ctx_mean", "beta"], ["b_part"]),
        helper.make_node("Add", ["a_part", "b_part"], ["predicted_tokens"]),
    ]
    inits.append(numpy_helper.from_array(np.array([0], dtype=np.int64), "zero_axis"))
    graph = helper.make_graph(nodes, "ToyJepaPredictor", [tokens, ctx, tgt], [out], initializer=inits)
    save_model(graph, path)


# ---------------------------------------------------------------------------
# Synthetic images
# ---------------------------------------------------------------------------
CLASSES = ["left", "upper", "central"]
PER_CLASS = 8


def make_image(cls: str, rng: np.random.Generator) -> np.ndarray:
    img = rng.normal(90, 40, size=(32, 32, 3))
    jitter = int(rng.integers(-5, 6))
    if cls == "left":
        img[:, : 14 + jitter, :] += 22
    elif cls == "upper":
        img[: 14 + jitter, :, :] += 22
    else:
        c = 16 + jitter
        img[c - 7 : c + 7, c - 7 : c + 7, :] += 26
    img[..., 0] += rng.normal(0, 25)  # slight per-image tint
    return np.clip(img, 0, 255).astype(np.uint8)


def build_images() -> list[tuple[str, str]]:
    rng = np.random.default_rng(13)
    img_dir = OUT / "images"
    img_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for cls in CLASSES:
        for i in range(PER_CLASS):
            name = f"{cls}_{i:02d}.png"
            Image.fromarray(make_image(cls, rng), "RGB").save(img_dir / name, optimize=True)
            rows.append((name, cls))
    with open(OUT / "images" / "labels.csv", "w", encoding="utf-8") as f:
        f.write("file,label\n")
        for name, cls in rows:
            f.write(f"{name},{cls}\n")
    return rows


def build_clip(frames: int = 4) -> None:
    clip_dir = OUT / "clip"
    clip_dir.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(5)
    for t in range(frames):
        img = np.full((SIDE, SIDE, 3), 40.0) + rng.normal(0, 4, size=(SIDE, SIDE, 3))
        x0 = 2 + 3 * t
        img[5:11, x0 : x0 + 5, :] = 220
        Image.fromarray(np.clip(img, 0, 255).astype(np.uint8), "RGB").save(clip_dir / f"frame_{t}.png", optimize=True)


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)

    enc_a = OUT / "toy_encoder.onnx"
    enc_a8 = OUT / "toy_encoder_int8.onnx"
    enc_b = OUT / "toy_encoder_b.onnx"
    build_encoder(enc_a, pool=8, dim_out=16, act="tanh", seed=1)
    quantize_int8(enc_a, enc_a8)
    build_encoder(enc_b, pool=4, dim_out=16, act="relu", seed=2)

    manifests = {
        "toy_encoder.json": embedding_manifest("Toy encoder A", "1.0.0", enc_a, "fp32", 16),
        "toy_encoder_int8.json": embedding_manifest("Toy encoder A", "1.0.0-int8", enc_a8, "int8", 16),
        "toy_encoder_b.json": embedding_manifest("Toy encoder B", "1.0.0", enc_b, "fp32", 16),
    }

    jepa_enc = OUT / "toy_jepa_encoder.onnx"
    jepa_pred = OUT / "toy_jepa_predictor.onnx"
    build_jepa_encoder(jepa_enc, seed=3)
    build_jepa_predictor(jepa_pred)
    manifests["toy_jepa.json"] = {
        "schema": "tamias.foundation.v1",
        "task": "world-model",
        "runtime": "ort",
        "name": "Toy JEPA",
        "version": "1.0.0",
        "family": "jepa",
        "license": LICENSE,
        "files": [
            {"role": "encoder", "path": jepa_enc.name, "sha256": sha256(jepa_enc), "dtype": "fp32"},
            {"role": "predictor", "path": jepa_pred.name, "sha256": sha256(jepa_pred), "dtype": "fp32"},
        ],
        "input": {
            "kind": "image-sequence",
            "name": "pixel_values_videos",
            "size": [SIDE, SIDE],
            "channels": 3,
            "rescale": RESCALE,
            "mean": [0.5, 0.5, 0.5],
            "std": [0.5, 0.5, 0.5],
            "layout": "NTCHW",
            "frames": 4,
            "tubeletSize": 1,
        },
        "tokens": {"output": "last_hidden_state", "grid": [4, GRID, GRID], "dim": TOK_DIM, "dynamicFrames": True},
        "predictor": {
            "tokens": "encoder_tokens",
            "contextIdx": "context_idx",
            "targetIdx": "target_idx",
            "output": "predicted_tokens",
            "contextLeak": True,
        },
        "targetNorm": "layernorm",
        "preferredEP": "wasm",
    }

    for name, m in manifests.items():
        (OUT / name).write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8")

    build_images()
    build_clip()

    # Sanity check with onnxruntime (CPU).
    import onnxruntime as ort

    x = np.random.default_rng(0).random((2, 3, 32, 32), dtype=np.float32)
    for p in (enc_a, enc_a8, enc_b):
        (e,) = ort.InferenceSession(str(p)).run(None, {"pixel_values": x})
        assert e.shape == (2, 16), e.shape
    v = np.random.default_rng(0).random((1, 4, 3, SIDE, SIDE), dtype=np.float32)
    (tok,) = ort.InferenceSession(str(jepa_enc)).run(None, {"pixel_values_videos": v})
    assert tok.shape == (1, 4 * TOK_PER_FRAME, TOK_DIM), tok.shape
    ctx_idx = np.arange(0, 48, dtype=np.int64)[None]
    tgt_idx = np.arange(48, 64, dtype=np.int64)[None]
    (pred,) = ort.InferenceSession(str(jepa_pred)).run(
        None, {"encoder_tokens": tok, "context_idx": ctx_idx, "target_idx": tgt_idx}
    )
    expect = 0.8 * tok[0, 32:48][None] + 0.2 * tok[0, :48].mean(0)[None, None]
    assert np.allclose(pred, expect, atol=1e-5)
    total = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    print(f"wrote {OUT} ({total / 1024:.1f} KB)")


if __name__ == "__main__":
    main()
