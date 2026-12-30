#!/usr/bin/env python3
"""
Build tests/fixtures/sam-antialias-refs.json: what the SAM 2.1 reference
preprocessing gives for a real image larger than the encoder input (#249).

For maintainers only. The app never runs this; the file is the record of how
the committed reference was made, so anyone can make it again and compare.

SAM 2.1 (sam2/utils/transforms.py, SAM2Transforms) resizes the image with
torchvision `Resize((1024, 1024))` on a float tensor, which is
`F.interpolate(x, mode="bilinear", align_corners=False, antialias=True)`, then
normalises with the ImageNet mean and std. This script runs exactly that on
examples/pathology/colon_he_cptac_coad.jpg (2560 x 1024 px, CC BY 4.0, see
examples/pathology/README.md).

The pixels are decoded with jpeg-js, the decoder the unit test uses, through
node, so both sides start from the same bytes (JPEG decoders differ by a grey
level here and there). It writes two cases:

  - "rgb": the RGB path (preprocessRgbPatchForSam) to 1024 x 1024. The width
    shrinks 2.5x; the height stays 1024.
  - "gray": the green channel as a single-channel slice through the grey path
    (preprocessSliceForSam) to 1008 x 1008, the SAM 3 input, so both axes
    shrink. The app's 1st/99th percentile window (every 4th pixel) is applied
    first, as in src/lib/sam/preprocess.ts.

For each case: the 24 x 24 output block with the most detail (largest
variance of channel 0), 400 output pixels on a regular grid, and the mean and
mean absolute value of each output channel over the whole tensor.

Requirements: Python 3.10+, numpy, torch and torchvision (built with torch
2.16.0+cpu), node with jpeg-js installed (npm ci). Run from the repository
root:

  python3 -I scripts/build_sam_antialias_refs.py
"""

import json
import subprocess
import tempfile

import numpy as np
import torch
import torch.nn.functional as F
from torchvision.transforms import Normalize, Resize

IMAGE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/sam-antialias-refs.json'
MEAN = [0.485, 0.456, 0.406]
STD = [0.229, 0.224, 0.225]
BLOCK = 24
GRID = 20

DECODE = """
const fs = require('fs');
const jpeg = require('jpeg-js');
const img = jpeg.decode(fs.readFileSync(process.argv[1]), { useTArray: true });
fs.writeFileSync(process.argv[2], Buffer.from(img.data));
console.log(JSON.stringify([img.width, img.height]));
"""


def decode_rgba() -> np.ndarray:
    with tempfile.NamedTemporaryFile(suffix='.rgba') as f:
        dims = subprocess.run(
            ['node', '-e', DECODE, IMAGE, f.name], check=True, capture_output=True, text=True
        ).stdout
        w, h = json.loads(dims)
        return np.fromfile(f.name, dtype=np.uint8).reshape(h, w, 4)


def sam2_transform(x: torch.Tensor, size: int) -> torch.Tensor:
    """x: 3 x H x W float in [0, 1]. SAM2Transforms' Resize + Normalize."""
    y = Normalize(MEAN, STD)(Resize((size, size))(x))
    # Resize on a tensor is this call; check it so the record says so.
    z = F.interpolate(x[None], size=(size, size), mode='bilinear', align_corners=False, antialias=True)
    assert torch.allclose(y, Normalize(MEAN, STD)(z[0]), atol=1e-6)
    return y


def summarise(out: np.ndarray) -> dict:
    c, size, _ = out.shape
    best, by, bx = -1.0, 0, 0
    ch0 = out[0]
    for y in range(0, size - BLOCK + 1, BLOCK // 2):
        for x in range(0, size - BLOCK + 1, BLOCK // 2):
            v = float(ch0[y : y + BLOCK, x : x + BLOCK].var())
            if v > best:
                best, by, bx = v, y, x
    grid = np.linspace(0, size - 1, GRID).round().astype(int).tolist()
    r = lambda a: [round(float(v), 6) for v in np.asarray(a).ravel()]
    return {
        'size': size,
        'block': {
            'x': bx,
            'y': by,
            'size': BLOCK,
            'values': [r(out[k, by : by + BLOCK, bx : bx + BLOCK]) for k in range(c)],
        },
        'grid': {
            'positions': grid,
            'values': [r(out[k][np.ix_(grid, grid)]) for k in range(c)],
        },
        'channelMean': r(out.reshape(c, -1).mean(axis=1, dtype=np.float64)),
        'channelMeanAbs': r(np.abs(out).reshape(c, -1).mean(axis=1, dtype=np.float64)),
    }


def main() -> None:
    rgba = decode_rgba()
    h, w, _ = rgba.shape

    rgb = torch.from_numpy(rgba[:, :, :3].copy()).permute(2, 0, 1).float() / 255
    rgb_out = sam2_transform(rgb, 1024).numpy()

    g = rgba[:, :, 1].astype(np.float32).ravel()
    sample = np.sort(g[::4][: g.size // 4])
    n = sample.size
    lo, hi = float(sample[int(n * 0.01)]), float(sample[int(n * 0.99)])
    gray = np.clip((g - lo) / max(1e-6, hi - lo), 0, 1).astype(np.float32).reshape(h, w)
    gray_out = sam2_transform(torch.from_numpy(gray)[None].expand(3, h, w).contiguous(), 1008).numpy()

    doc = {
        'source': IMAGE,
        'decoder': 'jpeg-js 0.4.4',
        'width': w,
        'height': h,
        'made_with': f'torch {torch.__version__}, torchvision Resize (antialias=True) + Normalize',
        'script': 'scripts/build_sam_antialias_refs.py',
        'rgb': summarise(rgb_out),
        'gray': {'channel': 'green', 'window': [lo, hi], **summarise(gray_out)},
    }
    with open(OUT, 'w') as f:
        json.dump(doc, f, separators=(',', ':'))
        f.write('\n')
    print('wrote', OUT)


if __name__ == '__main__':
    main()
