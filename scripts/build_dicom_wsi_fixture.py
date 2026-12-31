#!/usr/bin/env python3
"""
Build the DICOM whole-slide test fixtures in tests/fixtures/pathology/dicom-wsi/
from two public slides in the NCI Imaging Data Commons (IDC). The full record
(licence evidence, UIDs, what was changed) is SOURCES.json in that folder.

  gtex/    two pyramid levels of a GTEx H&E slide (collection gtex, CC BY 4.0),
           JPEG baseline (1.2.840.10008.1.2.4.50), 240 x 240 tiles, 0.4942 um/px:
           level 0 is the 8 x 6 tiles at tile column 4, row 6 of the full
           resolution image (1920 x 1440 px), level 1 the 4 x 3 tiles of the
           half resolution image over the same area (960 x 720 px).
  cptac/   one pyramid level of the CPTAC-COAD slide the app's example comes
           from (collection cptac_coad, CC BY 4.0), JPEG 2000
           (1.2.840.10008.1.2.4.91, 4:2:2 YCbCr codestreams), 256 x 256 tiles,
           4.0016 um/px: the 4 x 3 tiles at the top left (1024 x 768 px), the
           top left of examples/pathology/colon_he_cptac_coad.jpg.

The compressed frames are copied byte for byte; only the header changes:
  - the size (TotalPixelMatrixColumns/Rows, NumberOfFrames) and the origin
    (TotalPixelMatrixOriginSequence) of the cut;
  - new SOP Instance, Series and Study UIDs (2.25 UIDs from a hash of the
    source UIDs), since the content changed;
  - only the attributes a whole-slide reader needs are kept. Everything about
    the person or the specimen (dates, age, sex, specimen and container
    identifiers, private tags) is left out. Patient Name, Patient ID,
    Accession Number and Container Identifier hold test markers (SENTINELS
    below), so tests can check that the app never shows, logs or stores them.

fixtures.json also gives, for every tile as Pillow (libjpeg, OpenJPEG)
decodes it, its mean RGB, and the mean RGB and sharpness of its inside (16 px
in from each edge), so the tests compare TAMIAS's decoding and drawing with
another decoder.

Needs pydicom, numpy and Pillow built with OpenJPEG:
  pip install pydicom pillow numpy
Run from the repository root:  python3 scripts/build_dicom_wsi_fixture.py [cache-folder]

With --codecs it builds instead the fixtures of every other transfer syntax and
of a 16-bit slide in tests/fixtures/pathology/dicom-wsi/codecs/ (see
scripts/build_dicom_wsi_codec_fixtures.py; needs imagecodecs, DCMTK and cjxl).
The source files are downloaded once into the cache folder (default
~/.cache/tamias-dicom-wsi) and checked against their SHA-256.
"""
import hashlib
import io
import json
import sys
import urllib.request
from pathlib import Path

import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate, generate_frames
from pydicom.uid import UID
from PIL import Image

BUCKET = "https://idc-open-data.s3.amazonaws.com"
OUT = Path("tests/fixtures/pathology/dicom-wsi")

SOURCES = {
    "htan": dict(
        key="6765a04c-dd2f-46f4-b5e8-8a62ff89f85b/067d02d2-9d0a-4ea3-9f99-4c04121a544a.dcm",
        sha256="40f4c84d589126a28b60f6fa512d376d38b5be524e784a2926cf606ba41bcb83",
    ),
    "gtex-l0": dict(
        key="0dd042f4-35ba-43ce-89f6-e1e07dafdab2/aaade107-15b5-4353-a923-cea4a6d215aa.dcm",
        sha256="6537dc0a3b0e538871de3ed99ff9d154b05f36bdcadf63474cbaef2507a7a6e0",
    ),
    "gtex-l1": dict(
        key="0dd042f4-35ba-43ce-89f6-e1e07dafdab2/0c69830d-b6de-4e9d-ae0e-e2bcd748de0a.dcm",
        sha256="766081693d0544a97b7850a172690a4a489fff8495065725cb15fc43c09e4ca2",
    ),
    "cptac": dict(
        key="d77f85fb-b172-4077-90d2-1c48b07c53a8/c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm",
        sha256="a69a1c8605429587e8c3179394a14caaf4e8a0e8a8be29b0ed24af93f164352b",
    ),
}

# (source, output file, first tile column, first tile row, columns, rows)
CUTS = [
    ("gtex-l0", "gtex/level-0.dcm", 4, 6, 8, 6),
    ("gtex-l1", "gtex/level-1.dcm", 2, 3, 4, 3),
    ("cptac", "cptac/level-0.dcm", 0, 0, 4, 3),
]

SENTINELS = {
    "PatientName": "SENTINEL^NAME^Q7X",
    "PatientID": "SENTINEL-ID-Q7X",
    "AccessionNumber": "SENTINEL-ACC-Q7X",
    "ContainerIdentifier": "SENTINEL-SLIDE-Q7X",
}

KEEP = [
    "ImageType", "SOPClassUID", "Modality", "Manufacturer", "ManufacturerModelName",
    "VolumetricProperties", "SeriesNumber", "InstanceNumber", "PositionReferenceIndicator",
    "DimensionOrganizationType", "SamplesPerPixel", "PhotometricInterpretation",
    "PlanarConfiguration", "Rows", "Columns", "BitsAllocated", "BitsStored", "HighBit",
    "PixelRepresentation", "BurnedInAnnotation", "SpecimenLabelInImage", "FocusMethod",
    "ExtendedDepthOfField",
    "TotalPixelMatrixFocalPlanes", "ImageOrientationSlide", "NumberOfOpticalPaths",
    "OpticalPathSequence", "SharedFunctionalGroupsSequence", "LossyImageCompression",
    "LossyImageCompressionRatio", "LossyImageCompressionMethod",
]


