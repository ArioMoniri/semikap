# LyNSeC 1 crops (IHC nuclei with positive and negative calls)

Two 192 × 192 px crops of real immunohistochemistry images, with every
nucleus outlined and called marker-positive or marker-negative, for the tests
of the built-in nuclei and IHC baseline (`tests/pathology.baseline-nuclei.test.ts`,
`e2e/pathology-builtin-cells.spec.ts`).

| | |
|---|---|
| Source | LyNSeC: Lymphoma Nuclear Segmentation and Classification, Zenodo record 8065174, <https://doi.org/10.5281/zenodo.8065174>, subset LyNSeC 1 (379 IHC images of diffuse large B-cell lymphoma, CD3, Ki-67 and ERG, 512 × 512 px at 40×) |
| Licence | **CC BY 4.0**, <https://creativecommons.org/licenses/by/4.0/> (read from the record's licence field, 2026-12-31) |
| Files | `7.*` and `163.*`: images 7 and 163, the 192 × 192 px square at x 160, y 160 |
| Changed | cropped; stored as gzip of raw RGB (`<id>.rgb.gz`) and of the instance map as 16-bit little-endian (`<id>.inst.gz`); `meta.json` gives each instance's class (1 negative, 2 positive), the most common class under it in the record's class map |

Credit: Naji, H., Büttner, R., Simon, A., Eich, M.-L., Lohneis, P., & Bozek, K. (2023).
LyNSeC: Lymphoma Nuclear Segmentation and Classification [Data set]. Zenodo.
https://doi.org/10.5281/zenodo.8065174. Licensed under CC BY 4.0. Changed: two images cropped
to 192 x 192 px and re-encoded as described above.

The whole set is not committed. `python3 scripts/fetch_lynsec_ihc.py DIR` downloads it at test
time and writes the same layout for all 379 images; `LYNSEC_DIR=DIR npx vitest run
tests/pathology.baseline-nuclei.test.ts` then scores the held-out half.
