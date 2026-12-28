# Ki-67 study with a locked scoring region (#288 E6)

Made-up tables and annotations for a Ki-67 study whose plan locks an annotated scoring region. No
patient data and no slide images: the eight made-up slides, patients and scores of
`tests/fixtures/pathology-ki67`, with a µm per pixel of 0.25 in the slide list (SL-0108 has none, so its
distances are in pixels).

- `slides.csv`, `reference.csv`, `product-a.csv`: as in `tests/fixtures/pathology-ki67`, plus the `mpp`
  column.
- `region.geojson`: the scoring region file the plan locks by its SHA-256. One feature per slide of the
  class "Invasive tumour", in level-0 pixels: a square on SL-0101 (with a "Stroma" feature beside it,
  which is not used), a square with a square hole on SL-0102, a MultiPolygon of two squares on SL-0103,
  a triangle on SL-0104 and a square on each other slide.
- `product-a-positions.geojson`: the positions Product A scored, as MultiPoints per slide. On SL-0103
  two of its five points lie outside the region (500 px and 200 px from it, 125 µm and 50 µm); one sits
  on an edge, which counts as inside. Every other point is inside.
- `reference-positions.geojson`: the positions the reference scored, all inside the region.
