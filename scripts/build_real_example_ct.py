#!/usr/bin/env python3
"""
Build examples/real/chest_ct.nii.gz: a small, real, openly licensed chest CT.

For maintainers only. The app never runs this and gains no network call from
it; the script is the record of how the committed file was made, so anyone can
make it again and compare.

Source: one CT series of the collection Lung-PET-CT-Dx in the NCI Imaging Data
Commons (IDC), licence CC BY 4.0. The series, its licence evidence and the
attribution text are in examples/real/SOURCES.json.

What it does:
  1. Lists the series' DICOM files in IDC's public bucket and downloads them
     over HTTPS into an empty cache folder (each file checked against the MD5
     the bucket reports).
  2. Reads them with pydicom, checks they are the named series on a regular
     axial grid, sorts the slices from feet to head and converts the stored
     values to Hounsfield units (RescaleSlope, RescaleIntercept).
  3. Sets the padding outside the scanner's round field of view (below
     -1024 HU) to -1024 HU, the value of air.
  4. Crops in-plane to the body (CROP_ROWS, CROP_COLS), keeps a contiguous
     slab of slices (SLAB) and averages FACTOR x FACTOR in-plane blocks, in
     integer arithmetic, rounding halves up.
  5. Writes a NIfTI-1 file (int16 Hounsfield units, no intensity scaling,
     scanner-space affine from the DICOM geometry), gzipped with a zeroed
     timestamp, and prints its SHA-256.

No DICOM file is written into the repository and no patient attribute is
copied: the NIfTI header carries the grid and a generic description only.

Requirements: Python 3.10+, numpy, pydicom (built with numpy 2.5 and
pydicom 3.0). Run from the repository root, isolated from the environment:

  python3 -I scripts/build_real_example_ct.py            build and write the file
  python3 -I scripts/build_real_example_ct.py --check    build, compare with SOURCES.json, write nothing
  ... --cache DIR       keep the downloaded DICOM files in DIR (outside the repository) and reuse them
  ... --previews DIR    also write three PNG previews (axial soft-tissue, axial lung, coronal) to DIR
  ... --idc-record      query the IDC API for the series, licence and citation records and print them as JSON

The gzip container can differ between zlib builds, so --check compares the
SHA-256 of the uncompressed NIfTI bytes (sha256_nii) and only reports the
SHA-256 of the .nii.gz.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import io
import json
import struct
import sys
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zlib
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "examples" / "real" / "chest_ct.nii.gz"
SOURCES = ROOT / "examples" / "real" / "SOURCES.json"

# The series (public identifiers; see SOURCES.json for the licence evidence).
COLLECTION_ID = "lung_pet_ct_dx"
SERIES_INSTANCE_UID = "1.3.6.1.4.1.14519.5.2.1.6655.2359.301330195619744755334771962993"
BUCKET_URL = "https://idc-open-data.s3.amazonaws.com/"
CRDC_SERIES_UUID = "3a6103e0-5730-4ee2-be6b-e36a8fdededc"
INSTANCE_COUNT = 52
IDC_API = "https://api.imaging.datacommons.cancer.gov/v3"

# Derivation. Rows and columns are 0-based indexes into the 512 x 512 source
# slices (end exclusive); SLAB indexes the slices sorted from feet to head.
CROP_ROWS = (56, 448)
CROP_COLS = (0, 512)
SLAB = (6, 47)
FACTOR = 2

AIR_HU = -1024
# Columns of IDC's series index that --idc-record leaves out (kept out of SOURCES.json).
PERSONAL_FIELDS = ("PatientID", "PatientAge", "PatientSex", "StudyDate", "SeriesDate")
DESCRIP = "CT chest, IDC Lung-PET-CT-Dx, CC BY 4.0, modified"
S3_NS = "{http://s3.amazonaws.com/doc/2006-03-01/}"


def sha256(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def http_get(url: str, data: bytes | None = None) -> bytes:
    headers = {"User-Agent": "build-real-example-ct"}
    if data is not None:
        headers["Content-Type"] = "application/json"
    with urllib.request.urlopen(urllib.request.Request(url, data=data, headers=headers), timeout=120) as r:
        return r.read()


def list_series_files() -> list[tuple[str, str]]:
    """(file name, MD5) of every DICOM file of the series in IDC's public bucket."""
    root = ET.fromstring(http_get(f"{BUCKET_URL}?list-type=2&prefix={CRDC_SERIES_UUID}/"))
    if root.findtext(S3_NS + "IsTruncated") != "false":
        raise SystemExit("The bucket listing is truncated; this script expects one page.")
    out = []
    for c in root.iter(S3_NS + "Contents"):
        key = c.findtext(S3_NS + "Key") or ""
        name = key.removeprefix(CRDC_SERIES_UUID + "/")
        # Names come from the network: accept only "<uuid>.dcm", nothing with a path in it.
        if not name.endswith(".dcm") or not name[:-4].replace("-", "").isalnum():
            raise SystemExit(f"Unexpected object name in the bucket: {key!r}")
        out.append((name, (c.findtext(S3_NS + "ETag") or "").strip('"')))
    if len(out) != INSTANCE_COUNT:
        raise SystemExit(f"Expected {INSTANCE_COUNT} files, the bucket lists {len(out)}. Has IDC revised the series?")
    return sorted(out)


