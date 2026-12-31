#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/multichannel_zstack.ome.tif: a small OME-TIFF
with three channels stored apart (16-bit greyscale) and two focal planes, for
the channel and focal-plane tests (A1). No openly licensed multi-channel
z-stack slide was reachable, so the samples are real pixels from the slide
that comes with the app, examples/pathology/colon_he_cptac_coad.jpg
(CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0; see
examples/pathology/SOURCES.json):

  channel 1 "Red"    the red samples of the example, times 100
  channel 2 "Green"  its green samples, times 100
  channel 3 "Blue"   its blue samples, times 100
  plane 1 (Z = 0)    the 128 x 96 rectangle at x 1400, y 300
  plane 2 (Z = 1)    the 128 x 96 rectangle at x 1600, y 500

The planes are two places of the same section, not two focus depths. Each
plane has one reduced level in a SubIFD (64 x 48, the mean of each 2 x 2
block), as OME-TIFF 6 stores pyramids. Channel colours are written as OME
Color values. Tiled 32 x 32, Deflate, DimensionOrder XYCZT, 4.0016 um/px.

Needs numpy, Pillow and tifffile:  pip install numpy pillow tifffile
Run from the repository root:  python3 scripts/build_multichannel_fixture.py
"""
import sys

import numpy
import tifffile
from PIL import Image

SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/multichannel_zstack.ome.tif'
W, H = 128, 96
CROPS = [(1400, 300), (1600, 500)]
MPP = 4.0016
# OME Color: signed 32-bit RGBA.
COLOURS = [(255, 0, 0), (0, 255, 0), (0, 0, 255)]


def ome_colour(rgb):
    v = (rgb[0] << 24) | (rgb[1] << 16) | (rgb[2] << 8) | 255
    return v - (1 << 32) if v >= 1 << 31 else v


def main() -> int:
    img = numpy.asarray(Image.open(SOURCE).convert('RGB')).astype(numpy.uint16)
    # (Z, C, Y, X): XYCZT order, C varies fastest after Y and X.
    stack = numpy.stack(
        [numpy.stack([img[y : y + H, x : x + W, c] * 100 for c in range(3)]) for x, y in CROPS]
    ).astype(numpy.uint16)
    half = stack.reshape(2, 3, H // 2, 2, W // 2, 2).mean(axis=(3, 5)).round().astype(numpy.uint16)
    with tifffile.TiffWriter(OUT, ome=True) as tif:
        tif.write(
            stack,
            subifds=1,
            photometric='minisblack',
            tile=(32, 32),
            compression='zlib',
            metadata={
                'axes': 'ZCYX',
                'PhysicalSizeX': MPP,
                'PhysicalSizeXUnit': 'µm',
                'PhysicalSizeY': MPP,
                'PhysicalSizeYUnit': 'µm',
                'Channel': {'Name': ['Red', 'Green', 'Blue'], 'Color': [ome_colour(c) for c in COLOURS]},
            },
        )
        tif.write(half, subfiletype=1, photometric='minisblack', tile=(32, 32), compression='zlib')
    print(f'{OUT}: {stack.shape[0]} planes x {stack.shape[1]} channels of {W} x {H}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
