#!/usr/bin/env python3
"""
Fetch LyNSeC 1 (Lymphoma Nuclear Segmentation and Classification, Zenodo
record 8065174, https://doi.org/10.5281/zenodo.8065174, CC BY 4.0) for the
accuracy test of the built-in nuclei and IHC baseline
(tests/pathology.baseline-nuclei.test.ts). Nothing of it is committed apart
from the two small crops in tests/fixtures/pathology-lynsec/.

LyNSeC 1 is 379 IHC images (CD3, Ki-67, ERG) of 512 x 512 px at 40x, with
each nucleus's outline and class (marker-positive or marker-negative).

  1. download lynsec.zip (970 MB) from zenodo.org into OUT, resuming on a
     cut connection and waiting when the host asks to slow down;
  2. read each "lynsec 1/<id>_l1.npy" (512 x 512 x 5 int32: R, G, B,
     instance id, class 1 negative / 2 positive) from the zip;
  3. write OUT/<id>.rgb.gz (RGB, 8 bits), OUT/<id>.inst.gz (instance ids,
     16-bit little-endian) and OUT/meta.json (each instance's class: the
     most common non-zero class under it);
  4. delete the zip (keep it with --keep).

Needs numpy and curl. Run from the repository root:
  python3 scripts/fetch_lynsec_ihc.py /path/to/out
then: LYNSEC_DIR=/path/to/out npx vitest run tests/pathology.baseline-nuclei.test.ts
"""
import gzip
import io
import json
import os
import re
import subprocess
import sys
import time
import zipfile

import numpy as np

URL = 'https://zenodo.org/api/records/8065174/files/lynsec.zip/content'
SIZE = 970718606


def download(path):
    for _ in range(200):
        have = os.path.getsize(path) if os.path.exists(path) else 0
        if have >= SIZE:
            return
        r = subprocess.run(['curl', '-sSL', '-C', '-', '-o', path, '-w', '%{http_code}', URL], capture_output=True, text=True)
        if r.stdout.strip() == '429':
            time.sleep(60)
    raise SystemExit('lynsec.zip did not download in full')


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    zpath = os.path.join(out, 'lynsec.zip')
    download(zpath)
    meta = []
    with zipfile.ZipFile(zpath) as z:
        names = [n for n in z.namelist() if n.startswith('lynsec 1/') and n.endswith('.npy')]
        for n in sorted(names, key=lambda s: int(re.search(r'/(\d+)_', s).group(1))):
            i = int(re.search(r'/(\d+)_', n).group(1))
            a = np.load(io.BytesIO(z.read(n)))
            inst = a[..., 3].astype(np.uint16)
            cls = a[..., 4]
            classes = {}
            for k in np.unique(inst):
                if k == 0:
                    continue
                v = cls[inst == k]
                v = v[v > 0]
                classes[str(int(k))] = int(np.bincount(v).argmax()) if v.size else 0
            with open(os.path.join(out, f'{i}.rgb.gz'), 'wb') as f:
                f.write(gzip.compress(a[..., :3].astype(np.uint8).tobytes(), 6))
            with open(os.path.join(out, f'{i}.inst.gz'), 'wb') as f:
                f.write(gzip.compress(inst.astype('<u2').tobytes(), 6))
            meta.append({'id': i, 'classes': classes})
    with open(os.path.join(out, 'meta.json'), 'w') as f:
        json.dump(meta, f)
    if '--keep' not in sys.argv:
        os.remove(zpath)
    print(f'{len(meta)} images in {out}')


if __name__ == '__main__':
    main()
