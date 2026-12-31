#!/usr/bin/env python3
"""
Reference reads of real slides with OpenSlide (openslide-python and
openslide-bin, run here only, never shipped), for the slide-frame test
(tests/pathology.slide-frame.test.ts): the level-0 size, the region of the
first image, and 256 x 256 px crops at level-0 coordinates.
  python3 scripts/real-slides/frame_ref.py <folder filled by fetch.sh>
"""
import json, os, sys
import numpy, openslide

root = sys.argv[1]
out = {}
cases = {
    'mrxs': ('hf-erikgabr/mirax/CMU-1.mrxs', [(40000, 120000), (60000, 150000), (30000, 100000)]),
    'scn': ('hf-erikgabr/scn/Leica-1.scn', [(15000, 15000), (20000, 25000)]),
}
for name, (path, points) in cases.items():
    s = openslide.OpenSlide(os.path.join(root, path))
    p = s.properties
    rx = int(p.get('openslide.region[0].x', 0)); ry = int(p.get('openslide.region[0].y', 0))
    out[name] = {'openslide': openslide.__library_version__, 'size': list(s.dimensions), 'region0': [rx, ry], 'crops': []}
    for x, y in points:
        # SCN: the crop is taken at the same place of the image, in OpenSlide's whole-slide frame.
        ox, oy = (x + rx, y + ry) if name == 'scn' else (x, y)
        rgb = numpy.asarray(s.read_region((ox, oy), 0, (256, 256)).convert('RGB'))
        f = f'{name}_ref_{x}_{y}.rgb'
        rgb.tofile(os.path.join(root, 'hf-erikgabr', f))
        out[name]['crops'].append({'at': [x, y], 'file': f})
json.dump(out, open(os.path.join(root, 'hf-erikgabr', 'frame_ref.json'), 'w'), indent=2)
print(json.dumps(out))
