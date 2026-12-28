# Cell classes, unit fixture (#288 E5)

Made-up numbers for the results engine: no image and no patient data. Written by
`python3 -I scripts/make_fixture_e5.py`; `Rscript scripts/stats_refs_e5.R` writes `refs.json` from
`counts.csv`.

- `units.json`: seven slides of five patients (slide-05 has no product output), at 0.5 µm per pixel,
  each with reference and product cells (points) labelled with a class value: "Positive" or
  "Tumor: Positive", "Negative", "Stroma" or "Lymphocyte". A matched product cell sits 3 px right and
  2 px down of its reference cell (1.80 µm, inside the plan's 4 µm), a duplicate 4 px left of it, and
  false positives and cells below the operating point far from every reference cell (reference cells are
  30 µm apart), so the matching is known from the construction. Tissue areas come from a tissue model's
  mask (pixels × (0.5 × 16 µm)²).
- `counts.csv`: per slide, what the matching must give by construction: reference cells by class, the
  matched pairs (`pair_<reference class>_<product class>`), the false positives and duplicates by product
  class, and the class of the reference cell each duplicate sits next to
  (`dupref_<product class>_<reference class>`), which same-class matching needs.
- `refs.json`: the R reference values (see the script's header).
