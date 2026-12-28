# Readers' Ki-67 scores (#288 E4)

Made-up Ki-67 scores of three made-up readers on the eight made-up slides of `tests/fixtures/pathology-ki67`,
which hold the slide list, the reference and Product A's scores. No patient data and no slide images.

- `reader-1.csv`, `reader-2.csv`, `reader-3.csv`: one score per slide in percent of positive tumour cells,
  as the D2 import reads a product's score file. Reader 3 gives no score on SL-0107; `13%` checks that a
  percent sign is read.

The comparison uses the slides with a reference, Product A's score and every reader's: SL-0101 to SL-0105
(SL-0106 has no reference, SL-0107 no Reader 3 score, SL-0108 no Product A score).