def uid_from(*parts: str) -> str:
    h = hashlib.sha256("|".join(parts).encode()).digest()
    return "2.25." + str(int.from_bytes(h[:16], "big"))


def fetch(cache: Path, name: str) -> Path:
    src = SOURCES[name]
    path = cache / src["key"].replace("/", "_")
    if not path.exists() or hashlib.sha256(path.read_bytes()).hexdigest() != src["sha256"]:
        cache.mkdir(parents=True, exist_ok=True)
        data = urllib.request.urlopen(f"{BUCKET}/{src['key']}").read()
        if hashlib.sha256(data).hexdigest() != src["sha256"]:
            sys.exit(f"{name}: the downloaded file is not the one recorded (SHA-256 differs)")
        path.write_bytes(data)
    return path


INSET = 16


def tile_means(frame: bytes) -> list:
    a = np.asarray(Image.open(io.BytesIO(frame)).convert("RGB"), dtype=np.float64)
    return [round(float(v), 2) for v in a.reshape(-1, 3).mean(axis=0)]


def tile_inner(frame: bytes) -> dict:
    """Mean RGB and sharpness (mean absolute difference of horizontally
    neighbouring luma values) of the tile without a 16 px border."""
    a = np.asarray(Image.open(io.BytesIO(frame)).convert("RGB"), dtype=np.float64)[INSET:-INSET, INSET:-INSET]
    luma = a @ np.array([0.299, 0.587, 0.114])
    return {
        "mean_rgb": [round(float(v), 2) for v in a.reshape(-1, 3).mean(axis=0)],
        "mean_abs_dx": round(float(np.abs(np.diff(luma, axis=1)).mean()), 3),
    }


def cut(src: pydicom.Dataset, name: str, out: str, c0: int, r0: int, nc: int, nr: int) -> dict:
    tw, th = int(src.Columns), int(src.Rows)
    cols = -(-int(src.TotalPixelMatrixColumns) // tw)
    frames = list(generate_frames(src.PixelData, number_of_frames=int(src.NumberOfFrames)))
    picked = [frames[(r0 + r) * cols + (c0 + c)] for r in range(nr) for c in range(nc)]

    ds = Dataset()
    for kw in KEEP:
        if kw in src:
            setattr(ds, kw, src.data_element(kw).value)
    for kw, v in SENTINELS.items():
        setattr(ds, kw, v)
    ds.SOPInstanceUID = uid_from(src.SOPInstanceUID, out)
    ds.SeriesInstanceUID = uid_from(src.SeriesInstanceUID, "tamias-fixture")
    ds.StudyInstanceUID = uid_from(src.StudyInstanceUID, "tamias-fixture")
    ds.FrameOfReferenceUID = uid_from(src.FrameOfReferenceUID, "tamias-fixture")
    ds.SeriesDescription = "TAMIAS test fixture"
    ds.TotalPixelMatrixColumns = nc * tw
    ds.TotalPixelMatrixRows = nr * th
    ds.NumberOfFrames = len(picked)
    # The cut's top left pixel, in slide coordinates (mm). The slide axes of
    # these files run along the matrix rows and columns (ImageOrientationSlide).
    spacing = [float(v) for v in src.SharedFunctionalGroupsSequence[0].PixelMeasuresSequence[0].PixelSpacing]
    o = src.TotalPixelMatrixOriginSequence[0]
    origin = Dataset()
    origin.XOffsetInSlideCoordinateSystem = round(float(o.XOffsetInSlideCoordinateSystem) + c0 * tw * spacing[1], 6)
    origin.YOffsetInSlideCoordinateSystem = round(float(o.YOffsetInSlideCoordinateSystem) + r0 * th * spacing[0], 6)
    ds.TotalPixelMatrixOriginSequence = [origin]
    ds.PixelData = encapsulate(picked, has_bot=False)
    ds["PixelData"].VR = "OB"

    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = src.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = src.file_meta.TransferSyntaxUID
    meta.ImplementationClassUID = UID("2.25.302587063421883119263306014812425128049")
    ds.file_meta = meta
    ds.preamble = b"\0" * 128

    path = OUT / out
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.save_as(path, enforce_file_format=True)
    data = path.read_bytes()
    return {
        "file": out,
        "source": name,
        "source_sop_instance_uid": str(src.SOPInstanceUID),
        "transfer_syntax": str(src.file_meta.TransferSyntaxUID),
        "tile": [tw, th],
        "tiles": [nc, nr],
        "first_tile": [c0, r0],
        "size": [nc * tw, nr * th],
        "pixel_spacing_mm": spacing,
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
        "tile_mean_rgb": [tile_means(f) for f in picked],
        "inset": INSET,
        "tile_inner": [tile_inner(f) for f in picked],
    }


def main() -> None:
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    cache = Path(args[0]) if args else Path.home() / ".cache" / "tamias-dicom-wsi"
    if "--codecs" in sys.argv:
        import build_dicom_wsi_codec_fixtures as codecs  # noqa: E402  (needs imagecodecs, DCMTK, cjxl)

        codecs.build(cache, fetch, SOURCES, uid_from, SENTINELS, KEEP)
        return
    records = []
    for name, out, c0, r0, nc, nr in CUTS:
        src = pydicom.dcmread(fetch(cache, name))
        records.append(cut(src, name, out, c0, r0, nc, nr))
        print(f"{out}: {records[-1]['bytes']} bytes")
    (OUT / "fixtures.json").write_text(
        json.dumps({"schema": "tamias.dicom-wsi-fixtures.v1", "fixtures": records}, indent=1) + "\n"
    )


if __name__ == "__main__":
    main()