def download(cache: Path) -> list[Path]:
    """Download the series into `cache` (reusing files already there) and return the paths."""
    cache.mkdir(parents=True, exist_ok=True)
    if ROOT in cache.resolve().parents or cache.resolve() == ROOT:
        raise SystemExit("Keep the DICOM cache outside the repository: no DICOM file may be committed.")
    paths = []
    for name, md5 in list_series_files():
        p = cache / name
        if not p.is_file() or hashlib.md5(p.read_bytes()).hexdigest() != md5:
            body = http_get(BUCKET_URL + CRDC_SERIES_UUID + "/" + name)
            if hashlib.md5(body).hexdigest() != md5:
                raise SystemExit(f"{name}: the download does not match the bucket's MD5.")
            p.write_bytes(body)
        paths.append(p)
    return paths


def load_series(paths: list[Path]) -> tuple[np.ndarray, dict]:
    """The series as Hounsfield units, shape (slices, rows, columns), feet to head, with its geometry."""
    import pydicom  # imported here so --help and --idc-record work without it

    slices = [pydicom.dcmread(p) for p in paths]
    for ds in slices:
        if ds.SeriesInstanceUID != SERIES_INSTANCE_UID or ds.Modality != "CT":
            raise SystemExit("A downloaded file is not part of the named CT series.")
    first = slices[0]
    iop = [float(v) for v in first.ImageOrientationPatient]
    if iop != [1.0, 0.0, 0.0, 0.0, 1.0, 0.0]:
        raise SystemExit(f"Expected plain axial slices (1,0,0,0,1,0), found {iop}.")
    row_mm, col_mm = (float(v) for v in first.PixelSpacing)  # between rows, between columns
    for ds in slices:
        same = (
            [float(v) for v in ds.ImageOrientationPatient] == iop
            and [float(v) for v in ds.PixelSpacing] == [row_mm, col_mm]
            and (ds.Rows, ds.Columns) == (first.Rows, first.Columns)
            and [float(v) for v in ds.ImagePositionPatient[:2]] == [float(v) for v in first.ImagePositionPatient[:2]]
        )
        if not same:
            raise SystemExit("The slices do not share one grid.")
    slices.sort(key=lambda ds: float(ds.ImagePositionPatient[2]))
    z = [float(ds.ImagePositionPatient[2]) for ds in slices]
    steps = sorted({round(b - a, 4) for a, b in zip(z, z[1:])})
    if len(steps) != 1 or steps[0] <= 0:
        raise SystemExit(f"The slices are not evenly spaced: {steps}.")

    hu = np.empty((len(slices), first.Rows, first.Columns), dtype=np.int32)
    for k, ds in enumerate(slices):
        slope, intercept = float(ds.RescaleSlope), float(ds.RescaleIntercept)
        if slope != 1.0 or intercept != int(intercept):
            raise SystemExit("Expected an integer rescale to Hounsfield units.")
        hu[k] = ds.pixel_array.astype(np.int32) + int(intercept)

    digest = hashlib.sha256()
    for p in sorted(paths):
        digest.update(hashlib.sha256(p.read_bytes()).digest())
    geometry = {
        "ImageOrientationPatient": iop,
        "PixelSpacing": [row_mm, col_mm],
        "Rows": int(first.Rows),
        "Columns": int(first.Columns),
        "slices": len(slices),
        "ImagePositionPatient_first": [float(v) for v in slices[0].ImagePositionPatient],
        "ImagePositionPatient_last": [float(v) for v in slices[-1].ImagePositionPatient],
        "slice_spacing_mm": steps[0],
        "SliceThickness": float(first.SliceThickness),
        "RescaleSlope": 1,
        "RescaleIntercept": int(float(first.RescaleIntercept)),
        "PatientPosition": str(first.PatientPosition),
        "FrameOfReferenceUID": str(first.FrameOfReferenceUID),
        # What the archive's de-identification left in the headers about itself.
        "PatientIdentityRemoved": str(first.get("PatientIdentityRemoved", "")),
        "DeidentificationMethod": str(first.get("DeidentificationMethod", "")),
        "BurnedInAnnotation": str(first.get("BurnedInAnnotation", "")),
        "files_sha256": digest.hexdigest(),
    }
    return hu, geometry


