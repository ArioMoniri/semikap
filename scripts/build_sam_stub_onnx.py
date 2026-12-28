#!/usr/bin/env python3
"""
Build examples/sam-stub/: a stand-in SAM encoder and decoder pair, for tests
of Review > Segment that must not download a model (#127). No trained
weights: the decoder draws the prompts themselves.

The two graphs have the input and output names, types and ranks of the
supported SAM 2.1 export (onnx-community/sam2.1-hiera-*-ONNX), so the app
loads and runs them on the same code path as the real model.

  encoder  pixel_values        float [1, 3, 1024, 1024]
           image_embeddings.0  float [1, 32, 256, 256]   the image, averaged
           image_embeddings.1  float [1, 64, 128, 128]   over channels and
           image_embeddings.2  float [1, 256, 64, 64]    pooled to each size

  decoder  input_points        float [1, 1, N, 2]   (x, y) in 1024 x 1024 input space
           input_labels        int64 [1, 1, N]      1 include, 0 exclude,
                                                    2 / 3 box corners, -1 padding
           input_boxes         float [1, B, 4]      read by name only (the app
                                                    sends boxes as corners)
           image_embeddings.0, .1, .2               read by name only
           iou_scores          float [1, 1, 3]      0.9, 0.6, 0.3
           pred_masks          float [1, 1, 3, 256, 256]   logits, +10 inside, -10 outside
           object_score_logits float [1, 1, 1]      10

The mask, on the 256 x 256 grid whose cell (r, c) has its centre at
((c + 0.5) * 4, (r + 0.5) * 4) in input space:
  inside  = every box (between corners 2 and 3, edges included)
            or within RADIUS of an include point,
  minus     everything within RADIUS of an exclude point.
All three masks are the same.

Needs onnx and numpy:  pip install onnx numpy
Run from the repository root:  python3 scripts/build_sam_stub_onnx.py
Check (needs onnxruntime):      python3 scripts/build_sam_stub_onnx.py --check
"""
import json
import sys
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

OUT = Path("examples/sam-stub")
# Radius of the disc around a point, in 1024 x 1024 input space.
RADIUS = 96.0
GRID = 256
CELL = 1024 / GRID
OPSET = 18


def const(name, value, dtype=np.float32):
    return numpy_helper.from_array(np.array(value, dtype=dtype), name)


def model(graph, doc):
    m = helper.make_model(
        graph,
        producer_name="tamias-test-kit",
        opset_imports=[helper.make_opsetid("", OPSET)],
        doc_string=doc,
    )
    m.ir_version = 8
    onnx.checker.check_model(m, full_check=True)
    return m


def encoder():
    x = helper.make_tensor_value_info("pixel_values", TensorProto.FLOAT, ["batch_size", 3, 1024, 1024])
    sizes = [(32, 256, 4), (64, 128, 8), (256, 64, 16)]
    outs = [
        helper.make_tensor_value_info(f"image_embeddings.{i}", TensorProto.FLOAT, ["batch_size", c, s, s])
        for i, (c, s, _) in enumerate(sizes)
    ]
    nodes = [helper.make_node("ReduceMean", ["pixel_values", "chan"], ["gray"], keepdims=1)]
    inits = [const("chan", [1], np.int64)]
    for i, (c, s, k) in enumerate(sizes):
        nodes.append(helper.make_node("AveragePool", ["gray"], [f"pool{i}"], kernel_shape=[k, k], strides=[k, k]))
        nodes.append(helper.make_node("Expand", [f"pool{i}", f"shape{i}"], [f"image_embeddings.{i}"]))
        inits.append(const(f"shape{i}", [1, c, s, s], np.int64))
    g = helper.make_graph(nodes, "SamStubEncoder", [x], outs, inits)
    return model(g, "Stand-in SAM 2.1 image encoder for tests: pooled image, no trained weights.")


