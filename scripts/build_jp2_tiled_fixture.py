#!/usr/bin/env python3
"""
Build tests/fixtures/pathology/jp2/colon-tiled.jp2: a tiled JPEG 2000 image of
real tissue, for the test that decodes large stand-alone JPEG 2000 images
tile by tile (tests/pathology.jp2-tiles.test.ts).

Source: examples/pathology/colon_he_cptac_coad.jpg, the app's example slide
(CPTAC-COAD, CC BY 4.0, see examples/pathology/README.md), decoded by Pillow
and cut to its top left 2500 x 1000 pixels, so the right and bottom tiles are
partial. Encoded by OpenJPEG's opj_compress: JP2, 512 x 512 tiles, five
wavelet levels, irreversible, compressed 60:1 (lossy).

  pip install numpy pillow; apt install libopenjp2-tools
  python3 scripts/build_jp2_tiled_fixture.py
"""
import hashlib
import json
from pathlib import Path

import re
import shutil
import subprocess
import tempfile

import numpy as np
from PIL import Image

SRC = Path("examples/pathology/colon_he_cptac_coad.jpg")
OUT = Path("tests/fixtures/pathology/jp2")


def main() -> None:
    a = np.ascontiguousarray(np.asarray(Image.open(SRC).convert("RGB"))[:1000, :2500])
    opj = shutil.which("opj_compress")
    if not opj:
        raise SystemExit("opj_compress is needed (apt install libopenjp2-tools)")
    help_text = subprocess.run([opj, "-h"], capture_output=True, text=True).stdout
    version = re.search(r"\d+\.\d+\.\d+", help_text).group(0)
    with tempfile.TemporaryDirectory() as tmp:
        src, dst = Path(tmp) / "in.ppm", Path(tmp) / "out.jp2"
        Image.fromarray(a).save(src)
        subprocess.run([opj, "-i", str(src), "-o", str(dst), "-t", "512,512", "-n", "6", "-r", "60", "-I"], check=True, capture_output=True)
        data = dst.read_bytes()
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "colon-tiled.jp2").write_bytes(data)
    record = {
        "file": "colon-tiled.jp2",
        "source": str(SRC),
        "source_sha256": hashlib.sha256(SRC.read_bytes()).hexdigest(),
        "licence": "CC BY 4.0 (CPTAC-COAD, via IDC; see examples/pathology/README.md)",
        "size": [2500, 1000],
        "tile": [512, 512],
        "decompositions": 5,
        "encoded_by": f"opj_compress (OpenJPEG {version}) -t 512,512 -n 6 -r 60 -I",
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }
    (OUT / "jp2.json").write_text(json.dumps(record, indent=1) + "\n")
    print(f"colon-tiled.jp2: {len(data)} bytes")


if __name__ == "__main__":
    main()
