#!/usr/bin/env python3
"""
Build examples/label-mapping/vessel_bands.onnx: a tiny segmentation graph with
five output labels, for trying the label mapping sheet (Review > Run) and for
its tests. It is not a medical model: each label is an intensity band, and the
names are only there to give the mapping sheet something to match.

It is made for the real example scan, examples/CT_AVM.nii.gz (a head and neck
CT angiogram from niivue-demo-images; that repository's licence is BSD
2-Clause, but the image's upstream licence is not stated, so it is an interim
test image only). That file stores whole
numbers 0..255 with a scale of about 2.21, so the app sees 0..563. With the
manifest's normalisation (minmax 0..255, as the other CT_AVM example models)
the bands are, in the file's stored numbers:

  1 small_vessels   20 to  59
  2 veins           80 to 139
  3 arteries       140 to 199
  4 nidus          200 and above
  5 bleed           60 to  79

Stored numbers below 20 stay background. The manifest's spacing is that of
the scan (0.72 x 0.72 x 1 mm), so the model sees the scan's own grid and each
voxel is labelled by its own value: the counts this script prints are the
counts the app gives.

Output: seg[N, 6, D, H, W], channel 0 = background, channels 1..5 = the bands
(1 where the voxel is in the band, else 0), so the per-voxel argmax the app
takes gives the label value.

Run from the repository root:  python3 scripts/build_vessel_bands_onnx.py
Needs: onnx, numpy. Checks itself with onnxruntime when it is installed.
"""
import gzip
import hashlib
import json
from pathlib import Path

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

# The manifest's normalisation: (value - 0) / 255.
NORM_MAX = 255.0

# (label value, name, first stored number in the band, first above it or None)
BANDS = [
    (1, "small_vessels", 20, 60),
    (2, "veins", 80, 140),
    (3, "arteries", 140, 200),
    (4, "nidus", 200, None),
    (5, "bleed", 60, 80),
]


def read_scan(path: Path):
    """The scan's stored numbers (uint8, 352-byte NIfTI-1 header) and its scale."""
    raw = gzip.decompress(path.read_bytes())
    dims = np.frombuffer(raw, dtype="<i2", count=8, offset=40)[1:4]
    datatype = int(np.frombuffer(raw, dtype="<i2", count=1, offset=70)[0])
    assert datatype == 2, f"expected uint8 voxels, got NIfTI datatype {datatype}"
    slope = float(np.frombuffer(raw, dtype="<f4", count=1, offset=112)[0])
    n = int(dims[0]) * int(dims[1]) * int(dims[2])
    stored = np.frombuffer(raw, dtype="u1", count=n, offset=352).reshape(int(dims[2]), int(dims[1]), int(dims[0]))
    return stored, slope


def build(slope: float) -> onnx.ModelProto:
    def threshold(stored: int) -> np.ndarray:
        # Half a step below the first stored number in (or above) the band, so
        # no voxel falls on a threshold, however the viewer rounds the value.
        return np.array((stored - 0.5) * slope / NORM_MAX, dtype=np.float32)

    x = helper.make_tensor_value_info("voxels", TensorProto.FLOAT, ["N", 1, "D", "H", "W"])
    y = helper.make_tensor_value_info("seg", TensorProto.FLOAT, ["N", len(BANDS) + 1, "D", "H", "W"])
    nodes = []
    inits = [numpy_helper.from_array(np.array(1.0, dtype=np.float32), name="one")]
    scores = []
    for value, _name, lo, hi in BANDS:
        inits.append(numpy_helper.from_array(threshold(lo), name=f"lo{value}"))
        nodes.append(helper.make_node("Greater", ["voxels", f"lo{value}"], [f"gt{value}"], name=f"Greater{value}"))
        inside = f"gt{value}"
        if hi is not None:
            inits.append(numpy_helper.from_array(threshold(hi), name=f"hi{value}"))
            nodes.append(helper.make_node("Less", ["voxels", f"hi{value}"], [f"lt{value}"], name=f"Less{value}"))
            nodes.append(helper.make_node("And", [f"gt{value}", f"lt{value}"], [f"in{value}"], name=f"And{value}"))
            inside = f"in{value}"
        nodes.append(helper.make_node("Cast", [inside], [f"score{value}"], to=TensorProto.FLOAT, name=f"Cast{value}"))
        scores.append(f"score{value}")
    # The bands do not overlap, so their sum is 0 or 1; background is the rest.
    nodes.append(helper.make_node("Sum", scores, ["any_band"], name="AnyBand"))
    nodes.append(helper.make_node("Sub", ["one", "any_band"], ["bg_score"], name="Background"))
    nodes.append(helper.make_node("Concat", ["bg_score", *scores], ["seg"], axis=1, name="ConcatLabels"))
    graph = helper.make_graph(nodes, "VesselBands", [x], [y], initializer=inits)
    model = helper.make_model(graph, producer_name="tamias-vessel-bands", opset_imports=[helper.make_opsetid("", 17)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    return model


def expected_labels(stored: np.ndarray) -> np.ndarray:
    out = np.zeros(stored.shape, dtype=np.uint8)
    for value, _name, lo, hi in BANDS:
        out[(stored >= lo) & (stored < (256 if hi is None else hi))] = value
    return out


def main() -> None:
    root = Path(__file__).resolve().parent.parent
    stored, slope = read_scan(root / "examples" / "CT_AVM.nii.gz")
    out_dir = root / "examples" / "label-mapping"
    out_dir.mkdir(parents=True, exist_ok=True)
    onnx_path = out_dir / "vessel_bands.onnx"
    data = build(slope).SerializeToString()
    onnx_path.write_bytes(data)
    sha = hashlib.sha256(data).hexdigest()
    print(f"wrote {onnx_path} ({len(data)} bytes), sha256 {sha}")

    manifest_path = out_dir / "vessel_bands.json"
    manifest = json.loads(manifest_path.read_text()) if manifest_path.exists() else None
    if manifest is not None and manifest.get("sha256") != sha:
        print(f"NOTE: {manifest_path.name} has another sha256; set it to the value above.")

    want = expected_labels(stored)
    for value, name, _lo, _hi in BANDS:
        print(f"  CT_AVM: {value} {name:13} {int((want == value).sum()):6d} voxels")

    try:
        import onnxruntime as ort
    except ImportError:
        print("onnxruntime is not installed: skipped running the graph on the scan.")
        return
    session = ort.InferenceSession(data, providers=["CPUExecutionProvider"])
    # What the app feeds the model: the scaled value over 255, slice by slice here to keep memory low.
    for z in range(stored.shape[0]):
        x = (stored[z].astype(np.float32) * np.float32(slope) / np.float32(NORM_MAX)).astype(np.float32)
        got = session.run(None, {"voxels": x[None, None, None]})[0][0].argmax(axis=0)[0]
        assert (got == want[z]).all(), f"the graph and the bands differ on slice {z}"
    print("the graph gives the same labels on every slice of the scan")


if __name__ == "__main__":
    main()
