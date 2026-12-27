#!/usr/bin/env python3
"""
Export SOLO, Decoupled SOLO and SOLOv2 to ONNX in the layout TAMIAS reads
("raw heads", docs/MODEL_LOADING.md §15), and build the reference fixtures in
tests/fixtures/solo/: what each real model's heads give on the real CPTAC H&E
example, and what mmdetection's own post-processing (its predict_by_feat and
mask_matrix_nms) makes of them. tests/solo.test.ts checks TAMIAS's decoder
(src/lib/instances/solo.ts) against them.

Models (Apache-2.0, mmdetection 3.3.0 model zoo, COCO, ResNet-50 FPN 1x):
  solo           solo_r50_fpn_1x_coco_20210821_035055-2290a6b8.pth
  decoupled-solo decoupled_solo_r50_fpn_1x_coco_20210820_233348-6337c589.pth
  solov2         solov2_r50_fpn_1x_coco_20220512_125858-a357fa23.pth
from https://download.openmmlab.com/mmdetection/v2.0/ (see the configs'
metafile.yml). No weights are committed.

mmdetection's models need mmcv's compiled operators to import as a package;
SOLO's inference uses none of them, so the heads, the ResNet and the FPN are
loaded from the mmdet 3.3.0 source directly, with mmcv-lite 2.1.0:

  pip install --index-url https://download.pytorch.org/whl/cpu torch torchvision
  pip install mmengine==0.10.7 mmcv-lite==2.1.0 six onnx onnxruntime pillow
  pip download mmdet==3.3.0 --no-deps -d mmdet-whl && python -m zipfile -e mmdet-whl/*.whl mmdet-src

Run from the repository root:

  python scripts/build_solo_reference.py mmdet-src weights-dir [--onnx out-dir]

The image: the H&E example (2560 x 1024), resized keeping its shape to fit
192 x 96 (192 x 77, scale 0.075, bilinear, no antialias) and padded below with
0 after mmdet's normalisation (mean 123.675, 116.28, 103.53; std 58.395, 57.12,
57.375 on 0..255, RGB) to 192 x 96, as mmdet's pad_size_divisor 32 does.

Fixtures are kept small: class scores at or below the score threshold, and the
masks or kernels of grid cells no class passes, cannot change the result, so
they are stored as 0 (SOLO, Decoupled SOLO, whose graphs give probabilities)
or -30 (SOLOv2, whose graph gives logits), and the big tensors as float16; the
reference is computed from exactly the stored values.
"""
import json
import sys
import types
import importlib
from pathlib import Path

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F
from PIL import Image

OUT = Path("tests/fixtures/solo")
HE = Path("examples/pathology/colon_he_cptac_coad.jpg")
INPUT = (192, 96)  # width, height
MEAN = [123.675, 116.28, 103.53]
STD = [58.395, 57.12, 57.375]
GRIDS = [40, 36, 24, 16, 12]
STRIDES = [8, 8, 16, 32, 32]
TEST_CFG = dict(nms_pre=500, score_thr=0.03, mask_thr=0.5, filter_thr=0.02, kernel="gaussian", sigma=2.0, max_per_img=100)
WEIGHTS = {
    "solo": "solo_r50_fpn_1x_coco_20210821_035055-2290a6b8.pth",
    "decoupled-solo": "decoupled_solo_r50_fpn_1x_coco_20210820_233348-6337c589.pth",
    "solov2": "solov2_r50_fpn_1x_coco_20220512_125858-a357fa23.pth",
}


def load_mmdet(src: str):
    sys.path.insert(0, src)
    for name in ["mmcv.ops", "mmcv.ops.roi_align", "mmcv.ops.nms", "mmcv.ops.point_sample"]:
        m = types.ModuleType(name)
        m.__getattr__ = lambda attr: None
        sys.modules[name] = m
    import mmdet  # noqa: F401  (version checks only)
    for name in ["mmdet.models", "mmdet.models.layers", "mmdet.models.utils", "mmdet.models.dense_heads", "mmdet.models.backbones", "mmdet.models.necks", "mmdet.models.losses"]:
        m = types.ModuleType(name)
        m.__path__ = [src + "/" + name.replace(".", "/")]
        sys.modules[name] = m
    layers = sys.modules["mmdet.models.layers"]
    layers.mask_matrix_nms = importlib.import_module("mmdet.models.layers.matrix_nms").mask_matrix_nms
    layers.ResLayer = importlib.import_module("mmdet.models.layers.res_layer").ResLayer
    utils = sys.modules["mmdet.models.utils"]
    misc = importlib.import_module("mmdet.models.utils.misc")
    for k in ["center_of_mass", "generate_coordinate", "multi_apply", "floordiv", "unpack_gt_instances"]:
        setattr(utils, k, getattr(misc, k))
    # The heads build their (training) losses from the registry.
    importlib.import_module("mmdet.models.losses.dice_loss")
    importlib.import_module("mmdet.models.losses.focal_loss")
    solo = importlib.import_module("mmdet.models.dense_heads.solo_head")
    solov2 = importlib.import_module("mmdet.models.dense_heads.solov2_head")
    resnet = importlib.import_module("mmdet.models.backbones.resnet")
    fpn = importlib.import_module("mmdet.models.necks.fpn")
    from mmengine.config import ConfigDict

    return solo, solov2, resnet, fpn, ConfigDict


