"""
The DICOM whole-slide test fixtures of every transfer syntax IDC does not
publish slides in, and of a slide with 16-bit samples, made from two real
IDC slides at fixture-build time. Run through

  python3 scripts/build_dicom_wsi_fixture.py [cache-folder] --codecs

It writes tests/fixtures/pathology/dicom-wsi/codecs/ and its codecs.json.

IDC (data version 26) holds slide microscopy only in JPEG baseline, JPEG 2000,
JPEG 2000 lossless and Explicit VR Little Endian, so the other transfer
syntaxes are made here from real pixels with reference encoders:

  he/        a GTEx H&E slide (collection gtex, CC BY 4.0): its JPEG frames at
             tile column 6 and 7 of row 7 of the full-resolution image,
             decoded by Pillow (libjpeg), then the 192 x 192 pixels at the
             top of that strip from x = 144, cut into 2 x 2 frames of
             96 x 96; the image is 180 x 170 pixels, so the right and bottom
             frames are partly outside it. Each file holds the same pixels in
             one transfer syntax:
               JPEG-LS lossless and near-lossless (NEAR 2): DCMTK dcmcjpls (CharLS)
               JPEG lossless, selection value 1 and 6: DCMTK dcmcjpeg
               RLE Lossless: DCMTK dcmcrle
               Deflated Explicit VR Little Endian, Explicit VR Big Endian: DCMTK dcmconv
               High-Throughput JPEG 2000 lossless, lossless RPCL, lossy: imagecodecs (OpenJPH)
               JPEG XL lossless and lossy: imagecodecs (libjxl)
  he-jxl-jpeg/  JPEG XL JPEG recompression: the two original JPEG frames of
             the strip, byte for byte, recompressed by cjxl (libjxl), 240 x 240
             tiles, 480 x 240 pixels.
  fl16/      an HTAN-OHSU multiplexed immunofluorescence slide (collection
             htan_ohsu, CC BY 4.0): one pyramid level of one channel,
             265 x 175 pixels, 16 bits per sample, its uncompressed pixel data
             byte for byte, and the same samples in JPEG-LS, JPEG lossless,
             RLE, Explicit VR Big Endian, JPEG 2000 lossless and High-Throughput JPEG
             2000 lossless.

codecs.json gives, for each file, what a reference decoder makes of it: the
SHA-256 of the samples of each frame for the lossless files (they must equal
the source), and for the lossy ones the mean of each frame and the largest
difference from the source, so a test can hold TAMIAS's decoder to the same.

The headers keep what a whole-slide reader needs, as for the other fixtures;
Patient Name, Patient ID, Accession Number and Container Identifier hold the
test markers.
"""
import hashlib
import io
import json
import shutil
import subprocess
import tempfile
from pathlib import Path

import imagecodecs
import numpy as np
import pydicom
from pydicom.dataset import Dataset, FileMetaDataset
from pydicom.encaps import encapsulate, generate_frames
from pydicom._uid_dict import UID_dictionary
from pydicom.uid import UID
import copy
from PIL import Image

OUT = Path("tests/fixtures/pathology/dicom-wsi/codecs")

# JPEG XL is newer than pydicom 3.0's UID dictionary; without an entry it
# would not write the pixel data encapsulated.
_JXL = {
    "1.2.840.10008.1.2.4.110": ("JPEG XL Lossless", "JPEGXLLossless"),
    "1.2.840.10008.1.2.4.111": ("JPEG XL JPEG Recompression", "JPEGXLJPEGRecompression"),
    "1.2.840.10008.1.2.4.112": ("JPEG XL", "JPEGXL"),
}
for _uid, (_name, _kw) in _JXL.items():
    UID_dictionary.setdefault(_uid, (_name, "Transfer Syntax", "", "", _kw))
EXPLICIT_LE = "1.2.840.10008.1.2.1"
TILE = 96
GRID = (2, 2)
MATRIX = (180, 170)  # columns, rows


def need(tool: str) -> str:
    path = shutil.which(tool)
    if not path:
        raise SystemExit(f"{tool} is needed (DCMTK: apt install dcmtk; cjxl: apt install libjxl-tools)")
    return path


def sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def header(src: pydicom.Dataset, keep: list, sentinels: dict, uid_from, tag: str, nc: int, nr: int, tw: int, th: int, columns: int, rows: int) -> Dataset:
    ds = Dataset()
    for kw in keep:
        if kw in src:
            setattr(ds, kw, copy.deepcopy(src.data_element(kw).value))
    for kw, v in sentinels.items():
        setattr(ds, kw, v)
    # The ICC profile (140 KB in the GTEx slide) is left out to keep the files
    # small; the other fixtures test it.
    for path in ds.get("OpticalPathSequence", []):
        if "ICCProfile" in path:
            del path.ICCProfile
    ds.SOPInstanceUID = uid_from(src.SOPInstanceUID, tag)
    ds.SeriesInstanceUID = uid_from(src.SeriesInstanceUID, "tamias-fixture", tag)
    ds.StudyInstanceUID = uid_from(src.StudyInstanceUID, "tamias-fixture")
    ds.FrameOfReferenceUID = uid_from(src.FrameOfReferenceUID, "tamias-fixture")
    ds.SeriesDescription = "TAMIAS test fixture"
    ds.Columns = tw
    ds.Rows = th
    ds.TotalPixelMatrixColumns = columns
    ds.TotalPixelMatrixRows = rows
    ds.NumberOfFrames = nc * nr
    ds.DimensionOrganizationType = "TILED_FULL"
    return ds


def save(ds: Dataset, src: pydicom.Dataset, ts: str, path: Path) -> None:
    meta = FileMetaDataset()
    meta.MediaStorageSOPClassUID = src.SOPClassUID
    meta.MediaStorageSOPInstanceUID = ds.SOPInstanceUID
    meta.TransferSyntaxUID = UID(ts)
    meta.ImplementationClassUID = UID("2.25.302587063421883119263306014812425128049")
    ds.file_meta = meta
    ds.preamble = b"\0" * 128
    path.parent.mkdir(parents=True, exist_ok=True)
    ds.save_as(path, enforce_file_format=True)


def native(ds: Dataset, frames: list, bits: int) -> None:
    ds.PixelData = b"".join(f.astype("<u2" if bits == 16 else "u1").tobytes() for f in frames)
    ds["PixelData"].VR = "OW" if bits == 16 else "OB"


def encapsulated(ds: Dataset, frames: list) -> None:
    ds.PixelData = encapsulate(frames, has_bot=False)
    ds["PixelData"].VR = "OB"


