#!/usr/bin/env python3
"""
Fetch a sample of TCGA@Focus (Zenodo record 3910757,
https://doi.org/10.5281/zenodo.3910757, CC BY 4.0) for the blur test of the
built-in slide QC (tests/pathology.baseline-qc.test.ts). Nothing of it is
committed.

TCGA@Focus is 14,371 patches from 1,000 TCGA whole-slide images of 52 organs,
labelled in focus or out of focus by region. The archive is 23.7 GB, so only
parts of it are read, with HTTP range requests:

  1. read the archive's central directory (its last 5.4 MB);
  2. for each label, read four runs of about 40 MB of consecutive patches,
     starting at 10%, 35%, 60% and 85% of that label's patches in archive
     order (so a few slides per run, of different organs);
  3. keep the centre 256 x 256 px of each patch, as OUT/<c><label>_<run>_<k>.rgb.gz
     (gzip of raw RGB, 8 bits), label "in" or "out".

Needs Pillow and curl. Waits when the host asks to slow down. Run from the
repository root:
  python3 scripts/fetch_tcga_focus_sample.py /path/to/out
then: FOCUS_DIR=/path/to/out npx vitest run tests/pathology.baseline-qc.test.ts
"""
import gzip
import io
import os
import struct
import subprocess
import sys
import time

from PIL import Image

URL = 'https://zenodo.org/api/records/3910757/files/TCGA@Focus.zip/content'
SIZE = 23662252880
RUN = 40_000_000


def fetch(start, end, path):
    for _ in range(100):
        r = subprocess.run(['curl', '-sL', '-r', f'{start}-{end}', '-o', path, '-w', '%{http_code}', URL], capture_output=True, text=True)
        if r.stdout == '206' and os.path.getsize(path) >= end - start:
            return
        time.sleep(70)
    raise SystemExit('the archive did not answer')


def entries(out):
    tail = os.path.join(out, 'tail.bin')
    fetch(SIZE - 4_000_000, SIZE - 1, tail)
    b = open(tail, 'rb').read()
    i = b.rfind(b'PK\x06\x06')
    cd_size, = struct.unpack('<Q', b[i + 40:i + 48])
    cd_off, = struct.unpack('<Q', b[i + 48:i + 56])
    cd = os.path.join(out, 'cd.bin')
    fetch(cd_off, cd_off + cd_size - 1, cd)
    b = open(cd, 'rb').read()
    os.remove(tail)
    os.remove(cd)
    p = 0
    ents = []
    while True:
        j = b.find(b'PK\x01\x02', p)
        if j < 0:
            return ents
        comp, = struct.unpack('<I', b[j + 20:j + 24])
        n, e, c = struct.unpack('<HHH', b[j + 28:j + 34])
        off, = struct.unpack('<I', b[j + 42:j + 46])
        name = b[j + 46:j + 46 + n].decode('utf8', 'replace')
        extra = b[j + 46 + n:j + 46 + n + e]
        k = 0
        while k + 4 <= len(extra):
            hid, hs = struct.unpack('<HH', extra[k:k + 4])
            if hid == 1 and off == 0xFFFFFFFF:
                q = 0
                if comp == 0xFFFFFFFF:
                    q += 8
                off, = struct.unpack('<Q', extra[k + 4 + q:k + 12 + q])
            k += 4 + hs
        ents.append((name, comp, off))
        p = j + 46 + n + e + c


def main():
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    out = sys.argv[1]
    os.makedirs(out, exist_ok=True)
    pngs = sorted([x for x in entries(out) if x[0].lower().endswith('.png')], key=lambda x: x[2])
    for folder, tag in (('In Focus', 'in'), ('Out of Focus', 'out')):
        fs = [x for x in pngs if f'/{folder}/' in x[0]]
        for q, frac in enumerate((0.1, 0.35, 0.6, 0.85)):
            i0 = int(len(fs) * frac)
            start = fs[i0][2]
            run = [x for x in fs[i0:] if x[2] + 1024 + x[1] <= start + RUN]
            end = max(x[2] + 1024 + x[1] for x in run)
            path = os.path.join(out, 'run.bin')
            fetch(start, end, path)
            b = open(path, 'rb').read()
            for k, (name, comp, off) in enumerate(run):
                o = off - start
                if b[o:o + 4] != b'PK\x03\x04':
                    continue
                n, el = struct.unpack('<HH', b[o + 26:o + 30])
                try:
                    im = Image.open(io.BytesIO(b[o + 30 + n + el:o + 30 + n + el + comp])).convert('RGB')
                except Exception:
                    continue
                w, h = im.size
                s = min(256, w, h)
                c = im.crop(((w - s) // 2, (h - s) // 2, (w - s) // 2 + s, (h - s) // 2 + s))
                with open(os.path.join(out, f'c{tag}_{q}_{k:03d}.rgb.gz'), 'wb') as f:
                    f.write(gzip.compress(c.tobytes(), 6))
            os.remove(path)
            print(tag, q, len(run), flush=True)


if __name__ == '__main__':
    main()
