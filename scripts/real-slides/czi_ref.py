#!/usr/bin/env python3
"""
Reference reads of a real JPEG XR CZI with pylibCZIrw (ZEISS's own libCZI,
run here only, never shipped), for tests/pathology.czi-real.test.ts: the
total bounding box and 256 x 256 px crops of tissue, in coordinates from the
box's top left corner (the frame TAMIAS uses).
  python3 scripts/real-slides/czi_ref.py <folder filled by fetch-czi.sh>
"""
import json, os, sys
import numpy
from pylibCZIrw import czi as pyczi

root = os.path.join(sys.argv[1], 'bia-surgen')
path = os.path.join(root, 'SR1482_40X_HE_T015_01.czi')
out = {'crops': []}
with pyczi.open_czi(path) as c:
    bb = c.total_bounding_rectangle
    out['box'] = [bb.x, bb.y, bb.w, bb.h]
    for x, y in [(39159, 18721), (19729, 33537)]:
        bgr = numpy.asarray(c.read(roi=(bb.x + x, bb.y + y, 256, 256), plane={'C': 0}))
        f = f'czi_ref_{x}_{y}.rgb'
        numpy.ascontiguousarray(bgr[..., 2::-1]).astype('uint8').tofile(os.path.join(root, f))
        out['crops'].append({'at': [x, y], 'file': f})
json.dump(out, open(os.path.join(root, 'czi_ref.json'), 'w'), indent=2)
print(json.dumps(out))
