#!/usr/bin/env python3
# Reference values for the BIF test: decoded with tifffile (libjpeg via imagecodecs), not TAMIAS.
import json, re, sys, numpy, tifffile
f = sys.argv[1]; out = sys.argv[2]
t = tifffile.TiffFile(f); p = t.pages[2]; fh = t.filehandle
def tile(page, c, r, tw=1024):
    idx = r * ((page.imagewidth + tw - 1) // tw) + c
    fh.seek(page.dataoffsets[idx]); data = fh.read(page.databytecounts[idx])
    img, _, _ = page.decode(data, idx, jpegtables=page.jpegtables)
    return img.reshape(tw, tw, 3)
# tissue tile (col 6, row 10 from the top), a 256 x 256 crop at (100, 100) inside it
c, r = 6, 10
crop = tile(p, c, r)[100:356, 100:356]
crop.tofile(f'{out}/bif_tile_6_10_crop.rgb')
# the unstitched pixels either side of the column boundary between tile columns 3 and 4 (a 24 px joint), row 10
a = tile(p, 3, r); b = tile(p, 4, r)
json.dump({'tile': [c, r], 'crop_at': [100, 100], 'size': 256,
           'naive_seam_jump': float(numpy.abs(a[:, -1].astype(float) - b[:, 0].astype(float)).mean()),
           'stitched_seam_jump': float(numpy.abs(a[:, -25].astype(float) - b[:, 0].astype(float)).mean()),
           'inner_jump': float(numpy.abs(numpy.diff(b[:, :200].astype(float), axis=1)).mean())},
          open(f'{out}/bif_ref.json', 'w'), indent=2)
print(open(f'{out}/bif_ref.json').read())
