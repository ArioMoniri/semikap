# DICOM whole-slide image test fixtures

Small cuts of two real, public, openly licensed DICOM whole-slide images from
the NCI Imaging Data Commons (IDC). The compressed tiles are the files' own,
copied byte for byte; only the header changed. `scripts/build_dicom_wsi_fixture.py`
makes them, and `SOURCES.json` is the full record. Used by
`tests/pathology.dicom-wsi.test.ts` and `e2e/pathology-dicom-wsi.spec.ts`.

| File | What it is | Bytes |
|---|---|---|
| `gtex/level-0.dcm` | GTEx H&E slide, full resolution: 8 × 6 tiles of 240 × 240 px (1920 × 1440 px), JPEG baseline (1.2.840.10008.1.2.4.50), 0.4942 µm/px | 997,952 |
| `gtex/level-1.dcm` | the same area at half resolution: 4 × 3 tiles (960 × 720 px), JPEG baseline | 512,298 |
| `cptac/level-0.dcm` | CPTAC-COAD H&E slide, the pyramid level the app's example is cut from: the top left 4 × 3 tiles of 256 × 256 px (1024 × 768 px), JPEG 2000 (1.2.840.10008.1.2.4.91), 4:2:2 YCbCr codestreams, 4.0016 µm/px | 236,856 |
| `fixtures.json` | size, SHA-256 and, for every tile, its mean RGB and the mean RGB and sharpness of its inside as Pillow decodes it | |

## Sources and licences

| | GTEx | CPTAC-COAD |
|---|---|---|
| Collection | GTEx (`gtex`), healthy post-mortem donors | CPTAC-COAD (`cptac_coad`) |
| Data set | GTEx: DICOM converted whole slide hematoxylin and eosin stained images from the Genotype-Tissue Expression (GTEx) Project, <https://doi.org/10.5281/zenodo.11099099> | DICOM converted Slide Microscopy images for the CPTAC-COAD collection, <https://doi.org/10.5281/zenodo.12666784> |
| Licence | **CC BY 4.0**, <https://creativecommons.org/licenses/by/4.0/> | **CC BY 4.0** |
| De-identified by | GTEx; converted to DICOM by IDC | TCIA; converted to DICOM by IDC |
| Series | `1.3.6.1.4.1.5962.99.1.2218940421.790215425.1720205891589.4.0` (IDC series folder `0dd042f4-35ba-43ce-89f6-e1e07dafdab2`, 4 files) | `1.3.6.1.4.1.5962.99.1.188878827.930833010.1640866418667.2.0` (folder `d77f85fb-b172-4077-90d2-1c48b07c53a8`, 6 files) |

The licences were read from IDC's own index (API v3, `collections_index.sources[].license`
and `index.license_short_name`) on 2026-12-30, IDC data version 26.

Credit lines:

> Clunie, D., GTEx Consortium, Clifford, W., Pot, D., Wagner, U., Kim, E., Sutton, G., & Fedorov, A.
> (2024). GTEx: DICOM converted whole slide hematoxylin and eosin stained images from the
> Genotype-Tissue Expression (GTEx) Project [Data set]. Zenodo. https://doi.org/10.5281/zenodo.11099099.
> Licensed under CC BY 4.0. Changed: two pyramid levels cut to the same 8 × 6 and 4 × 3 tiles, header reduced.

> Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024).
> DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo.
> https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0. Changed: one pyramid level
> cut to its top left 4 × 3 tiles, header reduced.

## What changed in the header

Only what a whole-slide reader needs is kept: the image type, size, tiles,
pixel spacing, optical path with its ICC profile, and the transfer syntax.
Dates, age, sex, specimen and container identifiers and private tags are left
out. The SOP Instance, Series, Study and Frame of Reference UIDs are new
(`2.25` UIDs from a hash of the source UIDs). Patient Name, Patient ID,
Accession Number and Container Identifier hold the test markers
`SENTINEL^NAME^Q7X`, `SENTINEL-ID-Q7X`, `SENTINEL-ACC-Q7X` and
`SENTINEL-SLIDE-Q7X`, so the tests can check that none of them is ever shown,
logged or stored.

## The whole series, for the opt-in suite

`e2e/pathology.spec.ts` ("real slides") opens both series whole, from their
folders, when they are in `E2E_WSI_DIR`. To get them (about 11 MB and 76 MB):

```sh
for s in 0dd042f4-35ba-43ce-89f6-e1e07dafdab2 d77f85fb-b172-4077-90d2-1c48b07c53a8; do
  mkdir -p "$E2E_WSI_DIR/$s"
  curl -s "https://idc-open-data.s3.amazonaws.com/?list-type=2&prefix=$s/" \
    | grep -o '<Key>[^<]*</Key>' | sed 's/<[^>]*>//g' \
    | while read -r k; do curl -s -o "$E2E_WSI_DIR/$k" "https://idc-open-data.s3.amazonaws.com/$k"; done
done
```

The CPTAC-COAD series holds a label image. TAMIAS never decodes it, but it
can show the slide's label: do not commit those files.
