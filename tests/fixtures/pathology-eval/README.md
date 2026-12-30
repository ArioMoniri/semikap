# Pathology study fixtures (#258 D2)

Made-up, pseudonymous slide lists over real public images that ship with TAMIAS. No patient data.

- `slides.csv`: nine slides of six made-up patients at two made-up sites. Each `slide_sha256` is the
  SHA-256 of a real image in the repository: SL-0001 to SL-0008 are `examples/foundation/images/colon_00.png`
  to `colon_07.png` (32 x 32 px crops of the example H&E section, see `examples/foundation/SOURCES.json`),
  and SL-0009 is `examples/pathology/colon_he_cptac_coad.jpg` (see `examples/pathology/SOURCES.json`).
  The slide, patient, case and block ids are invented. They are not the archive's case id.
- `reference.csv`: an invented reference per slide (SL-0008 has none).
- `product-a.csv`, `product-b.tsv`: invented slide scores of two made-up products (product B has no
  output for SL-0006).
- `exclusions.csv`: an invented "training patients" list.
- `fingerprint_reference.py`: computes the pseudonyms and the data fingerprint of this study with the
  Python standard library, for `tests/pathology.slide-study.test.ts`.