def decoder():
    f, i64 = TensorProto.FLOAT, TensorProto.INT64
    inputs = [
        helper.make_tensor_value_info("input_points", f, ["batch_size", 1, "num_points_per_image", 2]),
        helper.make_tensor_value_info("input_labels", i64, ["batch_size", 1, "num_points_per_image"]),
        helper.make_tensor_value_info("input_boxes", f, ["batch_size", "num_boxes_per_image", 4]),
        helper.make_tensor_value_info("image_embeddings.0", f, ["batch_size", 32, 256, 256]),
        helper.make_tensor_value_info("image_embeddings.1", f, ["batch_size", 64, 128, 128]),
        helper.make_tensor_value_info("image_embeddings.2", f, ["batch_size", 256, 64, 64]),
    ]
    outputs = [
        helper.make_tensor_value_info("iou_scores", f, ["batch_size", 1, 3]),
        helper.make_tensor_value_info("pred_masks", f, ["batch_size", 1, 3, GRID, GRID]),
        helper.make_tensor_value_info("object_score_logits", f, ["batch_size", 1, 1]),
    ]
    inits = [
        const("pts_shape", [-1, 2], np.int64),
        const("flat", [-1], np.int64),
        const("col", [-1, 1, 1], np.int64),
        const("zero_i", 0, np.int64),
        const("one_i", 1, np.int64),
        const("one_start", [1], np.int64),
        const("big_end", [2**62], np.int64),
        const("axis0", [0], np.int64),
        const("pad_row", [[0.0, 0.0]]),
        const("range_start", 0.0),
        const("range_end", float(GRID)),
        const("range_step", 1.0),
        const("half", 0.5),
        const("cell", CELL),
        const("row_shape", [1, 1, GRID], np.int64),
        const("col_shape", [1, GRID, 1], np.int64),
        const("r2", RADIUS * RADIUS),
        const("lab_inc", 1.0),
        const("lab_exc", 0.0),
        const("lab_tl", 2.0),
        const("one_f", 1.0),
        const("gain", 20.0),
        const("bias", 10.0),
        const("mask_shape", [1, 1, 1, GRID, GRID], np.int64),
        const("iou", [[[0.9, 0.6, 0.3]]]),
        const("obj", [[[10.0]]]),
    ]
    n = helper.make_node
    nodes = [
        # Points as [N, 2] and labels as [N] floats.
        n("Reshape", ["input_points", "pts_shape"], ["P"]),
        n("Reshape", ["input_labels", "flat"], ["L64"]),
        n("Cast", ["L64"], ["L"], to=TensorProto.FLOAT),
        n("Gather", ["P", "zero_i"], ["px"], axis=1),
        n("Gather", ["P", "one_i"], ["py"], axis=1),
        n("Reshape", ["px", "col"], ["px3"]),
        n("Reshape", ["py", "col"], ["py3"]),
        # The next point of each point (the bottom-right corner after a top-left one).
        n("Slice", ["P", "one_start", "big_end", "axis0"], ["P_rest"]),
        n("Concat", ["P_rest", "pad_row"], ["Q"], axis=0),
        n("Gather", ["Q", "zero_i"], ["qx"], axis=1),
        n("Gather", ["Q", "one_i"], ["qy"], axis=1),
        n("Reshape", ["qx", "col"], ["qx3"]),
        n("Reshape", ["qy", "col"], ["qy3"]),
        # Cell centres in input space: GX [1, 1, 256], GY [1, 256, 1].
        n("Range", ["range_start", "range_end", "range_step"], ["idx"]),
        n("Add", ["idx", "half"], ["idx_c"]),
        n("Mul", ["idx_c", "cell"], ["centre"]),
        n("Reshape", ["centre", "row_shape"], ["GX"]),
        n("Reshape", ["centre", "col_shape"], ["GY"]),
        # Distance squared of every cell to every point: [N, 256, 256].
        n("Sub", ["GX", "px3"], ["dx"]),
        n("Sub", ["GY", "py3"], ["dy"]),
        n("Mul", ["dx", "dx"], ["dx2"]),
        n("Mul", ["dy", "dy"], ["dy2"]),
        n("Add", ["dx2", "dy2"], ["d2"]),
        n("Less", ["d2", "r2"], ["near_b"]),
        n("Cast", ["near_b"], ["near"], to=TensorProto.FLOAT),
        # Which points are which.
        n("Equal", ["L", "lab_inc"], ["is_inc_b"]),
        n("Equal", ["L", "lab_exc"], ["is_exc_b"]),
        n("Equal", ["L", "lab_tl"], ["is_tl_b"]),
        n("Cast", ["is_inc_b"], ["is_inc_f"], to=TensorProto.FLOAT),
        n("Cast", ["is_exc_b"], ["is_exc_f"], to=TensorProto.FLOAT),
        n("Cast", ["is_tl_b"], ["is_tl_f"], to=TensorProto.FLOAT),
        n("Reshape", ["is_inc_f", "col"], ["is_inc"]),
        n("Reshape", ["is_exc_f", "col"], ["is_exc"]),
        n("Reshape", ["is_tl_f", "col"], ["is_tl"]),
        # Discs around include and exclude points.
        n("Mul", ["near", "is_inc"], ["inc_n"]),
        n("Mul", ["near", "is_exc"], ["exc_n"]),
        n("ReduceMax", ["inc_n", "axis0"], ["inc"], keepdims=0),
        n("ReduceMax", ["exc_n", "axis0"], ["exc"], keepdims=0),
        # Boxes: from a top-left corner (label 2) to the point after it.
        n("Min", ["px3", "qx3"], ["bx0"]),
        n("Max", ["px3", "qx3"], ["bx1"]),
        n("Min", ["py3", "qy3"], ["by0"]),
        n("Max", ["py3", "qy3"], ["by1"]),
        n("GreaterOrEqual", ["GX", "bx0"], ["gx0_b"]),
        n("LessOrEqual", ["GX", "bx1"], ["gx1_b"]),
        n("GreaterOrEqual", ["GY", "by0"], ["gy0_b"]),
        n("LessOrEqual", ["GY", "by1"], ["gy1_b"]),
        n("Cast", ["gx0_b"], ["gx0"], to=TensorProto.FLOAT),
        n("Cast", ["gx1_b"], ["gx1"], to=TensorProto.FLOAT),
        n("Cast", ["gy0_b"], ["gy0"], to=TensorProto.FLOAT),
        n("Cast", ["gy1_b"], ["gy1"], to=TensorProto.FLOAT),
        n("Mul", ["gx0", "gx1"], ["in_x"]),
        n("Mul", ["gy0", "gy1"], ["in_y"]),
        n("Mul", ["in_x", "in_y"], ["in_xy"]),
        n("Mul", ["in_xy", "is_tl"], ["box_n"]),
        n("ReduceMax", ["box_n", "axis0"], ["box"], keepdims=0),
        # Inside: boxes or include discs, minus exclude discs. As logits, three times.
        n("Max", ["inc", "box"], ["fg"]),
        n("Sub", ["one_f", "exc"], ["keep"]),
        n("Mul", ["fg", "keep"], ["m"]),
        n("Mul", ["m", "gain"], ["m20"]),
        n("Sub", ["m20", "bias"], ["logit"]),
        n("Reshape", ["logit", "mask_shape"], ["logit5"]),
        n("Concat", ["logit5", "logit5", "logit5"], ["pred_masks"], axis=2),
        n("Identity", ["iou"], ["iou_scores"]),
        n("Identity", ["obj"], ["object_score_logits"]),
    ]
    g = helper.make_graph(nodes, "SamStubDecoder", inputs, outputs, inits)
    return model(g, "Stand-in SAM 2.1 prompt decoder for tests: draws the prompts, no trained weights.")


