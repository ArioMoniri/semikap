#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/ome-zarr/: two small OME-Zarr images written
by ome-zarr-py, the OME-NGFF reference writer, for the OME-Zarr tests (A5).
No openly licensed OME-Zarr slide was reachable, so the pixels are those of
the slide that comes with the app, examples/pathology/colon_he_cptac_coad.jpg
(CPTAC-COAD, NCI Imaging Data Commons, CC BY 4.0; see
examples/pathology/SOURCES.json), as Pillow decodes it: the 256 x 192
rectangle at x 1024, y 256, as three channels (red, green, blue) of 8 bits.

  v04.zarr  OME-NGFF 0.4 (Zarr v2), axes c, y, x; Blosc (LZ4, shuffle) chunks of 64
  v05.zarr  OME-NGFF 0.5 (Zarr v3), the same image; Zstandard chunks

Each has three levels (256 x 192, 128 x 96, 64 x 48), made by ome-zarr-py's
own downsampling (nearest), with coordinate transformations giving
4.0016 um per pixel at level 0. expected.json holds the SHA-256 of each
level's samples as the reference reader (zarr-python) reads them back.

Needs numpy, Pillow, zarr and ome-zarr:  pip install numpy pillow ome-zarr
Run from the repository root:  python3 scripts/build_ome_zarr_fixture.py
"""
import hashlib
import json
import os
import shutil
import sys

import numcodecs
import numpy
import zarr
from ome_zarr.io import parse_url
from ome_zarr.scale import Methods
from ome_zarr.writer import write_image
from PIL import Image

SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/ome-zarr'
X, Y, W, H = 1024, 256, 256, 192
MPP = 4.0016


def main() -> int:
    rgb = numpy.asarray(Image.open(SOURCE).convert('RGB'))[Y : Y + H, X : X + W]
    image = numpy.ascontiguousarray(numpy.moveaxis(rgb, 2, 0))  # c, y, x
    os.makedirs(OUT, exist_ok=True)
    expected = {}
    for name, fmt in (('v04', '0.4'), ('v05', '0.5')):
        path = os.path.join(OUT, f'{name}.zarr')
        shutil.rmtree(path, ignore_errors=True)
        from ome_zarr.format import format_from_version

        f = format_from_version(fmt)
        store = parse_url(path, mode='w', fmt=f).store
        root = zarr.group(store=store, zarr_format=2 if fmt == '0.4' else 3)
        options = {'chunks': (1, 64, 64)}
        if fmt == '0.4':
            options['compressor'] = numcodecs.Blosc(cname='lz4', clevel=5, shuffle=numcodecs.Blosc.SHUFFLE)
        write_image(
            image,
            group=root,
            axes=[{'name': 'c', 'type': 'channel'}, {'name': 'y', 'type': 'space', 'unit': 'micrometer'}, {'name': 'x', 'type': 'space', 'unit': 'micrometer'}],
            scale_factors=(2, 4),
            method=Methods.NEAREST,
            scale={'y': MPP, 'x': MPP},
            axes_units={'y': 'micrometer', 'x': 'micrometer'},
            storage_options=options,
            fmt=f,
        )
        back = zarr.open_group(path, mode='r')
        attrs = dict(back.attrs)
        ms = (attrs.get('ome') or attrs)['multiscales'][0]
        expected[name] = {
            d['path']: {'shape': list(back[d['path']].shape), 'sha256': hashlib.sha256(numpy.asarray(back[d['path']][:]).tobytes()).hexdigest()}
            for d in ms['datasets']
        }
    with open(os.path.join(OUT, 'expected.json'), 'w') as fh:
        json.dump(expected, fh, indent=2)
        fh.write('\n')
    print(json.dumps(expected))
    return 0


if __name__ == '__main__':
    sys.exit(main())
