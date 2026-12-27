#!/usr/bin/env python3
"""
Build tests/fixtures/onnx/instance_check.onnx: a pipeline check for instance
segmenters in the "post-processed" SOLO layout, written as an ONNX graph. No
trained weights; it finds nothing. e2e/instance-segmenter.spec.ts runs it on the
real chest CT to check the app's run, its segmentation and the box export.

  input   input   [1, 3, 64, 64]  the image (only read so the graph uses it)
  output  masks   [1, 1, 64, 64]  0.9 inside rows 16..47, columns 24..39, else 0.1
  output  scores  [1, 1]          0.9
  output  labels  [1, 1]          class 0

With "inputSize" [64, 64] and "resize" "stretch" it gives one instance per
image: the middle half of the rows by the middle quarter of the columns.

Needs onnx:  pip install onnx numpy
Run from the repository root:  python3 scripts/build_instance_check_onnx.py
"""
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

OUT = Path("tests/fixtures/onnx/instance_check.onnx")

image = helper.make_tensor_value_info("input", TensorProto.FLOAT, [1, 3, 64, 64])
masks = helper.make_tensor_value_info("masks", TensorProto.FLOAT, [1, 1, 64, 64])
scores = helper.make_tensor_value_info("scores", TensorProto.FLOAT, [1, 1])
labels = helper.make_tensor_value_info("labels", TensorProto.FLOAT, [1, 1])

m = np.full((1, 1, 64, 64), 0.1, np.float32)
m[0, 0, 16:48, 24:40] = 0.9
init = [
    numpy_helper.from_array(m, "m"),
    numpy_helper.from_array(np.array([[0.9]], np.float32), "s"),
    numpy_helper.from_array(np.array([[0.0]], np.float32), "l"),
    numpy_helper.from_array(np.zeros((1, 1), np.float32), "zero"),
]
nodes = [
    # mean(image) * 0: a value of 0 that depends on the input, added to every output.
    helper.make_node("ReduceMean", ["input"], ["m4"], name="mean", axes=[1, 2, 3], keepdims=0),
    helper.make_node("Unsqueeze", ["m4", "ax"], ["mm"], name="unsq"),
    helper.make_node("Mul", ["mm", "zero"], ["nil"], name="nil"),
    helper.make_node("Add", ["m", "nil"], ["masks"], name="masks"),
    helper.make_node("Add", ["s", "nil"], ["scores"], name="scores"),
    helper.make_node("Add", ["l", "nil"], ["labels"], name="labels"),
]
init.append(numpy_helper.from_array(np.array([1], np.int64), "ax"))
graph = helper.make_graph(nodes, "InstanceCheck", [image], [masks, scores, labels], init)
model = helper.make_model(graph, producer_name="tamias-test-kit", opset_imports=[helper.make_opsetid("", 17)],
                          doc_string="Instance segmenter pipeline check: fixed post-processed SOLO outputs. No trained weights.")
model.ir_version = 8
onnx.checker.check_model(model)
OUT.write_bytes(model.SerializeToString())
print(f"{OUT}: {OUT.stat().st_size} bytes")
