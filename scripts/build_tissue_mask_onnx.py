#!/usr/bin/env python3
"""
Build examples/pathology/tissue_mask.onnx, the example model of the pathology
kit: a brightness threshold written as an ONNX graph. No trained weights.

  input   image  [1, 3, h, w]  RGB, ImageNet-normalised by the manifest
  output  seg    [1, 2, h, w]  logits for background (0) and tissue (1)

  tissue  <=>  mean over the three channels of the normalised patch < THRESHOLD

THRESHOLD is in normalised units. For a grey pixel of value v (0 to 1) the
channel mean is 4.42 * v - 1.99, so 1.8 is v = 0.86, about 218 of 255: a pixel
counts as tissue when it is clearly darker than bare glass. On the example
slide (colon_he_cptac_coad.jpg) bare glass averages 2.21 (RGB about 242, 244,
241) and the threshold marks 36 % of the image, the tissue section, with holes
where the stroma is pale. The first version used -0.2, which on a real H&E
slide marks only the darkest nuclei (4 % of this image).

A pipeline check, not a tissue detector: dust and pen marks are darker than
glass too.

Needs onnx:  pip install onnx numpy
Run from the repository root:  python3 scripts/build_tissue_mask_onnx.py
"""
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

THRESHOLD = 1.8
OUT = Path("examples/pathology/tissue_mask.onnx")

image = helper.make_tensor_value_info("image", TensorProto.FLOAT, [1, 3, "h", "w"])
seg = helper.make_tensor_value_info("seg", TensorProto.FLOAT, [1, 2, "h", "w"])

threshold = numpy_helper.from_array(np.full((1, 1, 1, 1), THRESHOLD, np.float32), "threshold")
neg_one = numpy_helper.from_array(np.full((1, 1, 1, 1), -1.0, np.float32), "neg_one")

nodes = [
    helper.make_node("ReduceMean", ["image"], ["chan_mean"], name="chan_mean", axes=[1], keepdims=1),
    helper.make_node("Sub", ["threshold", "chan_mean"], ["fg_logit"], name="fg"),
    helper.make_node("Mul", ["fg_logit", "neg_one"], ["bg_logit"], name="bg"),
    helper.make_node("Concat", ["bg_logit", "fg_logit"], ["seg"], name="seg", axis=1),
]

graph = helper.make_graph(nodes, "TissueMask", [image], [seg], [threshold, neg_one])
model = helper.make_model(
    graph,
    producer_name="tamias-test-kit",
    opset_imports=[helper.make_opsetid("", 17)],
    doc_string=f"Brightness threshold: tissue where mean(normalised RGB) < {THRESHOLD}. No trained weights.",
)
model.ir_version = 8
onnx.checker.check_model(model)
OUT.write_bytes(model.SerializeToString())
print(f"{OUT}: {OUT.stat().st_size} bytes")
