# Tiled JPEG 2000 test fixture

`colon-tiled.jp2` (124,153 bytes) is the top left 2500 × 1000 pixels of the
app's example tissue slide, `examples/pathology/colon_he_cptac_coad.jpg`,
encoded as a JP2 file in 512 × 512 codestream tiles (5 × 2, the right and
bottom ones partial), five wavelet levels, irreversible, 60:1, by OpenJPEG's
`opj_compress`. `scripts/build_jp2_tiled_fixture.py` makes it and writes
`jp2.json`. Used by `tests/pathology.jp2-tiles.test.ts`, which lowers the
whole-decode limit so this small image is decoded tile by tile, as images
over 64 megapixels are.

Source and licence: as the example slide (`examples/pathology/README.md`),
CPTAC-COAD from the NCI Imaging Data Commons, **CC BY 4.0**.

> Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024).
> DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo.
> https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0. Changed: one pyramid level
> cropped to 2560 x 1024 px and saved as JPEG; for this file cropped to 2500 x 1000 px and saved
> as tiled JPEG 2000.
