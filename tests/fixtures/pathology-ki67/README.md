# Ki-67 study fixtures (#288 E1)

Made-up tables of scores for a Ki-67 study. No patient data, and no slide images: no openly licensed set
of scored immunostained slides was found, so issue #288 tests scored endpoints on tables of scores.

- `slides.csv`: eight made-up slides of six made-up patients at two made-up sites. The slide, patient and
  case ids are invented. The list gives no slide SHA-256, because no slide file stands behind these rows.
- `reference.csv`: an invented reference Ki-67 score per slide, in percent of positive tumour cells
  (SL-0106 has none). `31%` checks that a percent sign is read.
- `product-a.csv`: invented Ki-67 scores of a made-up product (no output for SL-0108).
- `product-a-out-of-scale.csv`: the same with two bad cells, a word in row 4 and 140 % in row 6. It is
  refused, by row, with the plan's scale in the message.