def derive(hu: np.ndarray, g: dict) -> tuple[np.ndarray, list[list[float]]]:
    """Pad to air, crop, take the slab, average in-plane blocks. Returns int16 (slices, rows, columns) and the RAS affine."""
    (r0, r1), (c0, c1), (k0, k1), f = CROP_ROWS, CROP_COLS, SLAB, FACTOR
    if (r1 - r0) % f or (c1 - c0) % f:
        raise SystemExit("The crop must be a multiple of FACTOR.")
    v = np.maximum(hu, AIR_HU)[k0:k1, r0:r1, c0:c1]
    n, rows, cols = v.shape
    total = v.reshape(n, rows // f, f, cols // f, f).sum(axis=(2, 4), dtype=np.int64)
    # Mean of f*f integers, halves rounded up, without floating point.
    mean = np.floor_divide(2 * total + f * f, 2 * f * f)
    if mean.min() < -32768 or mean.max() > 32767:
        raise SystemExit("Hounsfield values do not fit int16.")
    out = mean.astype("<i2")

    row_mm, col_mm = g["PixelSpacing"]
    x0, y0, z0 = g["ImagePositionPatient_first"]
    # Centre of the first output voxel in DICOM patient coordinates (LPS, mm): the
    # middle of its f x f block. Voxel index i runs along columns (to the patient's
    # left), j along rows (to posterior), k along slices (to the head).
    lps = [x0 + (c0 + (f - 1) / 2) * col_mm, y0 + (r0 + (f - 1) / 2) * row_mm, z0 + k0 * g["slice_spacing_mm"]]
    # NIfTI world space is RAS: x and y change sign.
    affine = [
        [-f * col_mm, 0.0, 0.0, -lps[0]],
        [0.0, -f * row_mm, 0.0, -lps[1]],
        [0.0, 0.0, g["slice_spacing_mm"], lps[2]],
        [0.0, 0.0, 0.0, 1.0],
    ]
    return out, affine


def nifti_bytes(vol: np.ndarray, affine: list[list[float]]) -> bytes:
    """An uncompressed NIfTI-1 file: 348-byte header, 4 bytes of padding, int16 voxels with x fastest."""
    if len(DESCRIP) > 79:
        raise SystemExit("descrip is limited to 79 characters.")
    n, rows, cols = vol.shape
    h = bytearray(352)
    struct.pack_into("<i", h, 0, 348)  # sizeof_hdr
    struct.pack_into("<8h", h, 40, 3, cols, rows, n, 1, 1, 1, 1)  # dim
    struct.pack_into("<hh", h, 70, 4, 16)  # datatype int16, bitpix
    # pixdim[0] is qfac (+1); the voxel sizes follow.
    struct.pack_into("<8f", h, 76, 1.0, -affine[0][0], -affine[1][1], affine[2][2], 0.0, 0.0, 0.0, 0.0)
    struct.pack_into("<f", h, 108, 352.0)  # vox_offset
    struct.pack_into("<ff", h, 112, 1.0, 0.0)  # scl_slope, scl_inter: values are Hounsfield units as stored
    h[123] = 2  # xyzt_units: millimetres
    struct.pack_into("<ff", h, 124, 240.0, -160.0)  # cal_max, cal_min: a soft-tissue window
    h[148 : 148 + len(DESCRIP)] = DESCRIP.encode("ascii")  # descrip (80 bytes); db_name, aux_file, intent_name stay empty
    struct.pack_into("<hh", h, 252, 1, 1)  # qform_code, sform_code: scanner space
    # x = -i, y = -j, z = +k is a half turn about z: quaternion (b, c, d) = (0, 0, 1).
    struct.pack_into("<fff", h, 256, 0.0, 0.0, 1.0)
    struct.pack_into("<fff", h, 268, affine[0][3], affine[1][3], affine[2][3])  # qoffset
    for r in range(3):
        struct.pack_into("<4f", h, 280 + 16 * r, *affine[r])  # srow_x, srow_y, srow_z
    h[344:348] = b"n+1\0"
    return bytes(h) + vol.astype("<i2").tobytes(order="C")


def gzip_bytes(raw: bytes) -> bytes:
    buf = io.BytesIO()
    with gzip.GzipFile(filename="", mode="wb", fileobj=buf, compresslevel=9, mtime=0) as f:
        f.write(raw)
    return buf.getvalue()


def png_bytes(img: np.ndarray) -> bytes:
    """An 8-bit greyscale PNG."""
    h, w = img.shape
    rows = b"".join(b"\0" + img[y].tobytes() for y in range(h))

    def chunk(kind: bytes, body: bytes) -> bytes:
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 0, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b"")


