#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/zstack_2planes.ome.tif: a small OME-TIFF with
two focal planes (SizeZ = 2), for the unit tests of #284. No openly licensed
z-stack slide was reachable, so the planes are real pixels from the slide that
comes with the app, examples/pathology/colon_he_cptac_coad.jpg (CPTAC-COAD, NCI
Imaging Data Commons, CC BY 4.0; see examples/pathology/SOURCES.json):

  plane 1 (Z = 0)  the 128 x 96 rectangle at x 1400, y 300 of the example
  plane 2 (Z = 1)  the 128 x 96 rectangle at x 1600, y 500

They are two places of the same section, not two focus depths: the tests only
need two planes whose pixels differ, so they can tell which one is shown. No
pixel is drawn, resampled or filtered. The pixel size is the example's own,
4.0016 um/px. Tiled 32 x 32, Deflate, written by tifffile as OME-TIFF (one IFD
per plane, DimensionOrder XYCZT, one RGB channel).

Needs numpy, Pillow and tifffile:  pip install numpy pillow tifffile
Run from the repository root:  python3 scripts/build_zstack_fixture.py
"""
import sys

import numpy
import tifffile
from PIL import Image

SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/zstack_2planes.ome.tif'
W, H = 128, 96
CROPS = [(1400, 300), (1600, 500)]
MPP = 4.0016


def main() -> int:
    img = numpy.asarray(Image.open(SOURCE).convert('RGB'))
    planes = numpy.stack([img[y : y + H, x : x + W] for x, y in CROPS])
    tifffile.imwrite(
        OUT,
        planes,
        ome=True,
        photometric='rgb',
        tile=(32, 32),
        compression='zlib',
        metadata={
            'axes': 'ZYXS',
            'PhysicalSizeX': MPP,
            'PhysicalSizeXUnit': 'µm',
            'PhysicalSizeY': MPP,
            'PhysicalSizeYUnit': 'µm',
        },
    )
    print(f'{OUT}: {planes.shape[0]} planes of {W} x {H}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