MANIFEST = {
    "kind": "sam",
    "name": "SAM test stub (draws the prompts)",
    "version": "1.0.0",
    "license": "Apache-2.0",
    "family": "sam2",
    "modality": "Multi",
    "encoder": {
        "url": None,
        "inputShape": [1, 3, 1024, 1024],
        "embeddingShape": [1, 256, 64, 64],
    },
    "decoder": {"url": None, "outputs": ["pred_masks", "iou_scores"]},
    "prompts": {"supports": ["point", "box"], "expectsNegativePoints": True},
    "preferredEP": "wasm",
    "size": {"input": [1024, 1024], "preprocessing": "imagenet"},
}


def check():
    """Run both graphs with onnxruntime on hand-computed cases."""
    import onnxruntime as ort

    enc = ort.InferenceSession(str(OUT / "encoder.onnx"))
    img = np.random.default_rng(0).standard_normal((1, 3, 1024, 1024)).astype(np.float32)
    e = enc.run(None, {"pixel_values": img})
    assert [x.shape for x in e] == [(1, 32, 256, 256), (1, 64, 128, 128), (1, 256, 64, 64)]
    assert np.allclose(e[2][0, 0], img.mean(1)[0].reshape(64, 16, 64, 16).mean((1, 3)), atol=1e-5)

    dec = ort.InferenceSession(str(OUT / "decoder.onnx"))
    names = [i.name for i in dec.get_inputs()]

    def run(points, labels):
        feeds = {
            "input_points": np.array(points, np.float32).reshape(1, 1, -1, 2),
            "input_labels": np.array(labels, np.int64).reshape(1, 1, -1),
            "input_boxes": np.zeros((1, 0, 4), np.float32),
        }
        for k, v in zip(["image_embeddings.0", "image_embeddings.1", "image_embeddings.2"], e):
            feeds[k] = v
        iou, masks, obj = dec.run(None, {k: feeds[k] for k in names})
        assert iou.shape == (1, 1, 3) and masks.shape == (1, 1, 3, GRID, GRID) and obj.shape == (1, 1, 1)
        return masks[0, 0, 0] > 0

    c = (np.arange(GRID) + 0.5) * CELL
    gx, gy = np.meshgrid(c, c)
    disc = lambda x, y: (gx - x) ** 2 + (gy - y) ** 2 < RADIUS**2
    assert (run([[500, 300]], [1]) == disc(500, 300)).all()
    assert (run([[500, 300], [560, 300]], [1, 0]) == (disc(500, 300) & ~disc(560, 300))).all()
    box = (gx >= 100) & (gx <= 300) & (gy >= 400) & (gy <= 700)
    assert (run([[300, 700], [100, 400]], [2, 3]) == box).all()
    assert (run([[100, 400], [300, 700], [800, 800]], [2, 3, 1]) == (box | disc(800, 800))).all()
    assert not run([[0, 0]], [-1]).any()
    print("check: encoder and decoder give the hand-computed masks")


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    for name, m in (("encoder.onnx", encoder()), ("decoder.onnx", decoder())):
        (OUT / name).write_bytes(m.SerializeToString())
        print(f"{OUT / name}: {(OUT / name).stat().st_size} bytes")
    (OUT / "manifest.json").write_text(json.dumps(MANIFEST, indent=2) + "\n")
    print(f"{OUT / 'manifest.json'}")
    if "--check" in sys.argv:
        check()


if __name__ == "__main__":
    main()
