#!/usr/bin/env python3
"""
Reference tiles for the opt-in colour profile test (issue #286): three tiles
of a real Aperio AT2 slide converted from the slide's own ICC profile to sRGB
by LittleCMS, through Pillow's ImageCms.

Input, in one folder (the opt-in suite's E2E_WSI_DIR):
  340DD_HE.svs          the slide (Zenodo 14225659, CC BY 4.0; not committed)
  ref/ref_p<page>_<x>_<y>.rgb
                        240 x 240 RGB tiles decoded by libjpeg-turbo
                        (tifffile + imagecodecs), for pages 0, 2 and 3

Output: ref/icc_p<page>_<x>_<y>.rgb, the same tiles through the profile, at
the rendering intent the profile's header names (as the slide view uses it).

Needs tifffile, numpy and Pillow (with LittleCMS). Run:
  python3 -I scripts/build_icc_reference.py /path/to/E2E_WSI_DIR
"""
import io
import sys
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image, ImageCms

TILES = [(0, 83760, 11520), (2, 20880, 2880), (3, 5280, 720)]


def main(folder: str) -> None:
    root = Path(folder)
    with tifffile.TiffFile(root / '340DD_HE.svs') as t:
        icc = bytes(t.pages[0].tags[34675].value)
    intent = int.from_bytes(icc[64:68], 'big') & 0xFFFF
    src = ImageCms.ImageCmsProfile(io.BytesIO(icc))
    dst = ImageCms.createProfile('sRGB')
    transform = ImageCms.buildTransform(src, dst, 'RGB', 'RGB', renderingIntent=intent)
    for page, x, y in TILES:
        raw = np.fromfile(root / 'ref' / f'ref_p{page}_{x}_{y}.rgb', dtype=np.uint8).reshape(240, 240, 3)
        out = np.asarray(ImageCms.applyTransform(Image.fromarray(raw), transform))
        out.astype(np.uint8).tofile(root / 'ref' / f'icc_p{page}_{x}_{y}.rgb')
        print(f'page {page} ({x}, {y}): intent {intent}, mean RGB {raw.reshape(-1, 3).mean(0).round(1)} -> {out.reshape(-1, 3).mean(0).round(1)}')


if __name__ == '__main__':
    main(sys.argv[1])