class Net(nn.Module):
    def __init__(self, backbone, neck, head):
        super().__init__()
        self.backbone, self.neck, self.mask_head = backbone, neck, head

    def forward(self, x):
        return self.mask_head(self.neck(self.backbone(x)))


def build(variant: str, mm):
    solo, solov2, resnet, fpn, ConfigDict = mm
    backbone = resnet.ResNet(depth=50, num_stages=4, out_indices=(0, 1, 2, 3), frozen_stages=1, style="pytorch")
    neck = fpn.FPN(in_channels=[256, 512, 1024, 2048], out_channels=256, start_level=0, num_outs=5)
    common = dict(num_classes=80, in_channels=256, strides=STRIDES, num_grids=GRIDS, cls_down_index=0, pos_scale=0.2,
                  scale_ranges=((1, 96), (48, 192), (96, 384), (192, 768), (384, 2048)),
                  loss_mask=dict(type="DiceLoss", use_sigmoid=True, loss_weight=3.0),
                  loss_cls=dict(type="FocalLoss", use_sigmoid=True, gamma=2.0, alpha=0.25, loss_weight=1.0),
                  test_cfg=ConfigDict(TEST_CFG))
    if variant == "solo":
        head = solo.SOLOHead(stacked_convs=7, feat_channels=256, norm_cfg=dict(type="GN", num_groups=32, requires_grad=True), **common)
    elif variant == "decoupled-solo":
        head = solo.DecoupledSOLOHead(stacked_convs=7, feat_channels=256, norm_cfg=dict(type="GN", num_groups=32, requires_grad=True), **common)
    else:
        head = solov2.SOLOV2Head(feat_channels=512, stacked_convs=4, mask_feature_head=dict(feat_channels=128, start_level=0, end_level=3, out_channels=256, mask_stride=4,
                                 norm_cfg=dict(type="GN", num_groups=32, requires_grad=True)), **common)
    return Net(backbone, neck, head)


def output_names(variant: str):
    lv = range(len(GRIDS))
    if variant == "solo":
        return [f"mask_preds_{l}" for l in lv] + [f"cls_preds_{l}" for l in lv]
    if variant == "decoupled-solo":
        return [f"mask_preds_x_{l}" for l in lv] + [f"mask_preds_y_{l}" for l in lv] + [f"cls_preds_{l}" for l in lv]
    return [f"kernel_preds_{l}" for l in lv] + [f"cls_preds_{l}" for l in lv] + ["mask_feats"]


def flat(out):
    res = []
    for o in out:
        res.extend(o if isinstance(o, (list, tuple)) else [o])
    return res


def image_input():
    img = np.asarray(Image.open(HE).convert("RGB"), dtype=np.float32)  # H, W, 3, 0..255
    h, w = img.shape[:2]
    s = min(INPUT[0] / w, INPUT[1] / h)
    nw, nh = int(w * s + 0.5), int(h * s + 0.5)
    t = torch.from_numpy(img).permute(2, 0, 1)[None]
    t = F.interpolate(t, size=(nh, nw), mode="bilinear", align_corners=False, antialias=False)
    t = (t - torch.tensor(MEAN).view(1, 3, 1, 1)) / torch.tensor(STD).view(1, 3, 1, 1)
    x = torch.zeros(1, 3, INPUT[1], INPUT[0])
    x[:, :, :nh, :nw] = t
    return x, (nh, nw), (h, w)


def rle(mask: np.ndarray):
    """Column-major (COCO) run lengths of a binary mask, starting with a run of 0."""
    v = mask.T.reshape(-1).astype(np.uint8)
    runs, cur, n = [], 0, 0
    for b in v:
        if b != cur:
            runs.append(n)
            cur, n = b, 0
        n += 1
    runs.append(n)
    return runs


def varints(runs):
    """Run lengths as unsigned LEB128 varints, base64."""
    import base64

    out = bytearray()
    for n in runs:
        while True:
            b = n & 0x7F
            n >>= 7
            out.append(b | (0x80 if n else 0))
            if not n:
                break
    return base64.b64encode(bytes(out)).decode()


