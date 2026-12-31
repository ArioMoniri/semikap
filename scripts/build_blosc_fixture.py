#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/blosc/: Blosc frames written by numcodecs (the
codec library zarr-python uses) for the Blosc decoder tests (A5). The data is
real: the green samples of the 128 x 96 rectangle at x 1400, y 300 of the
example slide (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD, CC BY
4.0), as 16-bit little-endian integers (typesize 2), so byte
shuffle and split streams are exercised. expected.json holds the SHA-256 of
the samples and, per frame, its settings.

Needs numpy, Pillow and numcodecs.  Run from the repository root:
  python3 scripts/build_blosc_fixture.py
"""
import hashlib
import json
import os
import sys

import numcodecs
import numpy
from PIL import Image

SOURCE = 'examples/pathology/colon_he_cptac_coad.jpg'
OUT = 'tests/fixtures/pathology/blosc'
FRAMES = {
    'lz4-shuffle': dict(cname='lz4', clevel=5, shuffle=numcodecs.Blosc.SHUFFLE),
    'zstd-shuffle': dict(cname='zstd', clevel=3, shuffle=numcodecs.Blosc.SHUFFLE),
    'zlib-noshuffle': dict(cname='zlib', clevel=5, shuffle=numcodecs.Blosc.NOSHUFFLE),
    'lz4-small-blocks': dict(cname='lz4', clevel=5, shuffle=numcodecs.Blosc.SHUFFLE, blocksize=4096),
    'memcpy': dict(cname='lz4', clevel=0, shuffle=numcodecs.Blosc.NOSHUFFLE),
    'blosclz': dict(cname='blosclz', clevel=5, shuffle=numcodecs.Blosc.SHUFFLE),
    'bitshuffle': dict(cname='lz4', clevel=5, shuffle=numcodecs.Blosc.BITSHUFFLE),
}


def main() -> int:
    img = numpy.asarray(Image.open(SOURCE).convert('RGB'))
    data = img[300:396, 1400:1528, 1].astype('<u2').tobytes()
    os.makedirs(OUT, exist_ok=True)
    expected = {'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data), 'frames': {}}
    for name, opts in FRAMES.items():
        frame = numcodecs.Blosc(**opts).encode(numpy.frombuffer(data, dtype='<u2'))
        assert numcodecs.Blosc().decode(frame) == data
        with open(os.path.join(OUT, f'{name}.blosc'), 'wb') as f:
            f.write(frame)
        expected['frames'][name] = {k: (v if not isinstance(v, bytes) else v.decode()) for k, v in opts.items()}
    with open(os.path.join(OUT, 'expected.json'), 'w') as f:
        json.dump(expected, f, indent=2)
        f.write('\n')
    print('wrote', len(FRAMES), 'frames')
    return 0


if __name__ == '__main__':
    sys.exit(main())
