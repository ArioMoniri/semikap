# Slide-QC study with a blur test on the example slide (#288 E7)

A made-up study whose slides are blurred copies of regions of the real example slide, so the QC
reference's blur flags are known by construction. No patient data. The slide, patient, case and block
ids, the main reference, the main product's scores and the QC product's flags are invented.

## The image and its licence

Every slide is a 1280 × 768 px window of `examples/pathology/colon_he_cptac_coad.jpg` (SHA-256
`1c9ab3217dfbb760918e9cbdfb4d77e47d732f05db0abcffa84e29f9e7b93dea`): a region of an H&E slide of the
CPTAC-COAD collection from the NCI Imaging Data Commons, licensed **CC BY 4.0**
(<https://creativecommons.org/licenses/by/4.0/>). Source, licence evidence and derivation are in
`examples/pathology/README.md` and `examples/pathology/SOURCES.json`. Credit:

> Clunie, D., Clifford, W., Pot, D., Wagner, U., Farahani, K., Kim, E., & Fedorov, A. (2024).
> DICOM converted Slide Microscopy images for the CPTAC-COAD collection [Data set]. Zenodo.
> https://doi.org/10.5281/zenodo.12666784. Licensed under CC BY 4.0. Changed: one pyramid level
> cropped to 2560 x 1024 px and saved as JPEG; for this fixture, cropped again to 1280 x 768 px
> windows, some 256 x 256 px tiles blurred with a Gaussian of sigma 4 px, and saved as JPEG.

No image is committed here. The copies are made when a test runs, by `e2e/fixtures/qc-blur.ts`:

1. Decode the example JPEG with jpeg-js to RGBA.
2. Crop the slide's window (offsets below).
3. Blur each listed tile (256 × 256 px, on a grid from the window's top-left corner) with a Gaussian of
   σ = 4 px of the unblurred window: a separable kernel of radius ceil(3σ) = 12, weights exp(−d²/2σ²)
   normalised to 1, horizontal then vertical, the window's edges clamped, each channel rounded to the
   nearest integer after each pass. Only the tile's pixels change.
4. Encode with jpeg-js 0.4 at quality 90.

`tests/pathology.slide-qc.test.ts` checks that the source is the example slide (its SHA-256), that each
blurred tile's sharpness (variance of the Laplacian of the luminance) falls below 5% of the original's
while every other tile stays within 20% of it, that each copy's SHA-256 is the one in `slides.csv`, and
that `qc-reference.csv` is exactly the construction. The sharpness measure is only this test's check
that the blur happened: TAMIAS flags nothing itself.

| Slide | Patient | Window offset (px) | Blurred tiles (column, row) |
|---|---|---|---|
| SL-0301 | P-31 | 1024, 0 | (1, 1), (2, 2), (4, 1) |
| SL-0302 | P-31 | 1280, 0 | none |
| SL-0303 | P-32 | 768, 256 | (2, 1) |
| SL-0304 | P-33 | 1024, 256 | (0, 0), (3, 2) |
| SL-0305 | P-33 | 1280, 256 | none |
| SL-0306 | P-34 | 512, 256 | (2, 0), (4, 1) |
| SL-0307 | P-35 | 768, 0 | none |
| SL-0308 | P-36 | 512, 0 | none |

## The files

- `slides.csv`: the slide list, with each copy's SHA-256 and 4 µm per pixel.
- `reference.csv`, `product-a.csv`: an invented yes/no reference per slide and invented scores of a
  made-up Product A, for the main endpoint (sensitivity at 0.5).
- `qc-reference.csv`: the QC reference, by construction: every one of the 15 tiles of each slide, at its
  level-0 position (x, y), with the class `blur` on the blurred tiles and no class on the others.
- `qc-product-q.csv`: invented flags of a made-up QC product Q. It flags 7 of the 8 blurred tiles (it
  misses SL-0304's tile (3, 2)), flags SL-0302's tile (0, 0) as `blur` and SL-0305's tile (1, 1) as
  `fold` though neither is blurred, and has no line for SL-0308 (no output there).

## Worked by hand

Tiles (105 counted: 120 assessed, SL-0308's 15 have no output from Q):

| Class | Sensitivity | Specificity | PPV |
|---|---|---|---|
| any flag | 7 of 8 | 95 of 97 | 7 of 9 |
| blur | 7 of 8 | 96 of 97 | 7 of 8 |
| fold | not estimable (0 of 0) | 104 of 105 | 0 of 1 |

Slides (7 counted; a slide carries a class when any of its tiles does):

| Class | Sensitivity | Specificity | PPV |
|---|---|---|---|
| any flag | 4 of 4 | 1 of 3 | 4 of 6 |
| blur | 4 of 4 | 2 of 3 | 4 of 5 |
| fold | not estimable (0 of 0) | 6 of 7 | 0 of 1 |

Main endpoint (sensitivity of Product A at 0.5): 2 of 4 on every slide; 1 of 1 without the 4 slides the
QC reference flags (SL-0301, SL-0303, SL-0304, SL-0306). Specificity: 2 of 4, and 2 of 3.