def post_processed(head, masks, cls, meta):
    """The post-processed layout (masks at the model input, scores, labels) as a graph with
    the post-processing in it would give it for SOLO: mmdet's own steps up to the input-size
    masks, stored as 8-bit probabilities, and the instances made from those by mmdet's
    remaining steps (cut the padding off, resize to the image, threshold)."""
    import mmdet.models.dense_heads.solo_head as sh

    grabbed = {}
    real = sh.F.interpolate

    def spy(x, *a, **k):
        y = real(x, *a, **k)
        if "first" not in grabbed and x.dim() == 4 and k.get("size") == tuple(s * 4 for s in masks[0].shape[-2:]):
            grabbed["first"] = y
        return y

    sh.F.interpolate = spy
    try:
        res = head.predict_by_feat(masks, [c.clone() for c in cls], [meta])[0]
    finally:
        sh.F.interpolate = real
    big = grabbed["first"][0].numpy()  # [N, H, W] at the input size
    q = np.round(np.clip(big, 0, 1) * 255).astype(np.uint8)
    (OUT / "solo.post.masks.u8").write_bytes(q.tobytes())
    deq = torch.from_numpy(q.astype(np.float32) / 255)[None]
    h, w = meta["img_shape"]
    final = real(deq[:, :, :h, :w], size=meta["ori_shape"], mode="bilinear").squeeze(0) > TEST_CFG["mask_thr"]
    inst = []
    for m, s, lab in zip(final.numpy(), res.scores.numpy(), res.labels.numpy()):
        ys, xs = np.nonzero(m)
        x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
        inst.append({"label": int(lab), "score": float(s), "area": int(m.sum()), "bbox": [x0, y0, x1, y1], "rle": varints(rle(m[y0:y1, x0:x1]))})
    return {"masks": {"file": "solo.post.masks.u8", "dims": [1, *q.shape]}, "scores": [float(s) for s in res.scores], "labels": [int(v) for v in res.labels], "instances": inst}


