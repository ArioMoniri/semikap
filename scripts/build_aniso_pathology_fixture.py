#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/colon_aniso_4x8.tif, a slide with non-square
pixels (4 µm wide, 8 µm tall), for the tests of issue #282.

The pixels are the app's example slide, examples/pathology/colon_he_cptac_coad.jpg
(CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0, 4.0 µm/px, see its sidecar):
  1. keep the rectangle x 1024..1408, y 256..768 (384 x 512 px, tissue);
  2. average each pair of rows, so one pixel covers 4 µm across and 8 µm down
     (384 x 256 px). Columns are not resampled;
  3. write a stripped, Deflate-compressed RGB TIFF whose XResolution and
     YResolution say so: 2500 and 1250 pixels per centimetre.

The sidecar colon_aniso_4x8.json records the source, the licence, the change
and the declared resolution; the tests read the expected values from it.

Needs Pillow and numpy. Run from the repository root:
  python3 scripts/build_aniso_pathology_fixture.py
"""
import hashlib
import json

import numpy as np
from PIL import Image

SRC = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/colon_aniso_4x8.tif'
X0, Y0, W, H = 1024, 256, 384, 512
MPP_X, MPP_Y = 4.0, 8.0


def main() -> None:
    a = np.asarray(Image.open(SRC).convert('RGB'), dtype=np.float64)[Y0:Y0 + H, X0:X0 + W]
    binned = (a[0::2] + a[1::2]) / 2
    img = Image.fromarray(np.clip(np.rint(binned), 0, 255).astype(np.uint8), 'RGB')
    img.save(
        OUT,
        compression='tiff_adobe_deflate',
        resolution_unit=3,
        x_resolution=10000 / MPP_X,
        y_resolution=10000 / MPP_Y,
    )
    sha = hashlib.sha256(open(OUT, 'rb').read()).hexdigest()
    src = json.load(open('examples/pathology/colon_he_cptac_coad.json'))
    sidecar = {
        'description': 'Test slide with non-square pixels (issue #282): a tissue crop of the example H&E section, '
        'with each pair of rows averaged so a pixel is 4 µm wide and 8 µm tall.',
        'mpp': {'x': MPP_X, 'y': MPP_Y},
        'width': img.width,
        'height': img.height,
        'sha256': sha,
        'derivedFrom': {
            'file': SRC,
            'rect': {'x': X0, 'y': Y0, 'width': W, 'height': H},
            'mpp': src['mpp'],
            'doi': src['source']['doi'],
        },
        'license': src['license'],
        'licenseUrl': src['licenseUrl'],
        'attribution': src['attribution'].replace(
            'Changed: one pyramid level cropped to 2560 x 1024 px and saved as JPEG.',
            'Changed: one pyramid level cropped to 2560 x 1024 px and saved as JPEG, then cropped to '
            f'{W} x {H} px, every two rows averaged into one, and saved as TIFF with a resolution of '
            f'{MPP_X} x {MPP_Y} µm/px.',
        ),
        'generator': 'scripts/build_aniso_pathology_fixture.py',
    }
    with open(OUT.replace('.tif', '.json'), 'w') as f:
        json.dump(sidecar, f, indent=2, ensure_ascii=False)
        f.write('\n')
    print(img.size, sha)


if __name__ == '__main__':
    main()
