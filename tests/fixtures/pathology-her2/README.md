# HER2 study fixtures (#288 E3)

Made-up tables of HER2 grades for an ordinal study, on the same eight made-up slides of six made-up
patients as `tests/fixtures/pathology-ki67` (the stain column says HER2). No patient data, and no slide
images: no openly licensed set of scored HER2 slides was found, so issue #288 tests ordinal endpoints on
tables of grades.

- `slides.csv`: the slide list, as in the Ki-67 fixtures.
- `reference.csv`: an invented reference HER2 grade per slide, 0, 1+, 2+ or 3+ (SL-0106 has none).
- `product-a.csv`: invented grades of a made-up product (no output for SL-0108).
- `product-a-off-scale.csv`: the same with `4+` in row 4, which is not a level of the scale. It is
  refused, by row, with the plan's levels in the message.