def resize_linear(img: np.ndarray, h: int, w: int) -> np.ndarray:
    """Linear interpolation to h x w (for previews only)."""
    ys = np.clip((np.arange(h) + 0.5) * img.shape[0] / h - 0.5, 0, img.shape[0] - 1)
    xs = np.clip((np.arange(w) + 0.5) * img.shape[1] / w - 0.5, 0, img.shape[1] - 1)
    y0 = np.floor(ys).astype(int)
    x0 = np.floor(xs).astype(int)
    y1 = np.minimum(y0 + 1, img.shape[0] - 1)
    x1 = np.minimum(x0 + 1, img.shape[1] - 1)
    ty = (ys - y0)[:, None]
    tx = (xs - x0)[None, :]
    a = img[y0][:, x0] * (1 - tx) + img[y0][:, x1] * tx
    b = img[y1][:, x0] * (1 - tx) + img[y1][:, x1] * tx
    return a * (1 - ty) + b * ty


def write_previews(vol: np.ndarray, affine: list[list[float]], folder: Path) -> None:
    """Axial mid-slice at a soft-tissue and a lung window, and a mid-coronal slice, 1 pixel = 0.5 mm."""
    folder.mkdir(parents=True, exist_ok=True)
    dx, dy, dz = -affine[0][0], -affine[1][1], affine[2][2]
    n, rows, cols = vol.shape

    def window(img: np.ndarray, level: float, width: float) -> np.ndarray:
        return (np.clip((img - (level - width / 2)) / width, 0, 1) * 255).round().astype(np.uint8)

    axial = resize_linear(vol[n // 2].astype(np.float64), round(rows * dy / 0.5), round(cols * dx / 0.5))
    coronal = resize_linear(vol[::-1, rows // 2, :].astype(np.float64), round(n * dz / 0.5), round(cols * dx / 0.5))
    (folder / "chest_ct_axial_soft_tissue.png").write_bytes(png_bytes(window(axial, 40, 400)))
    (folder / "chest_ct_axial_lung.png").write_bytes(png_bytes(window(axial, -600, 1500)))
    (folder / "chest_ct_coronal_soft_tissue.png").write_bytes(png_bytes(window(coronal, 40, 400)))


def idc_record() -> dict:
    """What IDC's own API says about the series, its licence and how to cite it."""

    def post(path: str, body: dict) -> dict:
        return json.loads(http_get(IDC_API + path, json.dumps(body).encode()))

    terms = {"filters": {"terms": {"SeriesInstanceUID": [SERIES_INSTANCE_UID]}}}
    series = post("/sql", {"sql": "SELECT * FROM index WHERE SeriesInstanceUID = ?", "params": [SERIES_INSTANCE_UID], "max_rows": 2})
    # Nothing about the person or the day of the examination is needed to cite the series.
    row = {k: v for k, v in series["rows"][0].items() if k not in PERSONAL_FIELDS}
    collection = json.loads(http_get(f"{IDC_API}/collections/{COLLECTION_ID}"))
    return {
        "idc_version": json.loads(http_get(IDC_API + "/version")),
        "series_index_row": row,
        "series_licenses": post("/licenses", terms)["licenses"],
        "collection": collection,
        "citations_apa": post("/citations", {**terms, "citation_format": "apa"}),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description="Build examples/real/chest_ct.nii.gz from its IDC series.")
    ap.add_argument("--cache", type=Path, help="folder for the downloaded DICOM files (outside the repository)")
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--check", action="store_true", help="compare with SOURCES.json and write nothing")
    ap.add_argument("--previews", type=Path, help="write three PNG previews to this folder")
    ap.add_argument("--idc-record", action="store_true", help="print IDC's records for the series as JSON and stop")
    args = ap.parse_args()

    if args.idc_record:
        json.dump(idc_record(), sys.stdout, indent=2)
        print()
        return

    with tempfile.TemporaryDirectory(prefix="tamias-real-ct-") as tmp:
        paths = download(args.cache or Path(tmp))
        hu, geometry = load_series(paths)
    vol, affine = derive(hu, geometry)
    raw = nifti_bytes(vol, affine)
    packed = gzip_bytes(raw)

    report = {
        "dims": [vol.shape[2], vol.shape[1], vol.shape[0]],
        "spacing_mm": [-affine[0][0], -affine[1][1], affine[2][2]],
        "affine_ras": affine,
        "hu_min": int(vol.min()),
        "hu_max": int(vol.max()),
        "bytes": len(packed),
        "sha256": sha256(packed),
        "sha256_nii": sha256(raw),
        "source_dicom": geometry,
    }
    print(json.dumps(report, indent=2))

    if args.previews:
        write_previews(vol, affine, args.previews)
    if args.check:
        want = next(i for i in json.loads(SOURCES.read_text())["images"] if i["file"] == OUT.name)["derived"]
        if want["sha256_nii"] != report["sha256_nii"]:
            raise SystemExit("The voxels or header differ from the committed file (sha256_nii).")
        if sha256(gzip.decompress(OUT.read_bytes())) != report["sha256_nii"]:
            raise SystemExit(f"{OUT} is not this build.")
        same = "same" if want["sha256"] == report["sha256"] else "different (zlib build), which is fine"
        print(f"OK: same NIfTI bytes as the committed file; .nii.gz bytes {same}.")
        return
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(packed)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
