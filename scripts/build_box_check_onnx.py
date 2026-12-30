#!/usr/bin/env python3
"""
Build tests/fixtures/onnx/box_check.onnx: a pipeline check for box detectors,
written as an ONNX graph with the outputs of an RF-DETR export. No trained
weights; it finds nothing. The e2e test (e2e/box-detector.spec.ts) runs it on
the real chest CT to check the app's run, drawing and export of boxes.

  input   input   [1, 3, h, w]   the image (only read so the graph uses it)
  output  dets    [1, 2, 4]      two boxes, normalised cx, cy, w, h:
                                 (0.5, 0.5, 0.4, 0.3) and (0.2, 0.2, 0.1, 0.1)
  output  labels  [1, 2, 2]      class logits: query 0 scores 4 on class 1
                                 (sigmoid 0.982), every other pair -4 (0.018)

With "scoreThreshold" 0.5 it gives one box per image: class 1, the centre
40 % × 30 % of the image.

Needs onnx:  pip install onnx numpy
Run from the repository root:  python3 scripts/build_box_check_onnx.py
"""
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

OUT = Path("tests/fixtures/onnx/box_check.onnx")

image = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, "h", "w"])
dets = helper.make_tensor_value_info("dets", TensorProto.FLOAT, [1, 2, 4])
labels = helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 2, 2])

boxes = numpy_helper.from_array(np.array([[[0.5, 0.5, 0.4, 0.3], [0.2, 0.2, 0.1, 0.1]]], np.float32), "boxes")
logits = numpy_helper.from_array(np.array([[[-4.0, 4.0], [-4.0, -4.0]]], np.float32), "logits")
zero = numpy_helper.from_array(np.zeros((1, 1, 1), np.float32), "zero")

nodes = [
    # mean(image) * 0: a value of 0 that depends on the input, added to both outputs.
    helper.make_node("ReduceMean", ["input"], ["m4"], name="mean", axes=[1, 2, 3], keepdims=0),
    helper.make_node("Unsqueeze", ["m4", "axes"], ["m"], name="unsq"),
    helper.make_node("Mul", ["m", "zero"], ["nil"], name="nil"),
    helper.make_node("Add", ["boxes", "nil"], ["dets"], name="dets"),
    helper.make_node("Add", ["logits", "nil"], ["labels"], name="labels"),
]
axes = numpy_helper.from_array(np.array([1, 2], np.int64), "axes")
graph = helper.make_graph(nodes, "BoxCheck", [image], [dets, labels], [boxes, logits, zero, axes])
model = helper.make_model(
    graph,
    producer_name="tamias-test-kit",
    opset_imports=[helper.make_opsetid("", 17)],
    doc_string="Box detector pipeline check: fixed RF-DETR-shaped outputs. No trained weights.",
)
model.ir_version = 8
onnx.checker.check_model(model)
OUT.write_bytes(model.SerializeToString())
print(f"{OUT}: {OUT.stat().st_size} bytes")
