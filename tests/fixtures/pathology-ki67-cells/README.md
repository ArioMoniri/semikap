# Ki-67 cell study with cell classes (#288 E5)

A made-up immunostain detection study for the slide import, the results page and the e2e test. No
patient data. Written by `python3 -I scripts/make_fixture_e5.py`.

No openly licensed set of Ki-67 (or ER) slides with cell annotations exists, so the slides here are
real public images that ship with TAMIAS, listed by their SHA-256 only, standing in for immunostained
slides: SL-0501 to SL-0508 are `examples/foundation/images/colon_00.png` to `colon_07.png` (32 x 32 px
crops of the example H&E section, see `examples/foundation/SOURCES.json`) and SL-0509 is
`examples/pathology/colon_he_cptac_coad.jpg` (CPTAC-COAD via NCI IDC, CC BY 4.0, see
`examples/pathology/SOURCES.json`), at the 4 µm per pixel of that section. The images are H&E; the cell
positions and classes are invented and are not nuclei of these images.

- `slides.csv`: nine slides of six made-up patients at two made-up sites, with their µm per pixel.
- `reference.csv`: a made-up slide-level reference, 1 when the reference index (positive cells over
  positive and negative cells) is 20% or more.
- `product-a.csv`: Product A's slide score, its index as a proportion; SL-0505 has none (no output).
- `reference-cells.geojson`: the reference's cells, one Point feature each, with `properties.slide_id`
  and the class in `properties.classification.name`: "Tumor: Positive" or "Positive" (positive),
  "Tumor: Negative" (negative), "Stroma" or "Immune cells" (excluded). Cells sit on a grid 4 px (16 µm)
  apart (20 px on SL-0509).
- `product-a-cells.geojson`: Product A's cells, with a `score`: a matched cell 1 px (4 µm) right of its
  reference cell (score 0.9; its class sometimes differs from the reference's), a second mark 1 px left
  of a matched cell (0.7, a duplicate), false positives on free grid places (0.8) and cells below the
  operating point of 0.2 (0.1). None on SL-0505.

The plan of `tests/pathology.slide-cells.test.ts` matches cells within 8 µm, greedy by score, with
duplicates ignored, class-blind, and makes the index agreement primary.
