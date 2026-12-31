# TAMIAS: Pathology mode

Whole-slide image viewing, tile-based ONNX inference and Segment Anything
(SAM) for non-DICOM slides, in the browser and without upload. Research use
only; not for diagnostic use.

Open it with **Review** in the rail, then **Pathology** in the breadcrumb
switch at the top (or Alt+Shift+2). The left panel has the same four steps as
Radiology: **Open** (a local slide or an example, and the display window),
**Run** (model and inference), **Segment** (SAM) and **Export**. Pan, Measure,
Brush and Eraser are in the floating toolbar over the slide; slide and model
information is under **Details** in the top bar. A slide that cannot be opened is
said under the button that was used, once, with the file name once; the longer
explanation is behind **Supported formats** or **What to try**. Links: `#/review/pathology/open`, `…/run`, `…/segment`,
`…/export`; the old `#/pathology` still works.

DICOM whole-slide images open here, from the files or the folder of one
series, in JPEG, JPEG-LS, JPEG 2000, High-Throughput JPEG 2000, JPEG XL, RLE
or uncompressed, with up to 16 bits per sample (see
[DICOM whole-slide images](#dicom-whole-slide-images)). Radiology does not
show them: no microscopy viewer is set up in it. Other DICOM files chosen here
are sent to Radiology by name. This view uses OpenSeadragon for every format
it opens.

## What works

| Capability | Notes |
|---|---|
| Pyramidal viewer (pan, zoom, fit, slide pixels, reset) | OpenSeadragon with an in-memory tile bridge; no tile ever touches the network |
| OME-TIFF, pyramidal TIFF, Aperio SVS, Hamamatsu NDPI | Pyramids as a top-level IFD chain or as SubIFDs (OME-TIFF 6); 2× and 4× level steps |
| Leica SCN, 3DHISTECH MRXS, Zeiss CZI | Read natively; limits per format are in the table under [Opening your own slides](#opening-your-own-slides) |
| JPEG 2000 | Aperio SVS tiles (compression 33003, 33005) and other JPEG 2000 TIFFs; stand-alone `.jp2` / `.j2k` images |
| PNG and JPEG | Single level |
| Scan resolution (µm/px) | Read from OME-XML, the Aperio description or the TIFF resolution tags; otherwise from a sidecar or entered by hand |
| Cursor readout | Level-0 pixel and µm position |
| Scale bar and zoom | A scale bar of a round length, and the zoom in µm per screen pixel with presets from 16 to 0.25 µm |
| Ruler | Drag with **Measure**; the line and its length stay until the next measurement, **Reset** or a new slide |
| Brush and eraser | Six labels, named by you, radius 1 to 256 px, 16-step undo, **Clear all** |
| Compare | Two panes side by side, this slide twice (one tile loader) or another slide, moving together in µm, with a switch to move one alone and its own layers |
| Layers | Reference, Product 1 to 3, Model result, Reviewer (the brush) and SAM, each with show or hide and opacity |
| Marks | Count cells (Counted, Negative, Excluded), rectangle, ellipse, polygon, freehand and fixed-area counting regions with µm² area and perimeter, coded notes, undo and redo, QuPath-style GeoJSON out and in |
| Tile inference | Segmentation, classification, heatmap and detection models, on the whole slide or on the visible area |
| SAM | SAM 2.1 Tiny, SAM 2.1 Base+, MedSAM, SAM 3, custom URLs or local files; region, point and box prompts |
| Export | Overlay PNG, label-mask PNG, result JSON, brush mask, SAM mask, current view PNG |
| Audit log | Inference and SAM runs are recorded locally with the model SHA-256 |

## Quick start with the example kit

1. Click **Open the example** in the empty viewer (or **Open › Examples › Open**; the palette has
   "Open the example tissue slide"). The slide and its model open together. The kit comes with
   the app (nothing is downloaded): a 2560 × 1024 px region of a real H&E slide, a whole section
   of colon tissue at 4 µm/px (from its sidecar), and a 457-byte tissue-mask model. The
   slide is from the CPTAC-COAD collection of the public archive IDC, CC BY 4.0; the row shows the
   source, the licence and the credit line, and
   [examples/pathology/README.md](../examples/pathology/README.md) says how the file was derived.
2. The row's next step is **Run on whole slide**, with focus on it. Pixels clearly darker than
   bare glass are painted green: the tissue section. The model is a pipeline check, not a tissue
   detector.
3. The **Export** step opens with the result.

## Opening your own slides

In the **Open** step, click **Open slide** or drop a file on the Slide section. The format is
detected from the file content, so the extension does not matter. An MRXS
slide is several files; use **Open folder** or drop the folder (see
[MRXS](#3dhistech-mrxs)).

| Format | How it is read | Resolution source |
|---|---|---|
| OME-TIFF (`.ome.tif`) | geotiff.js; levels from the IFD chain or SubIFDs; little- or big-endian | OME-XML `PhysicalSizeX/Y` (converted from mm or nm when given) |
| Pyramidal TIFF (`.tif`) | as OME-TIFF | `XResolution`/`YResolution` with `ResolutionUnit` cm or inch |
| Aperio SVS (`.svs`) | TIFF path; the label and macro images are skipped by their tags (description, `NewSubfileType`), and any image that is not a whole-number downsample of the base is never a zoom level; JPEG or JPEG 2000 tiles | `MPP = …` in `ImageDescription` |
| Hamamatsu NDPI (`.ndpi`) | TIFF path, files under 4 GB; YCbCr converted to RGB; the macro and map pages (`SourceLens` -1, -2) are skipped | resolution tags |
| Ventana BIF (`.bif`) | TIFF path; levels "level=N mag=M"; the camera tiles of level 0 placed by its stitching XML (see [Ventana BIF](#ventana-bif)), the lower levels by the same joints; the label and probability images are skipped | `ScanRes` of the `iScan` XML |
| Leica SCN (`.scn`) | TIFF path; the XML description picks the pyramid of the first brightfield image; the macro (overview) image is skipped | `<pixels>` sizes against the image's physical size in the XML |
| 3DHISTECH MRXS (`.mrxs` and its folder) | `Slidedat.ini`, `Index.dat` and `Data*.dat`; JPEG, PNG, BMP and JPEG XR camera images placed by the stored camera positions | `MICROMETER_PER_PIXEL_X/Y` in `Slidedat.ini` |
| Zeiss CZI (`.czi`) | subblock directory; uncompressed, JPEG, JPEG XR and Zstandard subblocks; pyramid subblocks as zoom levels | `Scaling` in the XML metadata |
| OME-Zarr (a `.zarr` folder) | OME-NGFF 0.4 (Zarr v2) and 0.5 (Zarr v3) with zarrita; the datasets of the first multiscale as the levels; Blosc (LZ4, Zstandard, zlib), Zstandard, LZ4, gzip and zlib chunks | the dataset's `scale` transformation on the x and y axes, with their unit (micrometer, nanometer, millimeter) |
| DICOM whole-slide image (`.dcm`, one file per level) | headers with dcmjs; the VOLUME images of one series as the levels; JPEG baseline, JPEG 2000 and uncompressed frames | `PixelSpacing` in the shared functional groups (`PixelMeasuresSequence`), mm converted to µm |
| JPEG 2000 (`.jp2`, `.j2k`) | OpenJPEG (WebAssembly); the wavelet levels serve as the pyramid; up to 64 megapixels each level is decoded whole, larger images tile by tile (the codestream's own tiles) | `res` box of a `.jp2`, else sidecar or manual entry |
| PNG, JPEG | decoded once with `createImageBitmap` | sidecar or manual entry |

TIFF compression: none, JPEG, LZW, Deflate, PackBits, LERC, Zstandard and
WebP. JPEG tiles that leave out their Huffman tables get the standard JPEG
tables, as libjpeg does. Colour: RGB and greyscale are shown as stored;
YCbCr (NDPI), MinIsWhite, palette, CMYK and CIELab are converted to RGB.

A slide file is held in browser memory while it is open. If a file cannot be
opened, the error says why and the current slide stays on screen.

- Other TIFF-family failures include a conversion recipe for the vendor
  format (`bioformats2raw input.svs out.zarr && raw2ometiff out.zarr
  out.ome.tif`, or QuPath). For an OME-TIFF the error suggests re-exporting
  it instead.

### Support by format

What each format does today, and what it does not. Every format below was
checked with small synthetic files written by the tests (unit tests, and
in Chromium by `e2e/pathology.spec.ts`); none was checked against a real
scanner file of that format yet. The opt-in real-slide suite runs against
real files when they are present:

```sh
E2E_WSI_DIR=/path/to/slides npx playwright test e2e/pathology.spec.ts -g "real slides"
```

It opens the OpenSlide test slides it knows by name (including
`CMU-1-JP2K-33005.svs` and `Leica-1.scn`), every `.czi` file in the folder,
and every `.mrxs` file whose data folder sits next to it. More are checked
by name when present: the 3-channel fluorescence MRXS `3-channel_jpg80.mrxs`
with its folder (Zenodo record 10966338, CC BY 4.0), which must list its three
filters; the IDC DICOM instance `c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm` the
example slide is cut from (CPTAC-COAD, CC BY 4.0), which must open as DICOM at
its own 4.0016 µm/px; and the folders of two whole IDC DICOM series
(`d77f85fb-…`, CPTAC-COAD, and `0dd042f4-…`, GTEx, both CC BY 4.0). None of
these files is committed.

| Format | Opens | Not supported (the error says so) |
|---|---|---|
| JPEG 2000 in TIFF / SVS | Aperio 33003 (YCbCr) and 33005 (RGB), and TIFF compression 34712; 8- to 16-bit, 1, 3 or 4 components | subsampled components, signed samples, more than 16 bits |
| Stand-alone JPEG 2000 | `.jp2`, `.j2k`, `.j2c`; sYCC converted to RGB; over 64 megapixels, decoded tile by tile from the codestream's tiles, each at the zoom level needed (levels of 16 megapixels or less whole) | images over 64 megapixels stored as a single tile, or in tiles over 64 megapixels, or with all packet headers in the main header (PPM): convert with `vips tiffsave … --tile --pyramid` |
| Leica SCN | the first brightfield image of the collection, its pyramid and pixel size | fluorescence images, and any further tissue regions of the slide (only one is shown) |
| 3DHISTECH MRXS | JPEG, PNG, BMP and JPEG XR camera images, all zoom levels, camera positions, slides with empty areas | other image formats (the JPEG XR format name, `JPEGXR` or `JXR`, is not confirmed on a real slide), a slide whose `Data*.dat` files are missing; label and macro images are not shown; the filters of a fluorescence slide are not shown one by one ([Channels and focal planes](#channels-and-focal-planes)) |
| Zeiss CZI | uncompressed, JPEG, JPEG XR (the usual Zeiss scanner setting) and Zstandard subblocks; Gray8, Gray16, Bgr24, Bgr48, Bgra32; all scenes and mosaic tiles; pyramid subblocks | LZW (no reference decoder or sample file to check one against), floating-point and complex pixels, CZI split over several files; without a pyramid, slides over 256 megapixels |
| OME-Zarr | a local folder: NGFF 0.4 and 0.5, x and y with c, z and t; three 8-bit channels as one colour image, otherwise the first channel through the display window; checked against files written by ome-zarr-py | remote stores (http), BloscLZ, Snappy and bit-shuffled Blosc chunks (the error names them), a z or t other than the first, labels and plates |
| DICOM whole-slide image | JPEG baseline and extended, JPEG lossless (any predictor), JPEG-LS lossless and near-lossless, JPEG 2000 (also 4:2:2 YCbCr), High-Throughput JPEG 2000 (lossless, lossless RPCL, lossy), JPEG XL (lossless, JPEG recompression, lossy), RLE Lossless, uncompressed (Implicit and Explicit VR Little Endian, Deflated Explicit VR Little Endian, Explicit VR Big Endian); TILED_FULL and TILED_SPARSE; greyscale and colour, 8 to 16 bits per sample through the display window; checked with real IDC slides, not only synthetic files ([DICOM whole-slide images](#dicom-whole-slide-images)) | signed samples above 8 bits, more than 16 bits, 12-bit JPEG extended and JPEG XL above 8 bits; transfer syntaxes no slide uses (video, JPIP references, JPEG 2000 Part 2 multi-component); label and overview images are not shown |

JPEG 2000 and High-Throughput JPEG 2000 are decoded by OpenJPEG compiled to
WebAssembly (`@cornerstonejs/codec-openjpeg`, BSD-2-Clause, about 260 KB), in
up to four workers. DICOM whole-slide images in the other syntaxes use, in the
same workers: CharLS for JPEG-LS (`@cornerstonejs/codec-charls`, BSD-3-Clause
CharLS in an MIT package, about 145 KB of WebAssembly, precached for offline
use), `jpeg-lossless-decoder-js` for JPEG lossless (MIT, about 15 KB of
JavaScript), libjxl for JPEG XL (`@jsquash/jxl`, Apache-2.0 around libjxl's
BSD-3-Clause, about 850 KB of WebAssembly, fetched the first time a JPEG XL
slide opens and kept for offline use after that), and TAMIAS's own code for RLE.
The browser inflates deflated files. When a JPEG 2000 slide cannot be decoded, the error appears when it
opens, not as blank tiles. Zstandard in CZI uses `zstddec` (MIT and
BSD-3-Clause), the decoder geotiff.js already uses for Zstandard TIFF.

TIFF-based slides (OME-TIFF, SVS, NDPI, SCN) have their tiles decoded in a
pool of up to four workers, with geotiff.js's own decoders, so zooming and
panning do not hold the page (#285). The page only puts the decoded tiles
together. Tiles that leave the view before a worker reaches them are not
decoded; they are read again when they come back. The pixels are the same as
decoding in the page: a unit test compares the two byte for byte on the
example slide as JPEG tiles, and the opt-in suite compares three tiles of a
real Aperio AT2 slide with libjpeg-turbo (at most 1 level apart, as before).
Where WebGL runs without a GPU (software rendering), the view draws with the
2D canvas instead, which is faster there. The slide checksum is computed in
1 MiB steps. With `340DD_HE.svs` (Zenodo 14225659, CC BY 4.0) in
`E2E_WSI_DIR`, `e2e/pathology-tile-decode.spec.ts` checks that six zoom-ins
and a 400 px pan cause no main-thread task over 100 ms; the same check runs
on the example slide in every e2e run.

#### DICOM whole-slide images

A DICOM whole-slide image (VL Whole Slide Microscopy Image Storage) is one
file per pyramid level, plus label, overview and thumbnail images, as scanners
and IDC export it. Pick all the files of the series with **Open slide**, drop
them, or use **Open folder** on the series' folder. Files that are not DICOM
are left out, and a selection with two series is refused; open one at a time.

- **Levels:** the images whose ImageType says VOLUME, largest first. The
  pyramid is built from each level's TotalPixelMatrixColumns and Rows and its
  tile size (Columns and Rows). TILED_FULL frames are placed along each row of
  tiles, then down, then through the focal planes and optical paths;
  TILED_SPARSE frames where their Plane Position (Slide) says, with missing
  tiles left empty. The first focal plane and optical path are shown, and the
  slide details say how many there are ([Channels and focal planes](#channels-and-focal-planes)).
- **Label, overview and thumbnail images** are never decoded or shown: a
  label image can carry a name or a barcode. No other view of TAMIAS shows a
  slide's label or macro image either.
- **Resolution:** `PixelSpacing` of `SharedFunctionalGroupsSequence` ›
  `PixelMeasuresSequence`, in mm (row spacing first), converted to µm/px for
  each axis.
- **Transfer syntaxes:** all decoded in the tile decode workers.

  | Transfer syntax | UID | Decoder |
  |---|---|---|
  | JPEG baseline, JPEG extended (8-bit) | 1.2.840.10008.1.2.4.50, .51 | the browser's image decoder |
  | JPEG lossless, any predictor and first-order prediction | .4.57, .4.70 | `jpeg-lossless-decoder-js` |
  | JPEG-LS lossless and near-lossless | .4.80, .4.81 | CharLS |
  | JPEG 2000 lossless and lossy | .4.90, .4.91 | OpenJPEG, also the 4:2:2 YCbCr codestreams of converted Aperio scans |
  | High-Throughput JPEG 2000 lossless, lossless RPCL, lossy | .4.201, .4.202, .4.203 | OpenJPEG |
  | JPEG XL lossless, JPEG recompression, lossy | .4.110, .4.111, .4.112 | libjxl, 8 bits per sample |
  | RLE Lossless | 1.2.840.10008.1.2.5 | TAMIAS |
  | Implicit and Explicit VR Little Endian | 1.2.840.10008.1.2, .1.2.1 | read as stored |
  | Deflated Explicit VR Little Endian | .1.2.1.99 | inflated by the browser, then read as stored |
  | Explicit VR Big Endian | .1.2.2 | turned into little-endian in memory, then read as stored |

  A transfer syntax not in this table is refused with a message that names its
  UID. Greyscale and colour, 8 to 16 bits per sample: above 8 bits the slide
  is shown through the display window ([More than 8 bits per sample](#more-than-8-bits-per-sample)).
  Refused with the reason: signed samples above 8 bits, more than 16 bits,
  12-bit JPEG extended (the browser's decoder reads 8-bit JPEG) and JPEG XL
  above 8 bits (the JPEG XL decoder returns 8 bits per sample).
- **Colour profile:** the ICC Profile (0028,2000) of the first optical path,
  applied as for the other formats ([Colour profile](#colour-profile-brightness-contrast-and-gamma)).
- **Privacy:** only the image attributes are read into the slide; the
  patient's name and ID, the accession number, dates and specimen identifiers
  are never kept, shown, logged or put in an error message, and dcmjs's own
  logging is off while a header is read. The SHA-256 in exports and the
  audit log is that of the largest file (the full-resolution level).
- **Memory:** every file is held in browser memory, as for the other formats;
  the frames are read from the files in place.

The tests use two real slides from IDC, cut to a few tiles with their
compressed frames unchanged (`tests/fixtures/pathology/dicom-wsi`, CC BY 4.0):
a GTEx slide in JPEG baseline with two levels and the CPTAC-COAD level the
example comes from, in JPEG 2000. Each decoded tile is compared with Pillow's
decoding of the same frame. IDC holds slides only in JPEG baseline, JPEG 2000
and uncompressed, so for every other syntax the real pixels of that GTEx slide
and of a 16-bit HTAN-OHSU immunofluorescence slide (CC BY 4.0) are encoded
with reference encoders (DCMTK with CharLS, OpenJPH, libjxl) when the
fixtures are built (`tests/fixtures/pathology/dicom-wsi/codecs`). Every
lossless file must decode to exactly the source samples; the lossy ones must
match a reference decoder's frame means and stay within its largest
difference from the source (JPEG-LS near-lossless: within its NEAR value of 2). With the two whole series in `E2E_WSI_DIR` (how to
get them is in that folder's README), the opt-in suite opens each from its
folder.

#### 3DHISTECH MRXS

A scanner writes `Slide.mrxs` next to a folder `Slide/` with the images.
The `.mrxs` file alone holds no image, so pick both:

- click **Open folder** and choose the folder that holds `Slide.mrxs` and
  `Slide/` (or the `Slide/` folder itself), or
- drop the `.mrxs` file and its folder together, or the folder that holds
  them.

Only the files of the slide's own folder are used. Selecting a folder with
two slides in it is refused; open one at a time. Camera images are placed
where the scanner's position record (`VIMSLIDE_POSITION_BUFFER` or the
compressed `StitchingIntensityLayer`) puts them, as OpenSlide does; without
one they sit on a grid with the stated overlap. Overlapping areas are
averaged. Every file of the slide is read into memory, like every other
format. For an MRXS slide the SHA-256 in exports and the audit log is that
of `Slidedat.ini`, which carries the slide's unique ID, not of the image
data.

#### Ventana BIF

A BIF's full-resolution level is a grid of 1024 px camera tiles stored side
by side, but the camera's fields overlap: its XMP stitching XML
(`<EncodeInfo>`, `TileJointInfo`) gives the overlap of each pair of
neighbouring tiles. The tiles are numbered from 1 in a serpentine from the
bottom left; a horizontal joint (Direction LEFT or RIGHT) moves the right
tile OverlapX pixels left, a vertical one (UP) moves the upper tile OverlapY
pixels down. Each tile is drawn up to where the next one starts, and the
lower levels are the same grid shrunk. Without the stitching XML (a plain
Ventana TIFF) the file is read as a pyramidal TIFF.

Checked on a real slide (Ventana-1.bif: human liver, trichrome, VENTANA DP
200; CC0 1.0, credit PathAI, from the OpenSlide test data): every fourth
column boundary of its 23 x 21 tiles overlaps by 24 px. Across such a
boundary the unstitched pixels jump by 58 grey levels from one column to the
next, against 10 inside a tile; stitched, the jump is 12. A crop inside a
tile matches the tile as tifffile decodes it (under 2.5 levels, the gap
between two JPEG decoders), and two pixels off it is more than three times
worse. Not checked: slides with several scanned areas, or with a vertical
overlap or a cross-axis offset (this slide has neither).

#### Zeiss CZI

The first channel, focal plane and time point are shown, with every scene
and mosaic tile of it composited on one canvas; with more than one channel or
focal plane the slide details say so. Files saved by ZEN with an
image pyramid open fast at any zoom; files without one are shown from full
resolution, which is slow for large scans. JPEG XR subblocks, which most
Zeiss slide scanners store, are decoded by jxrlib, Microsoft's reference
codec (BSD 2-Clause), compiled to WebAssembly by the `jpegxr` package
(BSD-3-Clause, about 240 KB, loaded only for such a slide). It is checked on
JPEG XR codestreams that jxrlib's own encoder wrote losslessly from real
pixels: the decode gives back exactly the samples encoded. It is also checked
on a real slide, SurGen SR1482_40X_HE_T015_01.czi (H&E, ZEISS Axioscan,
719 JPEG XR subblocks; CC BY 4.0, BioImage Archive S-BIAD1285), against
ZEISS's own reader (libCZI through pylibCZIrw): the same size (62,094 x
49,856 px, its bounding box) and the same pixels at the same coordinates
(mean difference 0.0 and 0.6; one pixel off, 2.8 to 3.3). Opt-in test:
`tests/pathology.czi-real.test.ts` (`TAMIAS_REAL_SLIDES`,
`scripts/real-slides/fetch-czi.sh`). LZW subblocks and
CZI split over several files are refused with a message; convert them first:

```sh
bioformats2raw scan.czi out.zarr && raw2ometiff out.zarr out.ome.tif
```

or export OME-TIFF from ZEN.

#### OME-Zarr

Choose the `.zarr` folder with **Open folder** (or drop it, or the folder that
holds it). The image is the first multiscale of the root group; zarrita (MIT)
reads its arrays. Blosc, LZ4 and Zstandard chunks are decoded by small
decoders of the app (`zarr-codecs.ts`; Zstandard by `zstddec`), because the
WebAssembly builds zarrita would load create functions from strings, which
the page's Content-Security-Policy forbids. Checked on files ome-zarr-py
wrote from the example section (NGFF 0.4 with Blosc LZ4, 0.5 with Zstandard):
every level comes back exactly as zarr-python reads it.

#### Formats that need a vendor's own software

Olympus VSI has no open-source reader with a permissive licence (the open
readers are GPL), so it is refused; convert it to OME-TIFF first. Philips
iSyntax has one, libisyntax (BSD 2-Clause, C), but no build of it runs in
the browser yet, so iSyntax is refused too for now; convert it with the
vendor's software.

### Channels and focal planes

When the file holds more than one channel or focal plane, the slide metadata
over the viewer and **Details** say what is shown, for example "Channel 1 of 3
(DAPI) shown", "3 channels (DAPI, CD8, CD20) shown together in one colour
image", "Focal plane 2 of 5 shown" or "Extended focus of 5 focal planes
shown". The slide opens with the channel and plane in the table below.

**Channels and focal planes** in the Open step chooses what is shown:

- **Channels**: each channel can be turned on or off (one stays on). A channel
  shown alone is drawn as stored, in grey. With two or more on, each channel's
  intensity scales its colour and the colours add up (an additive composite).
  The colour starts as the file's (OME `Color`, CZI `DisplaySetting`, MRXS
  `COLOR_R/G/B`) or blue, green, red, magenta, cyan, yellow, orange, white in
  turn; any colour can be picked. **Minimum** and **Maximum** set the
  channel's window in stored values (0 to 255 for 8-bit channels);
  **Automatic** uses the channel's own window (the 0.5th to 99.5th percentile
  of its coarsest level for 16-bit channels). **Name** renames the channel on
  screen; the file's name stays what a model manifest is matched against.
- **Focal plane**: any plane of the z-stack, or **Extended focus**: each point
  is taken from the plane where the image is sharpest there, by the energy of
  the Laplacian of its brightness over a 5 × 5 window. Each tile is read with
  a margin of 3 pixels so the measure at its edge sees its neighbours.

Each channel and plane is opened when first needed and kept while the slide is
open. Inference, SAM and exports read what is shown. The view export's caption
names the channels, their colours and the plane.

| Format | Read from the file | Opens with | Can be chosen |
|---|---|---|---|
| 3DHISTECH MRXS | the filters of the "Slide filter level" (`FILTER_NAME`, `STORING_CHANNEL_NUMBER`) | the filters stored in the zoom-level images; a 3DHISTECH fluorescence slide usually stores its three filters in the colour channels of one image, shown together as stored | filters stored together in one image, each as its colour channel (storing channel 0 is blue, 1 green, 2 red); filters in filter levels of their own are listed but not read yet |
| Zeiss CZI | the C and Z indices of the subblocks; channel names and colours from the XML metadata | the first channel and the first focal plane (lowest C and Z index) | every channel and plane |
| OME-TIFF | the OME-XML `Channel` list (channels stored as planes of their own), `SizeZ`, `DimensionOrder` and `TiffData` | the first plane of the file (C 0, Z 0) | every channel and plane stored in the file, each with its own SubIFD pyramid |
| Hamamatsu NDPI | the Z offset of each page (`ZOffsetFromSlideCenter`, tag 65424) | the plane at offset 0, the scanner's focus; the first in the file when none is at 0 | every plane |
| DICOM WSI | optical paths and focal planes of the frames (TILED_FULL order or Plane Position) | the first optical path and plane | every optical path and plane, also optical paths stored in files of their own |

A model is not run on such a slide unless its manifest names the channel
(`inputChannel`) or focal plane (`inputFocalPlane`) it takes, and that is the
one shown: the channel alone for a named channel, every channel for `"all"`,
and the plane for a numbered plane. `"any"` takes any one plane or the
extended focus. A channel shown alone is given to the model as its
intensities, whatever colour it is drawn in. The reason is said under **Run on
whole slide**.

### Slides on a DICOMweb server

**DICOMweb** in the Open step streams a DICOM whole-slide image from a server
instead of opening its files. Choose the server, then **List slides** (QIDO-RS
series of modality SM, optionally of one study) or enter a study and series
UID and **Open series**. The series' instance metadata (WADO-RS, DICOM JSON)
gives the levels, as a file header would; each frame is fetched as stored
(`transfer-syntax=*`) only when the slide view, a model or SAM reads the part
of the slide it covers, and decoded by the same decoders as a local DICOM
slide. The list keeps only the study and series UIDs, the description, the
date and the image count, nothing that names the patient. Requests carry no
cookies or credentials; errors name the server's host and the HTTP status.

Servers:

- the IDC public proxy, in every build;
- in a copy you host yourself, the servers listed when it was built
  (`TAMIAS_DICOMWEB_SERVERS`, see [DEPLOY.md](DEPLOY.md)); the public build
  lists none;
- in the desktop app, servers added with **Add a server**: the app asks in a
  dialog of the operating system, which the page cannot answer, and keeps
  them per profile. They can be contacted from the next page load (the app
  adds their origins to the page's `connect-src`).

A model run and SAM read a streamed slide like any other; the inference
worker streams it again from the same server. Not yet: servers that need a
sign-in, the colour profile of a streamed slide (servers send it as bulk
data), and label or overview images of a streamed series.

### Slide overview, label and macro images

**Slide overview** in the Open step shows the whole slide as a thumbnail
(read once from the coarsest level, 240 px on its longer side) with the part
on screen drawn on it; a click on the thumbnail moves the view there, at the
same zoom. Under it are the slide's properties: size, resolution and its
source, the area in mm, the format, every pyramid level with its size and
downsample, channels, focal planes, the colour profile, and which label,
macro, overview or thumbnail images the file holds.

Those images are never levels of the slide and are not read when it opens:
only their tags (TIFF ImageDescription "label" or "macro", NDPI SourceLens -1)
or their DICOM ImageType (LABEL, OVERVIEW, THUMBNAIL) are. **Show the label
and macro images** is off for every slide opened. It says that these images
can show a patient name, a case number or a barcode. While it is on, they are
decoded (at most 480 px on the longer side) and shown in the panel only: they
are never drawn into the slide view, so no view export, overlay, result or
report holds them. Turning the switch off, or opening another slide, clears
them.

### More than 8 bits per sample

Fluorescence and other 16-bit or floating-point slides are mapped to the
screen through one display window for the whole slide, so neighbouring
tiles match. The window starts at the 0.5th to 99.5th percentile of the
coarsest pyramid level (16-bit CZI files and DICOM whole-slide images work
the same way). **Display window** in the Slide section shows it
and accepts a manual minimum and maximum; **Automatic** restores the
computed one. Inference reads the slide through the same window.

### Colour profile, brightness, contrast and gamma

Many scanners embed an ICC colour profile in the slide (Aperio writes one in
TIFF tag 34675). The slide details say whether the file has one, give its
description, and say whether it is applied. **Apply the slide's colour
profile** under Display converts the stored colours to sRGB through that
profile with LittleCMS 2.16 (`lcms-wasm`, MIT, about 316 KB of WebAssembly,
precached for offline use), at the rendering intent the profile's header
names. The conversion runs in the tile decode workers. TAMIAS makes no claim
about how close the screen is to the glass.

**Brightness**, **contrast** and **gamma** work on any slide. For each
colour channel with x = value / 255 the view shows
`clamp((x^(1 / gamma) − 0.5) × contrast + 0.5 + brightness)`. They apply
after the colour profile and, for slides above 8 bits, after the display
window. When any of them is off its default, the values are shown next to
the sliders with a **Reset** button.

All of this is for display only. Model input, SAM input, the label mask,
the overlay PNG, the Result JSON and the other data exports are made from
the stored pixels, whatever the display settings. `e2e/pathology-display.spec.ts`
checks this byte for byte, with the profile on and off and every slider moved.
**Current view PNG**, a figure of the screen, has a caption band that states
the settings it was made with, for example "Display: slide's colour profile
applied; brightness +10 %, contrast 1.00, gamma 1.00." Above the caption, a
second row has a scale bar (when the slide's µm per pixel is known) and the
key of the layers shown, by name only (the reference, products, model result,
Reviewer and SAM; a hidden layer or one at 0 % is left out). The band is drawn on the figure's own
canvas, not copied from the page, so no file name gets into it.

A locked study plan says whether slides are shown through their colour
profile (`slideDisplay` in the plan, see
[Slide lists for a product evaluation](#slide-lists-for-a-product-evaluation)). A slide that
matches a locked study's slide list opens with the plan's setting, and the
switch is locked to it. A review decision records the display settings in
use (`review.decided` in the study's audit chain), so a reviewer's view can
be set up again.

With `340DD_HE.svs` (a real Aperio AT2 slide, Zenodo 14225659, CC BY 4.0) and
reference tiles made by `scripts/build_icc_reference.py` in `E2E_WSI_DIR`,
`tests/pathology.display.test.ts` compares tissue tiles converted by TAMIAS
with LittleCMS through Pillow's ImageCms: ΔE00 p95 at most 2 (it measures
0.3 to 0.9).

### Scan resolution

Models and the ruler need the scan resolution in µm per pixel. The Slide
section of **Details** shows where it came from: the slide file, a sidecar, or manual
entry. When the file has none, the **Run** step asks for it (typical
values: 0.25 µm/px at 40×, 0.5 at 20×, 1.0 at 10×) and the run buttons stay
disabled until it is entered. The example kit supplies it with a sidecar
JSON (`{"mpp": 4.0}`).

A value in the file is not used when it is only a default of the program
that saved the image (72 or 96 dpi), when the TIFF gives no absolute unit
(`ResolutionUnit` missing or 1), or when it lies outside 0.05 to 20 µm/px.
The **Run** step then says what the file gave and asks for the value. The
**Run** step always shows the value in use and where it came from, and a
value entered there replaces the file's or the sidecar's. The ruler, areas
and the model run all use the value entered.

## Models

A pathology model is an ONNX file plus a JSON manifest. Load them in the
**Run** step's Model section with **Model .onnx** and then **Manifest .json**, or drop
both files together. A rejected manifest shows the first problem found and
leaves the previous model loaded.

```json
{
  "name": "Tissue mask",
  "version": "0.1.0",
  "license": "Apache-2.0",
  "mpp": 4.0,
  "patch": [256, 256],
  "stride": [256, 256],
  "channelOrder": "rgb",
  "normalization": { "type": "imagenet", "mean": [0.485, 0.456, 0.406], "std": [0.229, 0.224, 0.225] },
  "padColor": "#ffffff",
  "output": {
    "type": "segmentation",
    "labels": { "0": "background", "1": "tissue" },
    "colors": { "1": "#22c55e" },
    "transparentLabel": 0
  },
  "preferredEP": "auto",
  "sha256": "optional 64-character hex digest of the .onnx file"
}
```

| Field | Required | Rules |
|---|---|---|
| `name`, `version`, `license` | yes | non-empty strings |
| `mpp` | yes | µm/px the model was trained at; the slide is resampled to it |
| `patch` | yes | `[width, height]` in whole pixels at `mpp` |
| `stride` | yes | whole pixels, positive, not larger than `patch`; smaller than `patch` gives overlap |
| `channelOrder` | yes | `rgb` or `bgr` |
| `normalization` | yes | `none`, `imagenet` (with `mean` and non-zero `std`) or `minmax` |
| `padColor` | no | `#rrggbb` for the part of an edge patch outside the slide; default `#ffffff` (empty glass) |
| `stainNormalization` | no | `{ "method": "macenko" }` or `"reinhard"`, with an optional `target`: stain normalisation of every patch before `normalization`, recorded in the Result JSON (see [Stain normalisation](#stain-normalisation)) |
| `activation` | no | `softmax`, `sigmoid` or `none` (the model outputs probabilities); default `softmax` for classification, `none` for heatmap |
| `output.type` | yes | `segmentation`, `classification`, `detection` or `heatmap` |
| `output.labels` | not for heatmap | at least one `"index": "name"` entry |
| `output.colors` | no | `"index": "#rrggbb"`; uncoloured labels get a fixed palette, the same on screen and in exports |
| `output.transparentLabel` | no | segmentation and classification: the label left clear on the overlay, or `null` to paint every label. Default `0` for segmentation, none for classification |
| `output.color`, `output.label` | heatmap only | name of the score (`output.label`, shown on the colour bar). `output.color` is still read but no longer used: heatmaps are drawn in one colour map |
| `preferredEP` | no | `auto`, `webgpu`, `webnn` or `wasm` |
| `sha256` | no | if present, the ONNX file must match it |
| `inputChannel` | no | for slides with several channels: the channel the model takes, by name as the slide gives it (`"DAPI"` matches `DAPI 02`), or `"all"` for channels stored together in one colour image (3DHISTECH fluorescence). See [Channels and focal planes](#channels-and-focal-planes) |
| `inputFocalPlane` | no | for z-stacks: the focal plane the model takes (`1` is the first), or `"any"` |

### Getting a model: the catalogue

**Run › Get a model** lists pathology models with their resolution, patch size
and licence (name, the page it was read on and the day; non-commercial, no
derivatives and gated are shown as tags). Nothing is downloaded until you ask.

| Model | µm/px, patch | Licence (read 2026-12-31) | How you get it |
|---|---|---|---|
| CxTissueSeg tissue detection | 40, 512 × 512 | Apache 2.0, training masks CC0 ([card](https://huggingface.co/conflux-xyz/cx-tissue-seg)) | **Get**: one click |
| ResNet-18 colorectal tissue classes (TIAToolbox, Kather100K) | 0.5, 224 × 224 | CC BY 4.0 ([card](https://huggingface.co/1aurent/resnet18.tiatoolbox-kather100k)) | export on your computer |
| ResNet-18 lymph node metastasis (TIAToolbox, PCam) | 1.0, 96 × 96 | CC0 1.0 ([card](https://huggingface.co/1aurent/resnet18.tiatoolbox-pcam)) | export on your computer |
| H-optimus-0 (encoder, 1536-d) | 0.5, 224 × 224 | Apache 2.0, gated ([card](https://huggingface.co/bioptimus/H-optimus-0)) | export, with your token |
| UNI (encoder, 1024-d) | 0.5, 224 × 224 | CC BY-NC-ND 4.0, gated ([card](https://huggingface.co/MahmoodLab/UNI)) | accept the licence, then export with your token |
| UNI2-h (encoder, 1536-d) | 0.5, 224 × 224 | CC BY-NC-ND 4.0, gated ([card](https://huggingface.co/MahmoodLab/UNI2-h)) | accept the licence, then export with your token |
| Virchow2 (encoder, 2560-d) | 0.5, 224 × 224 | CC BY-NC-ND 4.0, gated ([card](https://huggingface.co/paige-ai/Virchow2)) | accept the licence, then export with your token |

- **Get** downloads the file from huggingface.co at a pinned commit, refuses it
  unless its size and SHA-256 are the ones the catalogue pins, adds it to
  Library with its source (repository, commit, file, licence page) and loads it.
- Models published only as PyTorch weights are exported to ONNX on your own
  computer with `scripts/export_pathology_onnx.py --preset <id> --out <folder>`
  (needs `torch`, `timm`, `onnx`, `onnxruntime`). The script checks the export
  against PyTorch on a real patch of the example slide and writes the manifest
  next to it: a pathology manifest for a classifier, a `tamias.foundation.v1`
  manifest (with `mpp`) for an encoder. Add the files with **Add a model…**.
  The weights and the export stay with you: nothing is redistributed, which
  licences without derivatives require.
- A non-commercial or no-derivatives model shows its terms and stays locked until
  you tick that you will use it only for non-commercial research and not share
  it. The answer is kept for the profile and the model's version, and also lets
  the exported encoder load.
- **Hugging Face access token** (gated or private repositories): typed by you,
  sent only to huggingface.co as an `Authorization` header, never shown again,
  logged or written to the page's storage. In a browser it is kept in memory
  until the tab closes. In the desktop app, **Keep in this computer's keychain**
  saves it in the system keychain (Keychain on macOS, Credential Manager on
  Windows, the Secret Service on Linux) for the profile; without a keychain the
  app keeps it for the session and says so. **Forget token** removes it.

### Similar regions and a linear probe

**Run › Similar regions and probe** uses a patch encoder to find regions that
look alike and to train a small classifier on regions you label. Everything
runs on this device, in a worker; the encoder, the embeddings and the labels
are never sent anywhere.

1. **Patch encoder:** one kept in Library, or its manifest (`.json`) and ONNX
   file, for example from `scripts/export_pathology_onnx.py`. Any
   `tamias.foundation.v1` image encoder that runs with ONNX Runtime works; its
   `mpp` says the µm/px it reads at (asked for when the manifest has none). A
   non-commercial encoder asks for its licence acceptance first. ViT-L class
   encoders (about 300 M parameters) run in a browser; larger ones belong in the
   desktop app.
2. **Embed the region on screen** or **the whole slide:** square patches of the
   encoder's input size at its µm/px, edge to edge. Patches that are mostly bare
   glass (less than a quarter of pixels with saturation above 0.07 or brightness
   below 0.8) are skipped.
3. **Find regions like the one on screen:** the mean embedding of the patches in
   view is compared with every embedded patch by cosine similarity. The map
   shows it scaled to the slide's range (lowest 0, highest 1), and the list
   gives the ten best patches outside the view; each moves the view to it.
4. **Linear probe:** name two or more classes, add the region on screen to a
   class as often as you like, then **Train and show**. A multinomial logistic
   regression (L2 penalty 0.001, each class weighted the same, trained to
   convergence from zero, so the same labels always give the same probe)
   classifies every embedded patch, with its probability.

Both results are shown and exported like a model's result. Their "model"
records the encoder's name, version and µm/px, and a SHA-256 over the
encoder's SHA-256 and the probe's numbers.

Checked with a real pathology encoder (opt-in tests): the features of the
TIAToolbox ResNet-18 Kather100K network (CC BY 4.0) on 180 CRC-VAL-HE-7K patches
give a precision of 0.89 for the 10 nearest patches (chance 0.11), and a probe
trained on 5 patches per class classifies the other 135 at 95.6 %.

### Runs on this slide: confidence, regions to look at, comparing models

**Run › Runs on this slide** lists every model run on the open slide (name,
version and the first characters of its SHA-256), up to 12; **Show** draws a
run again. The list is in memory and starts over with each slide.

- **Show confidence layer:** where the chosen run is unsure, from its own
  probabilities, 0 (certain) to 1 (as unsure as it can be): entropy
  (−Σ p log p / log C), margin (1 − (p₁ − p₂)) or least confidence
  ((1 − p_max) · C / (C − 1)). A heatmap's pixel is a probability of its one
  class; a classification patch uses every class's probability, which runs
  now keep. Segmentation keeps no probabilities and has no confidence layer.
- **Find regions** then **Next suspicious region:** the ten regions to look at
  first, by the most positive score or the most uncertainty, optionally only
  inside the tissue of another run (a tissue model's). Heatmaps are scored in
  windows of 8 result pixels, no two chosen next to each other; classification
  patches one by one. Each press moves the view to the next region.
- **Compare** two runs (two models, or two versions of one): both are read on
  a common grid of the coarser run's pixels over the part both cover. When
  either is a heatmap, or both have two labels, a cell is positive or not (a
  heatmap at 0.5 or more; segmentation not background); otherwise labels are
  compared by name. The panel gives the cells compared, the agreement, Cohen's
  kappa with its 95 % interval and the table; the map shows red where only the
  first run says positive and blue where only the second does.

On the example slide, the example tissue model and CxTissueSeg agree on 0.895
of 26,112 cells (kappa 0.784), and 519 of CxTissueSeg's 525 uncertain pixels
(entropy above 0.5) lie within 80 µm of the edge of its tissue mask.

### Serial sections: registration and carrying marks across

**Run › Serial section** registers another section of the same block (for
example the IHC next to this H&E) onto the open slide, and carries the region
on screen and the current model result across. It runs in a worker, on the
device.

1. **Other section of the same block:** its file or files, and its µm/px when
   the file does not say.
2. **Register:** both slides are read as thumbnails at one µm/px (the larger
   slide's longer side over 512 px) and turned into stain density
   (1 − luminance, which reads alike on H&E and IHC).
   - Rigid: rotation every 15°, also mirrored (a section laid face down), placed
     by the tissue centroids and scored by normalised cross-correlation (NCC);
     the best is refined on each level of a pyramid.
   - Non-rigid (on by default): a smooth displacement field by demons, coarse to
     fine, kept only when it improves the match.
3. The summary gives the rotation, shift, mirror and the NCC at the start,
   after rigid and at the end: 0.7 or more reads "match well", 0.5 to 0.7 asks
   you to check the preview, below 0.5 says what is carried is not reliable.
   The preview shows this slide and the registered section in alternating
   squares.
4. **Carry the region on screen across** and **Carry the current result
   across** draw them on the other section's view; **Save what was carried
   (JSON)** writes them in the other section's level-0 pixels with the
   registration (`tamias.pathology.serial-section.v1`; no file names).

The methods follow published, permissively licensed registration work
(intensity-based rigid search, demons); no code is taken from it.

Measured on a known warp of the real example slide (CPTAC-COAD, 4 µm/px,
work images at 22.7 µm/px, 277 landmarks over the tissue; no openly licensed
consecutive H&E and IHC pair was found on an allowed host):

| Warp | TRE median before | after | p90 after |
|---|---|---|---|
| rigid: 12°, (40, −30) px, other stain contrast and noise | 1375 µm | 1.4 µm (rigid) | 1.4 µm |
| rigid −8°, (−25, 20) px, plus a 56 µm smooth bend | 1042 µm | 49.6 µm rigid only, 17.8 µm with non-rigid | 46.5 µm |
| mirrored, 30° | | 16.8 µm | |

### Expected model outputs

The model receives `[1, 3, patch_h, patch_w]` float32.

- **segmentation**: `[1, classes, H, W]`; the argmax is stitched into a
  label map. Where patches overlap, the later patch wins. Label 0 is left
  clear on the overlay unless `output.transparentLabel` says otherwise.
- **classification**: one vector per patch, turned into probabilities by
  `activation`. The overlay fills each patch with its class, class 0
  included, and the JSON lists every patch with its probability. A single
  output with `sigmoid` or `none` is binary: label 1 when p ≥ 0.5, else
  label 0 with 1 − p. `softmax` over a single output is refused.
- **heatmap**: `[1, C, H, W]`, or `[1, C]` for one score per patch. The
  score is the last channel (the positive class) after `activation`;
  overlapping patches are averaged. On the slide the score is drawn in
  viridis, a colour map whose lightness rises with the score, also under
  deuteranopia and protanopia. A colour bar beside the slide names the
  score and shows 0 to 1. The cursor readout gives the score under the
  cursor. **Show scores from** hides lower scores on screen only; the
  score map PNG, the overlay PNG (every score, in the same colours) and
  the JSON keep every score. A score of 0 (nothing read there) is left clear.
- **detection**: rows of `[x, y, score, label?]` in patch pixels; each
  detection is listed in the JSON at level-0 coordinates and drawn as a
  5-pixel marker in its class colour. In the label mask, 255 means no
  detection and unlabelled detections are class 0.
- **detection with a `decoder`** (RF-DETR, Deformable DETR, DETR): a box
  detector. `patch` is the model input; boxes go to level 0 and are merged
  where patches overlap, drawn as outlines in their class colour, and saved
  with **Boxes JSON** in Export. See docs/MODEL_LOADING.md §14.
- **instance-segmentation** (SOLO, Decoupled SOLO, SOLOv2): `patch` is the
  model input; instances go to level 0, are merged by their boxes where
  patches overlap and are drawn as outlines. The Result JSON lists each
  instance with its box and mask. See docs/MODEL_LOADING.md §15.

## Running inference

- **Run on whole slide** covers the full slide.
- **Run on visible area** covers only what is on screen, which is how to
  analyse part of a large slide.

The slide is read at the model's resolution, one patch at a time, from the
coarsest pyramid level that is still at least as detailed. Patches at the
slide edge are padded with `padColor` (white by default, like glass), not
stretched. Progress is shown per patch. When the
run finishes the result is drawn over the slide and the **Export** step opens.

Results are limited to 16 384 × 16 384 pixels at the model's resolution
(about 16 mm at 1 µm/px). Larger requests are refused with a message to zoom
in and run on the visible area.

## Built-in tools

The **Run** step has **Built-in tools** under the model run: classical
methods that need no model file and run on the device, in a worker. They are
research aids. Every rule they use is shown under **Rules used**, and their
output is meant to be checked on the slide.

### Slide quality

**Check slide quality** reads a low-power picture of the whole slide (8 µm
per pixel, at most 2048 px on its longer side) and then the tissue tiles
nearer full resolution (0.5 µm per pixel, or the slide's own if coarser). It
needs the slide's µm per pixel.

- **Tissue**: pixels darker than bare glass (Otsu's threshold of the
  luminance, kept between 160 and 235) or clearly coloured, with specks
  removed and small holes filled. Glass and the slide's edges are not tissue.
- **Pen mark**: strongly saturated green to blue ink, and near-black ink.
  Red ink is too close to eosin to tell apart by colour and is not looked for.
- **Fold**: tissue whose saturation minus value is well above the slide's
  own tissue (folded tissue is darker and more saturated).
- **Bubble**: a round hole in the tissue with a darker rim. A weak rule.
- **Blurred tile**: the mean squared gradient of the luminance (Tenengrad,
  in 8-bit units squared) on the tile's tissue, below 400. It also falls on
  faintly stained tissue, so a flag means "look at this tile".
- **Out of focus**: a quarter or more of the tissue tiles blurred.
- **Evaluable**: at least 0.5 mm² of tissue, artefacts on at most half of
  it, and not out of focus. When a slide is not evaluable the reasons are
  listed.

How well it does, on real images:

- On the slide-QC blur test (real regions of the example section with tiles
  blurred by construction, see `tests/fixtures/pathology-qc`) it flags all 9
  blurred tiles and none of the others, and its flags file goes through the
  slide-QC evaluation as a QC product.
- On a sample of TCGA@Focus (CC BY 4.0: 113 in-focus patches from 23 TCGA
  slides and 53 out-of-focus patches from 12, of at least 5 organs each, the
  centre 256 px of each, halved), it flags 40% of the out-of-focus patches and
  3% of the in-focus ones (AUC 0.81). It misses most mild defocus. Folds, pen marks and
  bubbles were not measured against a reference: no openly licensed set with
  those outlined was found.

**Show the QC mask on the slide** lays the masks over the slide: tissue
green, blurred tiles yellow, folds orange, bubbles cyan and pen marks
magenta. **Save QC flags (CSV)** writes the flags in the layout a slide-QC
study reads for a QC product (see the slide-QC section of
[EVALUATION.md](EVALUATION.md)): `slide_id`, `x`, `y` and `flag`, one row per
tile and flag on the chosen tile grid, and a row with an empty flag for a
tile checked and not flagged. Type the slide's pseudonymous id from the
study's slide list; it is put in the file only. The plan must list the flag
classes used (`blur`, `out-of-focus`, `fold`, `pen-mark`, `bubble`,
`no-tissue`) and the same tile size.

### Cells and IHC

**Find cells in view** looks for nuclei in the area on screen, at the
finest resolution that keeps the picture within 2048 px (never finer than
0.25 µm per pixel). It needs a slide of 1 µm per pixel or finer.

1. **Colour deconvolution** (Ruifrok and Johnston 2001) with the published
   haematoxylin, eosin and DAB vectors splits each pixel into its stains.
2. **Nuclei**: the haematoxylin, smoothed with a Gaussian of 1 µm, above
   0.7 times Otsu's threshold and 0.02 OD above its surroundings (3 µm),
   opened, small holes filled, and split by a watershed of the distance map
   from seeds about two nuclear radii apart.
3. **Counted and excluded**: nuclei of 10 to 250 µm² are counted; smaller
   and larger ones are excluded, drawn grey and counted by reason.
4. **Bins**: the mean DAB of each counted cell, in the nucleus (nuclear
   markers such as Ki-67, ER and PR), in a ring of 1.5 µm around it
   (membrane markers), or the higher of the two, against three thresholds
   for 1+, 2+ and 3+ (0.23, 0.45 and 0.7 OD by default; they can be
   changed). Cells are drawn 0 blue, 1+ yellow, 2+ orange and 3+ red.

**Save cells (GeoJSON)** writes one point per cell in level-0 pixels, with
`classification.name` Positive (1+ or more), Negative or Excluded, the bin
and the measurements. With a slide id each point carries it as
`slide_id`, the layout of a study's cell files.

On the held-out half of LyNSeC 1 (189 lymphoma IHC images at 40×, CD3,
Ki-67 and ERG, CC BY 4.0; the settings were chosen on the other half, and
the halves may share cases): nuclei precision 0.64 and recall 0.62 (F1 0.63)
at IoU 0.5, mean IoU 0.69; of the matched nuclei, 90.7% of the positive and
92.6% of the negative ones are called so; the positive share per image is
off by 7.8 percentage points on average (correlation 0.55). The 2+ and 3+
thresholds were not tested against graded intensities: no openly licensed
set with graded cells was found.

### Stain normalisation

**Normalise the stains on screen** fits the slide's tissue on a low-power
picture (at most 1024 px) and maps every tile to a target, before
brightness, contrast and gamma. It is display only; the figure caption and a
review decision's display record say which method was on.

- **Macenko** (Macenko et al. 2009): the two stain vectors are the robust
  extremes (1st and 99th percentile of angle) in the plane of the top two
  eigenvectors of the tissue's optical density, and each stain's 99th
  percentile amount is mapped to the target's.
- **Reinhard** (Reinhard et al. 2001): the mean and standard deviation of
  each lαβ channel over the tissue are moved to the target's.

Pixels with an optical density under 0.15 in any channel count as glass and
are left out of the fit. The target is the fit of the example section that
comes with the app. On a GTEx H&E slide from another source and scanner
(`tests/fixtures/pathology/dicom-wsi/gtex`), normalised to it: the
refitted Reinhard statistics move from 0.63 to 0.16 from the target's
(Euclidean distance in lαβ mean and standard deviation), and the refitted
Macenko haematoxylin vector from a cosine of 0.79 with the target's to 1.00.

A model can ask for stain normalisation of its input in its manifest:

```json
"stainNormalization": { "method": "macenko" }
```

with an optional `target` (Macenko: `vectors`, two `[r, g, b]` optical
density vectors, and `maxC`, two numbers; Reinhard: `mean` and `std`, three
numbers each). The run fits its region once and normalises every patch
before the manifest's `normalization`. The Result JSON records the manifest's
setting under `model.stainNormalization`, and the method, the target and the
region's own fit under `result.stainNormalization`.

### Scores

**Scores** turns cells into biomarker scores and shows, for each, the
formula and the counts behind it. They are research tools: numbers to
compare with a reader's or a product's, not a diagnosis. The cells are the
built-in ones (**Find cells in view**) or **A cells file**: GeoJSON points in
level-0 pixels, the class in `classification.name` (for example
`Tumor: Positive`, `Immune cells: Negative`, `Excluded`) and, when known,
the bin in `bin` (`0` to `3+`); outlines count at the centre of their box.

| Score | Formula |
|---|---|
| Ki-67 index | positive tumour nuclei (1+ or more) ÷ counted tumour nuclei × 100 |
| H-score | 1 × %1+ + 2 × %2+ + 3 × %3+ of counted cells (0 to 300) |
| Allred | proportion score (0 none, 1 under 1%, 2 1 to 10%, 3 over 10% to a third, 4 to two thirds, 5 more) + intensity score (the mean bin of positive cells, rounded, 1 to 3) |
| Membrane 0 to 3+ | 3+: complete intense rings in over 10% of tumour cells; 2+: complete weak to moderate rings in over 10%; 1+: incomplete rings in over 10%; else 0, as ultralow (some incomplete rings) or null (none). A ring is complete from 90% stained and incomplete from 10%. 1+ is in the low group, and 2+ is when an in situ test is negative, which the app cannot know |
| TPS | PD-L1 positive tumour cells ÷ all tumour cells × 100 |
| CPS | (positive tumour cells + positive lymphocytes + positive macrophages) ÷ all tumour cells × 100, at most 100 |
| Mitoses per area | mitotic figures (a GeoJSON file of points) in the hotspot ÷ its area |

Built-in cells have no cell kinds, so each counts as a tumour cell and CPS
equals TPS for them. For the membrane score, find the built-in cells with
the DAB read in the membrane ring.

**Suggest hotspot** (Ki-67 and mitoses) places the fixed-area circle that
holds the most positive cells or mitoses, its centre on a grid of a quarter
radius, draws its ring and goes to it; the Ki-67 index inside it is shown
beside the whole index. Areas are in mm² (breast mitoses 1.96, meningioma
1.6, neuroendocrine 2, GIST 5, or a small 0.5 mm² hotspot), never in fields.

**Save score (CSV)** writes `slide_id,score` for the slide id typed: the
Ki-67 index (in the hotspot when one is placed), the H-score, the Allred
total, the membrane level or TPS. A scored study reads it as a reader's or a
product's scores, on the plan's scale; results already locked are not
changed.

## SAM

1. In the **Segment** step, click **Download** next to the recommended SAM 2.1 Tiny (about
   59 MB, the smallest). The other checkpoints and **Use your own encoder and decoder
   URLs** are under **Other SAM models**; **Choose model files** loads a manifest and ONNX
   files from disk.
   Downloads come from Hugging Face and are cached in browser storage.
2. Choose a region size (512 to 8192 px), click **Place region**, then click
   the slide. The region is a square around the click, kept inside the
   slide and drawn as a dashed rectangle.
3. Click **Encode region**. The region is resampled to the encoder input
   (1024 px for SAM 1 and 2).
4. Add prompts: **Point** (click to include, shift-click to exclude) or
   **Box** (drag). **Text** appears only for checkpoints that accept text.
   Prompts outside the region are ignored.
5. **Generate mask** shows a blue preview with the predicted IoU. **Keep
   mask** turns it green and makes it available in Export; **Discard**
   drops it.

Only one kept SAM mask exists at a time; keeping a new one replaces it.
The mask resolution is the encoder input size over the region, so a 4096 px
region gives one mask pixel per 4 slide pixels. Local files cannot carry the
`.onnx_data` weight sidecars that SAM 2.1 and SAM 3 exports use; load those
by URL.

See [SAM.md](SAM.md) for the manifest format and compatible exports.

## Tools

- **Pan**: drag to move, wheel to zoom.
- **Measure**: drag to draw a line; the length is shown in µm (or pixels
  without a resolution) in the lower left.
- **Brush** and **Eraser**: paint labels 1 to 6 on the slide. Labels go by
  name ("Label 1" until you rename it under **Name of this label**); the
  brush mask's JSON gives each value its name, number and colour. The brush
  layer covers the whole slide at up to 4096 px on its long edge, so on a
  100 000 px slide one brush pixel is about 25 slide pixels.
- **Scale bar and zoom** (lower left, above the slide's details): a scale
  bar of a round length (1, 2 or 5 × 10ⁿ µm) and the zoom in µm per screen
  pixel, with presets from 16 µm to 0.25 µm, no finer than 8 screen pixels
  per slide pixel. Both are read off the view transform, so they stay right
  when the slide is turned or mirrored or its pixels are not square. Without
  a µm per pixel, the bar says there is no scale.
- **Zoom in**, **Zoom out**, **Fit**, **Slide pixels** (one slide pixel
  per screen pixel; it was called 1:1) and **Reset** (fit, turn upright and clear the measurement;
  overlays and painting stay).
- **Compare** (Open): **This slide twice** opens a second pane on the right
  on the same tile loader; **Another slide…** opens a second slide there
  (for example a serial section). The panes pan, zoom, turn and mirror
  together while **Move together** is on, linked in µm when both slides
  have a resolution (so slides scanned at other resolutions, or with pixels
  that are not square, show the same tissue size), else in pixels. Either
  pane can lead. Turn **Move together** off to move one pane alone (it then
  has its own turn and mirror buttons); turn it on again and the two keep
  the offset they had, so two sections can be lined up by hand. The second
  pane shows the first pane's layers you tick in its corner, so one slide
  can be shown with two layer sets. Opening another slide in the first pane
  closes the second.
- **Layers** (Open): every layer has **Show** and an opacity slider. The
  model result opens at 55 %, the brush (Reviewer) at 70 %, the overlays and
  SAM at 100 %. The reference is drawn as a double line, the products as
  dashed lines. The key on the slide lists the layers that hold something,
  each with a box to show or hide it. Show, hide and opacity change only
  what is drawn on screen and in the current view PNG, never an export's
  data.
- **Mark tools** (the bar at the slide's top left; the list is under
  **Segment › Marks**). They draw on the Reviewer layer, so its show, hide
  and opacity apply to them.
  - **Count cells**: click a cell to count it. `C`, `N` and `X` pick
    Counted (circle), Negative (square) and Excluded (cross).
  - **Rectangle** (`Q`) and **Ellipse** (`E`): drag. **Polygon** (`P`):
    click each corner; double-click, `Enter` or a click on the first corner
    closes it, `Backspace` takes the last corner back. **Freehand** (`L`):
    drag round the area.
  - **Counting region** (`G`): click to place a circle of a set area: breast
    mitoses 1.96 mm² (10 fields 0.5 mm across), meningioma 1.6 mm², NET
    2 mm², GIST 5 mm², or another area. It needs the slide's µm per pixel.
    Field sizes differ between microscopes, so areas are given in mm².
  - Each shape shows its area (µm², or mm² from 0.1 mm²), its perimeter and
    the cells counted inside it. Areas and lengths are worked out with the
    slide's µm per pixel along x and along y, so they are right for pixels
    that are not square. Shapes are kept in level-0 pixels, so they stay on
    their tissue when the slide is turned or mirrored.
  - Notes are coded: Missed object, False alarm, Reference wrong, Artefact,
    Out of focus or Unsure.
  - `Ctrl+Z` (`⌘Z`) undoes, `Ctrl+Shift+Z` or `Ctrl+Y` redoes, `Escape`
    puts the tool down, `Delete` removes the selected mark.
  - **Save GeoJSON** writes QuPath-style annotations in level-0 pixels:
    points as Point features classed Counted, Negative or Excluded, shapes
    as closed Polygons (an ellipse as 128 corners) classed by their note,
    with their area and perimeter. **Add from GeoJSON** reads such a file
    through the same reader as the overlays. An ellipse comes back as its
    outline and holes are left out.
  - Annotation and overlay files made in another program are read only for
    slide formats whose level-0 frame is checked against OpenSlide, the
    reader most such programs use. MRXS is checked on a real slide (CMU-1,
    CC0): the same size and the same pixels at the same coordinates, one
    pixel off in any direction at least twice as different. SCN and CZI
    files are refused with error 10: on a real SCN slide (Leica-1) TAMIAS's
    level 0 is the slide's first image while OpenSlide's is the whole slide
    around it, 10,778 px right and 35,096 px down of it, and a program may
    use either; CZI is not checked yet against a reader that decodes JPEG
    XR. The opt-in test is `tests/pathology.slide-frame.test.ts`
    (`TAMIAS_REAL_SLIDES`, `scripts/real-slides/fetch.sh`).
- **Turn left**, **Turn right** and **Mirror**: turn the slide 90° at a time
  and mirror it left to right. With the slide focused, `[` and `]` turn it
  and `M` mirrors it. The state is shown under the tools (for example
  "Turned 90°, mirrored"). The model mask, SAM, the brush, the ruler and the
  cursor readout are all drawn through one view transform, so they stay on
  the same tissue, and the readout and the ruler give the same slide pixels
  and lengths in every orientation. Turning and mirroring change the view
  only, never a result or an export's coordinates. OpenSeadragon's own `R`,
  `F`, `J` and `K` keys stay off.
- **Magnifier lens** (in the slide tools, or `Z` with the slide focused): a
  round lens follows the pointer and shows the tissue under it at 2, 4 or 8
  times the view's zoom, read from the slide's own pixels and turned and
  mirrored with the view. The cursor readout still reads the pixel under its
  centre.

## Export

Each export downloads a file (or asks where to save it in browsers with the
File System Access API). File names are
`<slide>__<model>__<UTC time>__<part>` with only letters, digits, `.`, `_`
and `-`. `<slide>` is `slide-` and the first 12 hex digits of the slide's
SHA-256, never its file name, which is often an accession number; the
example keeps its own name. The result and mask JSON, the audit log and
Recent files use the same neutral name (Recent files lists the format and
size, with no path); the file name is shown only while the slide is open.
Every JSON file carries `"researchUseOnly": true` and the statement
"Research use only. Not for diagnostic use. Generated on this device by
TAMIAS; nothing was sent anywhere."

| Button | Files |
|---|---|
| Overlay PNG | the result in the colours shown on screen |
| Label mask PNG (score map PNG for heatmaps) | 8-bit greyscale; pixel value = class index (or score × 255) at the model's resolution |
| Result JSON | slide size, SHA-256 and the resolution the run used with its source, model name, version, licence, SHA-256, settings (including activation and pad colour), labels and colours, the covered region, the transparent label, provider, duration, per-label pixel counts, classification or detection records, the measurement, and the names of the PNG files |
| Brush mask and measurement | greyscale PNG with the brush labels (if anything was painted) and a JSON with its placement on the slide and the measurement |
| SAM mask PNG and JSON | 0/255 mask over the SAM region, with the region, model name and prompts |
| Current view PNG | the viewer as shown, including overlays, with a band under it: scale bar and key, then the display settings |
| De-identified slide copy | the slide without its label, macro and overview images and without identifying metadata (below); a ZIP of the instances for a DICOM slide |
| Add view to PDF report | keeps the view as shown, with its µm per pixel and the overlay's key, for the PDF report of a locked study (Evaluate, results page; [EVALUATION.md §18](EVALUATION.md#18-pdf-evaluation-report-379)) |

The result PNGs cover the region in the JSON (`result.roi`, level-0 pixels)
at `result.mpp` on both axes. `result.slideMpp` gives the slide's resolution
across (`x`) and down (`y`) that the run resampled by: when a slide's pixels
are not square, each axis is resampled by its own value, and the screen shows
both (for example `0.329 × 0.327 µm/px`). The slide SHA-256 is computed in the background when the
slide opens, a few megabytes at a time, without a second copy of the file;
an export made before it finishes waits for it.

### DICOM exports

Under **DICOM** in the Export step, three objects of the standard, written on
this device with dcmjs (Explicit VR Little Endian), each a `.dcm` file:

| Button | Object | What it holds |
|---|---|---|
| DICOM SEG | Segmentation (1.2.840.10008.5.1.4.1.1.66.4) | **Segmentation from** the model result (one BINARY segment per class shown, the background left out; a heatmap is one FRACTIONAL segment, probability 0 to 255), the brush mask (one segment per label painted, MANUAL) or the SAM mask (SEMIAUTOMATIC). The total pixel matrix is the whole slide at the mask's resolution, stored TILED_SPARSE in 256 px tiles: only tiles with pixels of a segment are frames, each with its segment number and its position (Plane Position (Slide)). Pixel spacing is the mask pixel in mm. Each class has a code of its own (scheme `99TAMIAS`); no standard code is claimed for a model's class. |
| DICOM annotations | Microscopy Bulk Simple Annotations (1.2.840.10008.5.1.4.1.1.91.1) | Detections, a group per class: a RECTANGLE per box with its score; the ruler as a POLYLINE with its length in µm. 2D coordinates on the slide's total pixel matrix. |
| DICOM SR measurement report | Comprehensive SR (1.2.840.10008.5.1.4.1.1.88.33), TID 1500 Imaging Measurement Report | A measurement group per measurement: the ruler's length in µm with its line as SCOORD, each class's area in µm² from a segmentation result, each class's count from a detection result. Observer: the app as a device. |

Coordinates are level-0 pixels of the slide, the top left corner of the top
left pixel at (0, 0) (pixel centres at .5), columns first: the frame SCOORD
and 2D annotations use. When the slide is a DICOM whole-slide image, each
object refers to it: its study, frame of reference, series and base-level
instance (and the SEG takes its slide origin and orientation), and the
SR's regions are SCOORD on that instance. Otherwise the objects refer to no
image, the SR leaves its regions out, and the SEG and annotation objects
name the slide by its SHA-256 in their content description. The patient and
study modules are always left empty: nothing about the patient is copied or
invented.

Checked by tests that write each object and read it back (geometry, labels
and values the same; SEG frames equal to the mask pixel for pixel) on the
example section and on the GTEx DICOM slide in the fixtures. The files of
those tests were also read with highdicom 0.29.1 (SEG total pixel matrix,
annotation groups with their measurements, and the SR as a TID 1500 report
with a planar ROI group for the ruler).

### De-identification on export

Every file the Export step writes goes through a last check before it is
saved: PNG text, time and EXIF chunks are dropped; JPEG EXIF, XMP, IPTC,
vendor blocks and comments are dropped (JFIF, the ICC profile and Adobe colour
stay); JSON keys that can carry a person's details (patient name, ID, birth
date, sex, age, accession number, barcode, label text, container and specimen
identifiers, record number, original file name or path, operator, institution,
referring physician) are dropped at any depth.

**De-identified slide copy** writes the open slide again, named
`slide-<sha>__deidentified.<ext>`, never by its file name. The image tiles are
copied byte for byte, so the copy opens and decodes like the original.

- **TIFF-based slides** (pyramidal TIFF, OME-TIFF, SVS, NDPI, SCN): label,
  macro and overview images are taken out of the image chain and their pixels
  and text overwritten with zeros, by the rules the slide loader uses to set
  them aside (a description line starting with label, macro or overview, a
  non-zero NewSubfileType in a pipe-description file, an NDPI SourceLens of 0
  or less, a transparency mask, an OME image named label, macro or overview).
  DocumentName, PageName, DateTime, Artist, HostComputer, XMP, IPTC,
  Photoshop, the EXIF text tags and every private text tag are zeroed. A
  pipe-delimited description keeps its layout segment and the keys a viewer
  needs (AppMag, MPP, StripeWidth, Left, Top, the line camera offsets, Focus
  Offset, OriginalWidth and OriginalHeight, exposure, DisplayColor, Filtered,
  Gamma, ICC Profile); file name, title, date, time, user, barcode, scanner
  and image IDs go. OME and SCN XML lose dates, people, barcodes, serial and
  lot numbers, file names, image names and free descriptions. Other free text
  is zeroed.
- **DICOM slides** (one ZIP, one file per instance): LABEL and OVERVIEW
  instances are left out. Every name, date and time is emptied, as are the
  patient, study and accession identifiers; the container and specimen
  identifiers become the neutral name; descriptions, institution, station,
  device serial number, label text, barcode, request and clinical trial
  attributes and private attributes are dropped, inside sequences too.
  Instance, series, study, frame of reference, pyramid and specimen UIDs are
  replaced by `2.25` UIDs derived with a key made for this export, so the
  instances still form one pyramid and cannot be linked back. Patient Identity
  Removed is YES and De-identification Method says what was done.
- **PNG and JPEG slides**: their metadata, as for derived files above.

Other formats (MRXS, CZI, JPEG 2000) are not copied. The copy is made in
memory: a slide needs about twice its size free. A DICOM slide over 4 GB
cannot be written as one ZIP. Pixels are not changed: text burnt into the
tissue image itself (a pen mark, a written note scanned with the slide) stays.
Tests: `tests/pathology.deid.test.ts` (the IDC fixtures' SENTINEL markers,
written marker files, the example slide and, with `E2E_WSI_DIR`, real SVS
files with label and macro images) and `e2e/pathology-deid.spec.ts`.

## Slide library

Library › Pathology slides (`#/library/slides`) keeps the slides you work on,
per profile, on this device. Open a slide in Pathology and choose **Add to
slide library** in the Open step. A slide is kept by its SHA-256 and its
neutral name (`slide-` and the first 12 hex digits), with its format, file
size, size in pixels and µm/px: never its file name, a path, or anything from
its label or header.

- **Studies and tags:** click a slide's name to set its study (a name you
  type) and add or remove tags.
- **Worklist status:** to do, in review or done, set in the list or in the
  Open step while the slide is open.
- **Search and filters:** by name, study or tag, and by study, tag and status.
- **AI-based priority:** each model run on a slide in the library records a
  score from 0 to 1 with the model's name, version and SHA-256 (a newer run of
  the same version replaces it): the share of the region labelled for a label
  mask, the highest score for patches, boxes or a heatmap. **Import result
  JSON** reads the same score from a result JSON exported here (a heatmap's
  scores are in its PNG, so it has none). Order by a model's score to put the
  highest first; slides without a score from that model come last.
- **Open in Pathology** asks for the file and checks it: the Open step says
  whether the file opened is the slide chosen in the library, by SHA-256.

Deleting the profile deletes its library. Tests:
`tests/pathology.slide-library.test.ts`, `e2e/pathology-slide-library.spec.ts`.

## Slide lists for a product evaluation

A locked-plan product evaluation (#258) of a pathology product reads three
kinds of table (CSV, TSV or .xlsx), on this device. There is no screen for
it yet; the plan and results pages come later.

- **Slide list**, one row per slide: `slide_id` (required), `patient_id`,
  and optionally `case_id` (part), `block_id`, `site`, `scanner`,
  `scanner_model`, `stain`, `stain_batch`, `specimen` (biopsy, resection,
  cytology, excision or other), `tissue`, `magnification`, `mpp` (or
  `mpp_x` and `mpp_y`, 0.05 to 20 µm/px), `slide_sha256` and `size`.
- **Reference**: `slide_id` and `reference` (1 or 0; empty when a slide has
  none, which is counted and never read as negative).
- **Scores**: one file per product, `slide_id` and `score`. An empty score is
  "no output" for that slide, counted and handled by the plan's failure rule.
- Optionally an **exclusion list** of `patient_id` (for example a product's
  training patients). Those patients' slides are left out and counted.

Ids must already be pseudonyms. A slide, patient, case or block id that looks
like an accession number (`S24-012345`), a barcode, a name (`DOE^JANE`) or a
date is refused, with the whole file: nothing of it is kept. Every id is
replaced by a salted pseudonym before anything is stored; other columns are
not read.

The plan says whether patient ids are the department's own (one patient at
two sites is one patient, and is listed) or only unique within a site, and
whether a slide without a patient is refused or counted as its own patient.
Before the lock the data check shows counts only: slides, patients, parts,
sites, reference positives and negatives, slides without output per product,
and rows that give a slide twice, list one slide file under two slide ids
(the same SHA-256) or are not in the slide list. The last three keep the plan
from being locked. The plan's aggregation rule (highest or mean slide score,
or any slide positive) says how slides make one result per part or patient.

The slide pixels are not hashed at lock: the slide list's `slide_sha256`
column is. When you open a slide whose file name (without the extension) is
a slide id in a locked study's slide list, or whose SHA-256 is in it, the
Open panel says whether it matches. A file under a listed slide id with
another SHA-256 shows "This file is not the slide the locked study was
planned on".

The plan also says whether the readers see slides through their colour
profile (`slideDisplay.colourProfile`: `applied` or `not-applied`; new plans
start at `not-applied`, the slides as stored). A slide that matches opens
with that setting, and the switch under Display is locked to it. Changing it
after the lock is an amendment. See
[Colour profile, brightness, contrast and gamma](#colour-profile-brightness-contrast-and-gamma).

### Agreement map

With a review item of a locked study open on its slide, **Open › Agreement
map** colours the chosen product's findings and the reference's on the
slide, after the item's first look:

- **Agree** (green, solid line, circle): a product finding matched to a
  reference finding.
- **False alarm** (orange, dashed line, triangle): a product finding that
  matched nothing.
- **Missed** (sky blue, dotted line, square): a reference finding nothing
  matched.

The matching is the study's own: the locked match rule at the product's
operating point, with the plan's failure rule and cell-class rule, chosen
as the results choose them and run by the same matcher, so the Missed and
False alarm findings are the ones the result counts for that slide (a test
checks this on every slide of a cell study). Findings the rule
does not count (duplicates, below the operating point, with an ignored label
or outside the region) are not drawn; the key on the slide says how many
there are. The three colours differ by ΔE ≥ 40 under deuteranopia and
protanopia, and each has its own line and marker. The reference and product
outlines are hidden while the map is on and come back when it is off.

## Limits

- Slides are read into browser memory; very large SVS or NDPI files may
  exceed what the browser allows. Inference also gives the worker its own
  copy of the file.
- NDPI files over 4 GB (the whole file would have to be held in memory and
  their 32-bit offsets read with their high bits), Ventana BIF, CZI with LZW
  or split over several files, and the other cases in
  [Support by format](#support-by-format) must be converted to OME-TIFF
  first.
- Only the first image series and one channel and focal plane are shown;
  there is no focal-stack or channel selection (see
  [Channels and focal planes](#channels-and-focal-planes)). For Leica SCN that
  means the first brightfield image.
- DICOM whole-slide images with signed samples above 8 bits, more than 16
  bits, 12-bit JPEG or JPEG XL above 8 bits are refused with the reason; their
  label and overview images are not shown.
- There is no stain normalisation.
- Segmentation overlap is last-write-wins (no soft blending).
- The model overlay and the SAM overlay each hold one result; a new run
  replaces the previous one.

## Privacy

No upload and no server. Slides, models and results stay on the device.
The only network requests are the ones you start: SAM checkpoints from
Hugging Face. The example kit comes with the app. The
local audit log records each run's slide by its neutral name (`slide-` and
the first 12 hex digits of its SHA-256; the example keeps its own name) and
its SHA-256, with the model's name and SHA-256, the region, the resolution,
the provider and the timing. It never records the slide's file name or any
image data.