def dcmtk(tool: str, args: list, src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([need(tool), *args, str(src), str(dst)], check=True, capture_output=True)


def frames_of(path: Path) -> list:
    """Each frame's samples as a reference decoder (pydicom's handlers,
    imagecodecs, DCMTK) gives them: decoded with DCMTK to Explicit VR Little
    Endian first when pydicom cannot read the syntax itself."""
    ds = pydicom.dcmread(path)
    ts = str(ds.file_meta.TransferSyntaxUID)
    n = int(ds.NumberOfFrames)
    
    th, tw, c = int(ds.Rows), int(ds.Columns), int(ds.SamplesPerPixel)
    bits = int(ds.BitsAllocated)
    dtype = "<u2" if bits == 16 else "u1"
    if ts == "1.2.840.10008.1.2.4.203":
        # OpenJPH's decoder wraps samples that overshoot after a lossy
        # transform (255 + 1 becomes 0); OpenJPEG's clips them, as the
        # standard asks, so it is the reference for the lossy file.
        return [np.asarray(imagecodecs.jpeg2k_decode(f)).reshape(th, tw, c) for f in generate_frames(ds.PixelData, number_of_frames=n)]
    if ts in ("1.2.840.10008.1.2.4.201", "1.2.840.10008.1.2.4.202"):
        return [np.asarray(imagecodecs.htj2k_decode(f)).reshape(th, tw, c) for f in generate_frames(ds.PixelData, number_of_frames=n)]
    if ts in ("1.2.840.10008.1.2.4.110", "1.2.840.10008.1.2.4.111", "1.2.840.10008.1.2.4.112"):
        return [np.asarray(imagecodecs.jpegxl_decode(f)).reshape(th, tw, c) for f in generate_frames(ds.PixelData, number_of_frames=n)]
    if ts == "1.2.840.10008.1.2.4.90":
        return [np.asarray(imagecodecs.jpeg2k_decode(f)).reshape(th, tw, c) for f in generate_frames(ds.PixelData, number_of_frames=n)]
    with tempfile.TemporaryDirectory() as tmp:
        plain = Path(tmp) / "plain.dcm"
        decoder = {
            "1.2.840.10008.1.2.4.80": "dcmdjpls",
            "1.2.840.10008.1.2.4.81": "dcmdjpls",
            "1.2.840.10008.1.2.4.57": "dcmdjpeg",
            "1.2.840.10008.1.2.4.70": "dcmdjpeg",
            "1.2.840.10008.1.2.5": "dcmdrle",
        }.get(ts, "dcmconv")
        subprocess.run([need(decoder), "+te", str(path), str(plain)], check=True, capture_output=True)
        d = pydicom.dcmread(plain)
        if str(d.PhotometricInterpretation) != str(ds.PhotometricInterpretation) and ts != "1.2.840.10008.1.2.5":
            raise SystemExit(f"{path}: the reference decoder changed the photometric interpretation")
        raw = np.frombuffer(d.PixelData, dtype=dtype)[: n * th * tw * c]
        planar = int(d.get("PlanarConfiguration", 0)) == 1 and c == 3
        out = []
        for k in range(n):
            f = raw[k * th * tw * c : (k + 1) * th * tw * c]
            out.append(f.reshape(c, th, tw).transpose(1, 2, 0) if planar else f.reshape(th, tw, c))
        return out


def record(path: Path, source: str, lossless: bool, expected: list, how: str) -> dict:
    ds = pydicom.dcmread(path)
    got = frames_of(path)
    data = path.read_bytes()
    r = {
        "file": str(path.relative_to(OUT)),
        "source": source,
        "transfer_syntax": str(ds.file_meta.TransferSyntaxUID),
        "encoded_by": how,
        "tile": [int(ds.Columns), int(ds.Rows)],
        "size": [int(ds.TotalPixelMatrixColumns), int(ds.TotalPixelMatrixRows)],
        "frames": int(ds.NumberOfFrames),
        "samples": int(ds.SamplesPerPixel),
        "bits": int(ds.BitsStored),
        "photometric": str(ds.PhotometricInterpretation),
        "lossless": lossless,
        "bytes": len(data),
        "sha256": sha(data),
        "source_frames_sha256": [sha(np.ascontiguousarray(e).astype("<u2" if e.dtype != np.uint8 else "u1").tobytes()) for e in expected],
        "source_frame_mean": [[round(float(v), 3) for v in e.reshape(-1, e.shape[-1]).mean(axis=0)] for e in expected],
        "reference_frame_mean": [[round(float(v), 3) for v in g.reshape(-1, g.shape[-1]).mean(axis=0)] for g in got],
        "reference_max_abs_diff": max(int(np.abs(g.astype(np.int32) - e.astype(np.int32)).max()) for g, e in zip(got, expected)),
    }
    if lossless and r["reference_max_abs_diff"] != 0:
        raise SystemExit(f"{path}: the reference decoder does not give the source back")
    print(f"{r['file']}: {r['bytes']} bytes, {r['transfer_syntax']}, max diff {r['reference_max_abs_diff']}")
    return r


def build(cache: Path, fetch, sources: dict, uid_from, sentinels: dict, keep: list) -> None:
    for t in ("dcmcjpls", "dcmcjpeg", "dcmcrle", "dcmconv", "dcmdjpls", "dcmdjpeg", "dcmdrle", "cjxl"):
        need(t)
    if OUT.exists():
        shutil.rmtree(OUT)
    records = []

    # ── H&E, 8-bit RGB ──
    gtex = pydicom.dcmread(fetch(cache, "gtex-l0"))
    cols = -(-int(gtex.TotalPixelMatrixColumns) // 240)
    all_frames = list(generate_frames(gtex.PixelData, number_of_frames=int(gtex.NumberOfFrames)))
    jpegs = [all_frames[7 * cols + 6], all_frames[7 * cols + 7]]
    strip = np.concatenate([np.asarray(Image.open(io.BytesIO(j)).convert("RGB")) for j in jpegs], axis=1)
    region = np.ascontiguousarray(strip[0 : GRID[1] * TILE, 144 : 144 + GRID[0] * TILE])
    he = [np.ascontiguousarray(region[r * TILE : (r + 1) * TILE, c * TILE : (c + 1) * TILE]) for r in range(GRID[1]) for c in range(GRID[0])]

    def he_header(tag: str, photometric: str = "RGB") -> Dataset:
        ds = header(gtex, keep, sentinels, uid_from, tag, GRID[0], GRID[1], TILE, TILE, *MATRIX)
        ds.PhotometricInterpretation = photometric
        ds.PlanarConfiguration = 0
        ds.SamplesPerPixel = 3
        ds.BitsAllocated = ds.BitsStored = 8
        ds.HighBit = 7
        ds.PixelRepresentation = 0
        for kw in ("LossyImageCompression", "LossyImageCompressionRatio", "LossyImageCompressionMethod"):
            if kw in ds:
                delattr(ds, kw)
        # The pixels were JPEG-compressed by the scanner before.
        ds.LossyImageCompression = "01"
        return ds

    with tempfile.TemporaryDirectory() as tmp:
        for name, tool, args, lossless in [
            ("jpeg-ls.dcm", "dcmcjpls", ["+el"], True),
            ("jpeg-ls-near.dcm", "dcmcjpls", ["+en", "+md", "2", "+un"], False),
            ("jpeg-lossless-sv1.dcm", "dcmcjpeg", ["+e1"], True),
            ("jpeg-lossless-sv6.dcm", "dcmcjpeg", ["+el", "+sv", "6"], True),
            ("rle.dcm", "dcmcrle", [], True),
            ("deflated.dcm", "dcmconv", ["+td"], True),
            ("big-endian.dcm", "dcmconv", ["+tb"], True),
        ]:
            # Its own UIDs: an uncompressed file for each, then the encoder.
            plain = Path(tmp) / name
            ds = he_header(f"he/{name}")
            native(ds, he, 8)
            save(ds, gtex, EXPLICIT_LE, plain)
            dcmtk(tool, args, plain, OUT / "he" / name)
            records.append(record(OUT / "he" / name, "gtex", lossless, he, f"DCMTK {tool} {' '.join(args)}".strip()))

    for name, ts, photometric, encode, lossless, how in [
        ("htj2k.dcm", "1.2.840.10008.1.2.4.201", "YBR_RCT", lambda f: imagecodecs.htj2k_encode(f, reversible=True), True, "imagecodecs htj2k_encode (OpenJPH), reversible"),
        ("htj2k-rpcl.dcm", "1.2.840.10008.1.2.4.202", "YBR_RCT", lambda f: imagecodecs.htj2k_encode(f, reversible=True, prog_order="RPCL", tlm=True), True, "imagecodecs htj2k_encode (OpenJPH), reversible, RPCL, TLM"),
        ("htj2k-lossy.dcm", "1.2.840.10008.1.2.4.203", "YBR_ICT", lambda f: imagecodecs.htj2k_encode(f, level=90), False, "imagecodecs htj2k_encode (OpenJPH), quality 90"),
        ("jpeg-xl.dcm", "1.2.840.10008.1.2.4.110", "RGB", lambda f: imagecodecs.jpegxl_encode(f, lossless=True, effort=7), True, "imagecodecs jpegxl_encode (libjxl), lossless"),
        ("jpeg-xl-lossy.dcm", "1.2.840.10008.1.2.4.112", "RGB", lambda f: imagecodecs.jpegxl_encode(f, distance=1.0, effort=7), False, "imagecodecs jpegxl_encode (libjxl), distance 1.0"),
    ]:
        ds = he_header(f"he/{name}", photometric)
        encapsulated(ds, [encode(f) for f in he])
        save(ds, gtex, ts, OUT / "he" / name)
        records.append(record(OUT / "he" / name, "gtex", lossless, he, how))

    # JPEG XL recompression of the original JPEG frames.
    with tempfile.TemporaryDirectory() as tmp:
        recompressed = []
        for i, j in enumerate(jpegs):
            src, dst = Path(tmp) / f"{i}.jpg", Path(tmp) / f"{i}.jxl"
            src.write_bytes(j)
            subprocess.run([need("cjxl"), str(src), str(dst), "--lossless_jpeg=1", "--quiet"], check=True, capture_output=True)
            recompressed.append(dst.read_bytes())
    ds = header(gtex, keep, sentinels, uid_from, "he-jxl-jpeg", 2, 1, 240, 240, 480, 240)
    encapsulated(ds, recompressed)
    path = OUT / "he-jxl-jpeg" / "jpeg-xl-jpeg.dcm"
    save(ds, gtex, "1.2.840.10008.1.2.4.111", path)
    pillow = [np.asarray(Image.open(io.BytesIO(j)).convert("RGB")) for j in jpegs]
    records.append(record(path, "gtex", False, pillow, "cjxl (libjxl) --lossless_jpeg=1 of the original JPEG frames; compared with Pillow's decoding of them"))

    # ── fluorescence, 16-bit greyscale ──
    htan = pydicom.dcmread(fetch(cache, "htan"))
    if int(htan.BitsAllocated) != 16 or int(htan.SamplesPerPixel) != 1 or int(htan.NumberOfFrames) != 1:
        raise SystemExit("htan: not the one-frame 16-bit greyscale level recorded")
    th, tw = int(htan.Rows), int(htan.Columns)
    fl = [np.frombuffer(htan.PixelData, dtype="<u2")[: th * tw].reshape(th, tw, 1).copy()]

    def fl_header(tag: str) -> Dataset:
        ds = header(htan, keep, sentinels, uid_from, tag, 1, 1, tw, th, int(htan.TotalPixelMatrixColumns), int(htan.TotalPixelMatrixRows))
        return ds

    def fl_plain(tag: str, path: Path) -> None:
        ds = fl_header(tag)
        # The source's own pixel data, byte for byte.
        ds.PixelData = htan.PixelData
        ds["PixelData"].VR = "OW"
        save(ds, htan, EXPLICIT_LE, path)

    fl_plain("fl16/uncompressed.dcm", OUT / "fl16" / "uncompressed.dcm")
    records.append(record(OUT / "fl16" / "uncompressed.dcm", "htan", True, fl, "the source's pixel data, unchanged"))
    with tempfile.TemporaryDirectory() as tmp:
        for name, tool, args in [
            ("jpeg-ls.dcm", "dcmcjpls", ["+el"]),
            ("jpeg-lossless-sv1.dcm", "dcmcjpeg", ["+e1"]),
            ("rle.dcm", "dcmcrle", []),
            ("big-endian.dcm", "dcmconv", ["+tb"]),
        ]:
            plain = Path(tmp) / name
            fl_plain(f"fl16/{name}", plain)
            dcmtk(tool, args, plain, OUT / "fl16" / name)
            records.append(record(OUT / "fl16" / name, "htan", True, fl, f"DCMTK {tool} {' '.join(args)}".strip()))
    for name, ts, encode, how in [
        ("jpeg2000-lossless.dcm", "1.2.840.10008.1.2.4.90", lambda f: imagecodecs.jpeg2k_encode(f[..., 0], level=0, codecformat="J2K", reversible=True), "imagecodecs jpeg2k_encode (OpenJPEG), reversible"),
        ("htj2k.dcm", "1.2.840.10008.1.2.4.201", lambda f: imagecodecs.htj2k_encode(f[..., 0], reversible=True), "imagecodecs htj2k_encode (OpenJPH), reversible"),
    ]:
        ds = fl_header(f"fl16/{name}")
        encapsulated(ds, [encode(f) for f in fl])
        save(ds, htan, ts, OUT / "fl16" / name)
        records.append(record(OUT / "fl16" / name, "htan", True, fl, how))

    total = sum(r["bytes"] for r in records)
    print(f"{len(records)} files, {total} bytes")
    if total > 2 * 1024 * 1024:
        raise SystemExit("the codec fixtures are over 2 MB together")
    (OUT / "codecs.json").write_text(
        json.dumps({"schema": "tamias.dicom-wsi-codec-fixtures.v1", "fixtures": records}, indent=1) + "\n"
    )
    # The record of every file in SOURCES.json (the sources themselves are
    # described there by hand).
    sources_path = OUT.parent / "SOURCES.json"
    sources = json.loads(sources_path.read_text())
    sources["codec_files"] = [
        {k: r[k] for k in ("source", "transfer_syntax", "encoded_by", "sha256")} | {"file": f"codecs/{r['file']}"}
        for r in records
    ]
    sources_path.write_text(json.dumps(sources, indent=1) + "\n")