def main(src: str, weights: str, onnx_dir: str | None):
    mm = load_mmdet(src)
    OUT.mkdir(parents=True, exist_ok=True)
    x, img_shape, ori_shape = image_input()
    meta = {"img_shape": img_shape, "ori_shape": ori_shape}
    ref = {"input": {"size": list(INPUT), "imageShape": list(img_shape), "oriShape": list(ori_shape),
                     "mean": MEAN, "std": STD, "samples": []}, "testCfg": TEST_CFG, "grids": GRIDS, "strides": STRIDES, "variants": {}}
    rng = np.random.default_rng(3)
    for _ in range(100):
        c, yy, xx = int(rng.integers(0, 3)), int(rng.integers(0, INPUT[1])), int(rng.integers(0, INPUT[0]))
        ref["input"]["samples"].append([c, yy, xx, float(x[0, c, yy, xx])])
    for variant, file in WEIGHTS.items():
        net = build(variant, mm)
        sd = torch.load(Path(weights) / file, map_location="cpu", weights_only=False)["state_dict"]
        missing, unexpected = net.load_state_dict(sd, strict=False)
        assert not missing and not unexpected, (missing, unexpected)
        net.eval()
        names = output_names(variant)
        with torch.no_grad():
            outs = [o.clone() for o in flat(net(x))]
        if onnx_dir:
            path = Path(onnx_dir) / f"{variant}_r50_fpn_coco.onnx"
            torch.onnx.export(net, x, str(path), input_names=["input"], output_names=names, opset_version=17, dynamo=False)
            import onnxruntime as ort

            got = ort.InferenceSession(str(path), providers=["CPUExecutionProvider"]).run(None, {"input": x.numpy()})
            worst = max(float(np.abs(g - o.numpy()).max()) for g, o in zip(got, outs))
            print(variant, "ONNX vs torch, largest difference:", worst)
        L = len(GRIDS)
        head = net.mask_head
        thr = TEST_CFG["score_thr"]
        # Candidates: grid cells some class scores above the threshold on.
        if variant == "solov2":
            kernels, cls, feats = outs[:L], outs[L:2 * L], outs[2 * L]
            prob = [torch.sigmoid(c) for c in cls]
        else:
            masks = outs[:-L] if variant == "solo" else outs[:2 * L]
            cls = outs[-L:]
            prob = cls
        stored = {}
        cand = []
        for l in range(L):
            keep_cls = prob[l] > thr  # [1, C, S, S]
            cell = keep_cls.any(1)[0]  # [S, S]
            cand.append(cell)
            if variant == "solov2":
                cls[l] = torch.where(keep_cls, cls[l], torch.full_like(cls[l], -30.0))
                kernels[l] = kernels[l] * cell[None, None].float()
            else:
                cls[l] = torch.where(keep_cls, cls[l], torch.zeros_like(cls[l]))
        if variant == "solo":
            for l in range(L):
                masks[l] = masks[l] * cand[l].reshape(1, -1, 1, 1).float()
        elif variant == "decoupled-solo":
            for l in range(L):
                rows = cand[l].any(1)  # y index: the cell's row
                colsx = cand[l].any(0)  # x index: the cell's column
                masks[l] = masks[l] * colsx.reshape(1, -1, 1, 1).float()  # mask_preds_x[x]
                masks[L + l] = masks[L + l] * rows.reshape(1, -1, 1, 1).float()  # mask_preds_y[y]
        # Round what is stored to float16 and compute the reference from exactly that.
        tensors = (masks + cls) if variant != "solov2" else (kernels + cls + [feats])
        tensors = [torch.from_numpy(t.numpy().astype(np.float16).astype(np.float32)) for t in tensors]
        if variant == "solo":
            masks, cls = tensors[:L], tensors[L:]
            res = head.predict_by_feat(masks, [c.clone() for c in cls], [meta])[0]
        elif variant == "decoupled-solo":
            mx, my, cls = tensors[:L], tensors[L:2 * L], tensors[2 * L:]
            res = head.predict_by_feat(mx, my, [c.clone() for c in cls], [meta])[0]
        else:
            kernels, cls, feats = tensors[:L], tensors[L:2 * L], tensors[2 * L]
            res = head.predict_by_feat(kernels, [c.clone() for c in cls], feats, [meta])[0]
        files = {}
        fill = -30.0 if variant == "solov2" else 0.0
        for name, t in zip(names, tensors):
            fname = f"{variant}.{name}.f16"
            a = t.numpy()
            entry = {"file": fname, "dims": list(a.shape)}
            if name.startswith("cls_preds"):
                # Sparse: the flat indices (row-major) and values of what is not `fill`.
                flat_a = a.reshape(-1)
                idx = np.nonzero(flat_a != (fill if variant == "solov2" else 0.0))[0]
                entry.update({"layout": "sparse", "fill": fill if variant == "solov2" else 0.0, "count": int(len(idx))})
                (OUT / f"{variant}.{name}.i32").write_bytes(idx.astype("<i4").tobytes())
                entry["indexFile"] = f"{variant}.{name}.i32"
                data = flat_a[idx]
            elif name.startswith("kernel_preds"):
                # Grid cells (flat S*S index) whose kernel is not all zero; the others are 0.
                cells = a[0].reshape(a.shape[1], -1)
                cl = [int(c) for c in range(cells.shape[1]) if np.any(cells[:, c] != 0)]
                entry.update({"layout": "cells", "cells": cl})
                data = cells[:, cl].T.reshape(-1)
            elif name == "mask_feats":
                entry["layout"] = "dense"
                data = a.reshape(-1)
            else:
                # Channels (dim 1) that are not all zero; the others are 0.
                ch = [int(c) for c in range(a.shape[1]) if np.any(a[0, c] != 0)]
                entry.update({"layout": "channels", "channels": ch})
                data = a[0, ch].reshape(-1)
            (OUT / fname).write_bytes(data.astype("<f2").tobytes())
            files[name] = entry
        inst = []
        for m, s, lab in zip(res.masks.numpy(), res.scores.numpy(), res.labels.numpy()):
            ys, xs = np.nonzero(m)
            if not len(xs):
                inst.append({"label": int(lab), "score": float(s), "area": 0, "bbox": None, "rle": ""})
                continue
            x0, y0, x1, y1 = int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1
            # Run lengths of the mask cropped to its box (decision 3: RLE cropped to the box).
            inst.append({"label": int(lab), "score": float(s), "area": int(m.sum()), "bbox": [x0, y0, x1, y1],
                         "rle": varints(rle(m[y0:y1, x0:x1]))})
        ref["variants"][variant] = {"weights": file, "outputs": files, "instances": inst}
        if variant == "solo":
            ref["postProcessed"] = post_processed(head, tensors[:L], tensors[L:], meta)
        print(variant, "instances:", len(inst), [(i["label"], round(i["score"], 3)) for i in inst[:5]])
    (OUT / "solo-reference.json").write_text(json.dumps(ref, separators=(",", ":")) + "\n")


if __name__ == "__main__":
    a = sys.argv[1:]
    onnx = a[a.index("--onnx") + 1] if "--onnx" in a else None
    main(a[0], a[1], onnx)
