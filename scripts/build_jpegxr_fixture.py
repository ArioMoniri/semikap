#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/jpegxr/: JPEG XR codestreams of real pixels,
for the JPEG XR tests (A5). No openly licensed CZI or MRXS slide compressed
with JPEG XR was reachable, so the pixels are those of the slide that comes
with the app, examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD, NCI
Imaging Data Commons, CC BY 4.0; see examples/pathology/SOURCES.json), as
Pillow decodes it, encoded losslessly (-q 1) by JxrEncApp, the encoder of
Microsoft's jxrlib (BSD 2-Clause; Debian/Ubuntu package libjxr-tools):

  bgr24_a.jxr  the 128 x 96 rectangle at x 1400, y 300 (24-bit BGR)
  bgr24_b.jxr  the 128 x 96 rectangle at x 1528, y 300 (next to it)
  gray16.jxr   the green samples of the first, times 100 (16-bit grey)

Each codestream is decoded again with JxrDecApp and checked to give back
exactly the pixels encoded. expected.json holds the SHA-256 of the encoded
samples (B, G, R interleaved, or 16-bit little-endian grey), so a test can
check a decoder against them without the sources, which are not kept.

Needs numpy, Pillow, tifffile and libjxr-tools.
Run from the repository root:  python3 scripts/build_jpegxr_fixture.py
"""
import hashlib
import json
import os
import subprocess
import sys
import tempfile

import numpy
import tifffile
from PIL import Image

SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/jpegxr'
CROPS = {'bgr24_a': (1400, 300), 'bgr24_b': (1528, 300)}
W, H = 128, 96


def run(*args):
    subprocess.run(args, check=True, stdout=subprocess.DEVNULL)


def main() -> int:
    img = Image.open(SOURCE).convert('RGB')
    os.makedirs(OUT, exist_ok=True)
    expected = {}
    with tempfile.TemporaryDirectory() as tmp:
        for name, (x, y) in CROPS.items():
            src = os.path.join(tmp, f'{name}.bmp')
            img.crop((x, y, x + W, y + H)).save(src)
            jxr = os.path.join(OUT, f'{name}.jxr')
            run('JxrEncApp', '-i', src, '-o', jxr, '-q', '1')
            back = os.path.join(tmp, f'{name}_back.bmp')
            run('JxrDecApp', '-i', jxr, '-o', back)
            rgb = numpy.asarray(Image.open(src))
            assert (numpy.asarray(Image.open(back).convert('RGB')) == rgb).all(), name
            expected[name] = {'width': W, 'height': H, 'samples': 3, 'bits': 8, 'sha256': hashlib.sha256(rgb[:, :, ::-1].tobytes()).hexdigest()}
        green = numpy.asarray(img)[300 : 300 + H, 1400 : 1400 + W, 1].astype(numpy.uint16) * 100
        src = os.path.join(tmp, 'gray16.tif')
        tifffile.imwrite(src, green, photometric='minisblack')
        jxr = os.path.join(OUT, 'gray16.jxr')
        run('JxrEncApp', '-i', src, '-o', jxr, '-q', '1')
        back = os.path.join(tmp, 'gray16_back.tif')
        run('JxrDecApp', '-i', jxr, '-o', back)
        assert (tifffile.imread(back) == green).all(), 'gray16'
        expected['gray16'] = {'width': W, 'height': H, 'samples': 1, 'bits': 16, 'sha256': hashlib.sha256(green.astype('<u2').tobytes()).hexdigest()}
    with open(os.path.join(OUT, 'expected.json'), 'w') as f:
        json.dump(expected, f, indent=2)
        f.write('\n')
    print('wrote', ', '.join(sorted(os.listdir(OUT))))
    return 0


if __name__ == '__main__':
    sys.exit(main())
