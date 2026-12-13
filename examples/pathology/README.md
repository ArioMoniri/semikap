# Pathology examples

A small kit for checking the pathology workflow end to end: a real tissue
slide and a tiny model. Both come with the app, so nothing is downloaded.

| File | What it is |
|---|---|
| `colon_he_cptac_coad.jpg` | 2560 × 1024 px region of a real H&E slide: a whole section of colon tissue at low power (4 µm/px). 494 KB. Source and licence below. |
| `colon_he_cptac_coad.json` | Sidecar: the scan resolution (`"mpp": 4.0`), which a JPEG cannot carry, and the source, licence, credit line, derivation and SHA-256 of the image. The app reads the row's source and licence from it. |
| `tissue_mask.onnx` | 457-byte ONNX graph without trained weights (Apache-2.0, like its manifest and the repository), written by `scripts/build_tissue_mask_onnx.py`. It labels a pixel as tissue when it is clearly darker than bare glass. A pipeline check, not a tissue detector. |
| `tissue_mask.json` | Manifest for the model: 4.0 µm/px, 256 × 256 patches, segmentation with labels background and tissue. |

No drawn or made-up image is in the kit. `SOURCES.json` is the full record of
the slide's source, licence evidence and derivation, in the layout of
`examples/real/SOURCES.json`; it holds nothing about the person (no case id,
age, sex or dates).

## The slide: source, licence and credit

| | |
|---|---|
| Source | [NCI Imaging Data Commons](https://imaging.datacommons.cancer.gov/) (IDC), data version 25, collection **CPTAC-COAD** (`cptac_coad`): H&E slides of the National Cancer Institute's Clinical Proteomic Tumor Analysis Consortium colon adenocarcinoma cohort |
| Data set | "DICOM converted Slide Microscopy images for the CPTAC-COAD collection", <https://doi.org/10.5281/zenodo.12666784> |
| Licence | **CC BY 4.0**, <https://creativecommons.org/licenses/by/4.0/>: copying and redistribution, also of changed versions, with credit |
| De-identified by | TCIA, before publication; converted to DICOM by IDC |
| Series | SeriesInstanceUID `1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.2.0` (series description "HE", 40× scan, 46,080 × 24,733 px at 0.25 µm/px) |
| Instance used | SOPInstanceUID `1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.28.0`: the 2880 × 1545 px pyramid level, pixel spacing 0.0040016 mm, JPEG 2000; `s3://idc-open-data/d77f85fb-b172-4077-90d2-1c48b07c53a8/c7b53ed9-3dd3-4e10-886e-9784ded4f017.dcm`, SHA-256 `a69a1c8605429587e8c3179394a14caaf4e8a0e8a8be29b0ed24af93f164352b` |
| Shipped file | SHA-256 `1c9ab3217dfbb760918e9cbdfb4d77e47d732f05db0abcffa84e29f9e7b93dea` |

The licence and the de-identifying party were read from IDC's own index on
2026-12-13, not from a third-party page: `collections_index.sources[].license`
and `.provenance` for the collection's slide microscopy source, and
`index.license_short_name` (`CC BY 4.0`) and `index.source_DOI` for the series.

Credit line, as the app shows it under **Credit** in the example's row:

> Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024).
> DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo.
> https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0. Changed: one pyramid level
> cropped to 2560 x 1024 px and saved as JPEG.

### How the file was derived

`python3 scripts/build_pathology_example.py` (needs `pydicom`, `pillow` with
OpenJPEG and `numpy`) does all of it:

1. Downloads that one instance from IDC's public bucket and checks its SHA-256.
   The slide's label and overview (macro) images are separate instances of the
   series; they are never downloaded.
2. Decodes its 84 tiles of 256 × 256 px into the 2880 × 1545 px level.
3. Keeps the rectangle x 0 to 2560, y 0 to 1024: the whole tissue section. The
   part cut off is bare glass. No resampling.
4. Saves the pixels as a progressive JPEG, quality 72, 4:2:0 chroma. The file
   is written from the pixel array alone, so it holds a JFIF header and image
   data only: no EXIF, ICC profile, comment, date, case id or UID.
   `tests/pathology-example.test.ts` checks that, and the SHA-256 above.

The source level's pixel spacing is 4.0016 µm; the sidecar declares 4.0 µm/px
(0.04 % smaller), so the model's 4.0 µm/px patches are the slide's own pixels.

A larger slide at full resolution is not offered as a download yet.

## Using the kit

Running the model needs the model runtime, which a browser caches on first use
(or with Settings › Storage › Make available offline). In Pathology, click
**Open the example** in the empty viewer (or **Open › Examples › Open**). The
slide and its model open together, the ruler works in µm, and the row's next
step is **Run on whole slide**: the tissue section turns green, bare glass
stays clear (about 36 % of the image is marked). See
[docs/PATHOLOGY.md](../../docs/PATHOLOGY.md) for the rest.

To load the files by hand instead: open `colon_he_cptac_coad.jpg` with **Open
slide**, enter 4 µm/px when the Run step asks for the resolution, then pick
`tissue_mask.onnx` and `tissue_mask.json` in **Model**.

## Real slides to try

| Source | License | What you get |
|---|---|---|
| [CAMELYON16](https://camelyon16.grand-challenge.org/Data/) | CC0 | Sentinel lymph node H&E, pyramidal TIFF |
| [PANDA](https://www.kaggle.com/competitions/prostate-cancer-grade-assessment) | CC BY-SA 4.0 | Prostate biopsy TIFFs |
| [TCGA](https://portal.gdc.cancer.gov/) | NIH data use terms | Aperio SVS |
| [HuBMAP](https://portal.hubmapconsortium.org/search?entity_type%5B0%5D=Dataset) | CC BY 4.0 | OME-TIFF |

These datasets are released for research use and may carry citation or
registration requirements; check each one's terms before publishing
derived results.

TIFF, OME-TIFF, SVS and NDPI open directly. Re-save JPEG 2000 compressed
SVS files with JPEG tiles:

```sh
vips tiffsave input.svs out.tif --tile --pyramid --compression jpeg --Q 90 --bigtiff
```

Convert NDPI files over 4 GB, and CZI, MRXS or SCN files, to OME-TIFF:

```sh
bioformats2raw input.svs out.zarr
raw2ometiff out.zarr input.ome.tif
```

or in QuPath: File > Export > OME-TIFF.

## Using your own model

Export a patch model to ONNX with input `[1, 3, H, W]` and write a manifest
like `tissue_mask.json` with the model's resolution, patch size, stride,
normalisation and output labels. State `activation` (`softmax`, `sigmoid`
or `none`) when the model is a classifier or heatmap. The manifest fields
and expected output shapes are listed in [docs/PATHOLOGY.md](../../docs/PATHOLOGY.md#models).
