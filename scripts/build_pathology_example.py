#!/usr/bin/env python3
"""
Build examples/pathology/colon_he_cptac_coad.jpg, the tissue slide that comes
with the app, from a public slide in the NCI Imaging Data Commons (IDC).

Source (read from IDC's own index on 2026-12-13, IDC data version 25):
  collection          CPTAC-COAD (collection_id cptac_coad), H&E, colon
  licence             CC BY 4.0, https://creativecommons.org/licenses/by/4.0/
                      (collections_index.sources[].license for the slide
                      microscopy source; index.license_short_name of the series)
  de-identified by    TCIA (collections_index.sources[].provenance)
  data set            https://doi.org/10.5281/zenodo.12666784
  SeriesInstanceUID   1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.2.0
  SOPInstanceUID      1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.28.0
                      (ImageType DERIVED\\PRIMARY\\VOLUME\\RESAMPLED: the 2880 x 1545
                      pyramid level, PixelSpacing 0.0040016 mm, JPEG 2000)
  file                s3://idc-open-data/d77f85fb-b172-4077-90d2-1c48b07c53a8/
                      c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm (920,830 bytes)

Only that one pyramid level is read. The slide's label and overview (macro)
images are separate instances of the series and are never downloaded.

What it does:
  1. downloads the instance from IDC's public bucket and checks its SHA-256;
  2. decodes its 84 tiles (256 x 256, TILED_FULL) into the 2880 x 1545 image;
  3. keeps the rectangle x 0..2560, y 0..1024 (10 x 4 tiles, the whole tissue
     section; the cut-off part is bare glass). No resampling;
  4. writes it as a progressive JPEG, quality 72, 4:2:0, from the pixel array
     alone, so nothing of the DICOM header (case id, dates, UIDs) and no EXIF,
     ICC or comment segment is in the file.

Needs pydicom and Pillow built with OpenJPEG:  pip install pydicom pillow numpy
Run from the repository root:  python3 scripts/build_pathology_example.py
The bytes depend on the libjpeg version behind Pillow (committed file: Pillow
13.0.0); the SHA-256 of the committed file is in the sidecar JSON, and
tests/pathology-example.test.ts checks it.
"""
import hashlib
import io
import sys
import urllib.request
from pathlib import Path

import numpy as np
import pydicom
from pydicom.encaps import generate_frames
from PIL import Image

URL = (
    "https://idc-open-data.s3.amazonaws.com/"
    "d77f85fb-b172-4077-90d2-1c48b07c53a8/c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm"
)
SOURCE_SHA256 = "a69a1c8605429587e8c3179394a14caaf4e8a0e8a8be29b0ed24af93f164352b"
SOP_INSTANCE_UID = "1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.28.0"
CROP = (0, 0, 2560, 1024)  # x, y, width, height in the level's pixel matrix
JPEG = dict(quality=72, subsampling=2, optimize=True, progressive=True)
OUT = Path("examples/pathology/colon_he_cptac_coad.jpg")


def read_source(arg: str | None) -> bytes:
    """The DICOM instance: a local copy given on the command line, else downloaded."""
    if arg:
        return Path(arg).read_bytes()
    req = urllib.request.Request(URL, headers={"User-Agent": "build-pathology-example"})
    with urllib.request.urlopen(req, timeout=120) as resp:
        return resp.read()


def assemble(ds: pydicom.Dataset) -> np.ndarray:
    """All tiles of a TILED_FULL level as one RGB array (white where no tile reaches)."""
    if ds.DimensionOrganizationType != "TILED_FULL":
        raise SystemExit("expected a TILED_FULL instance")
    rows, cols = ds.Rows, ds.Columns
    width, height = ds.TotalPixelMatrixColumns, ds.TotalPixelMatrixRows
    per_row = -(-width // cols)
    out = np.full((height, width, 3), 255, np.uint8)
    frames = generate_frames(ds.PixelData, number_of_frames=int(ds.NumberOfFrames))
    for i, frame in enumerate(frames):
        x0, y0 = (i % per_row) * cols, (i // per_row) * rows
        tile = np.asarray(Image.open(io.BytesIO(frame)).convert("RGB"))
        h, w = min(rows, height - y0), min(cols, width - x0)
        out[y0 : y0 + h, x0 : x0 + w] = tile[:h, :w]
    return out


def main() -> None:
    raw = read_source(sys.argv[1] if len(sys.argv) > 1 else None)
    digest = hashlib.sha256(raw).hexdigest()
    if digest != SOURCE_SHA256:
        raise SystemExit(f"source file changed: sha256 {digest}")
    ds = pydicom.dcmread(io.BytesIO(raw))
    if ds.SOPInstanceUID != SOP_INSTANCE_UID or "VOLUME" not in ds.ImageType:
        raise SystemExit("not the expected pyramid level")
    spacing = [float(v) for v in ds.SharedFunctionalGroupsSequence[0].PixelMeasuresSequence[0].PixelSpacing]
    level = assemble(ds)
    x, y, w, h = CROP
    region = np.ascontiguousarray(level[y : y + h, x : x + w])
    buf = io.BytesIO()
    # From the bare array: Pillow has no metadata to copy, and writes only a JFIF header.
    Image.fromarray(region).save(buf, "JPEG", **JPEG)
    OUT.write_bytes(buf.getvalue())
    print(f"{OUT}: {w} x {h} px, {len(buf.getvalue()):,} bytes, pixel spacing {spacing[0] * 1000:.4f} µm")
    print(f"sha256 {hashlib.sha256(buf.getvalue()).hexdigest()}")


if __name__ == "__main__":
    main()
