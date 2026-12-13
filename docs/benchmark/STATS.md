# Corrected statistical tests for model comparison

> See also [EVALUATION.md](../EVALUATION.md) for the paired t-test leaderboard
> (independent test cases, Holm / Benjamini–Hochberg, TOST), decision-aware scoring
> (threshold-weighted Brier, net benefit) and step-level scoring of diagnostic traces.

Adapted from the [`correctR`](https://hendersontrent.github.io/correctR/) R package
(Henderson & Trent). When two models are compared on **resampled** data (CV folds
or repeated train/test splits), the per-fold performance differences are **not
independent** — folds share training data — so a naïve paired t-test
under-estimates the variance and inflates the Type-I error rate. These tests
apply the **Nadeau & Bengio (2003)** variance correction.

Let `d = (d₁ … d_m)` be the per-resample differences between model A and model B
for a chosen metric (e.g. `Dice_A(caseᵢ) − Dice_B(caseᵢ)`). Let `μ = mean(d)` and
`s² = var(d)` (unbiased, n−1 denominator). All tests use a Student-t reference.

### 1. Corrected resampled t-test — `resampledTtest(d, n1, n2)`
For repeated random train/test splits. `n1` = training-set size, `n2` = test-set size, `n = |d|`.

```
t  = μ / sqrt( s² · (1/n + n2/n1) )
df = n − 1
```

### 2. Corrected k-fold CV t-test — `kfoldTtest(d, k)`
For k-fold cross-validation. `k` = number of folds, `n = |d|`.

```
t  = μ / sqrt( s² · ((1/n + 1/k) / (1 − 1/k)) )
df = n − 1
```
(Correction taken verbatim from the correctR source: `(1/n + 1/k)/(1 − 1/k)`.)

### 3. Corrected repeated k-fold CV t-test — `repeatedKfoldTtest(d, k, r, n1, n2)`
For repeated k-fold CV. `k` = folds, `r` = repeats, `n1`/`n2` = train/test sizes.

```
t  = μ / sqrt( s² · (1/(k·r) + n2/n1) )
df = k·r − 1
```

### p-values
- Two-tailed: `p = 2 · P(T ≤ −|t|) = I_x(df/2, 1/2)` with `x = df/(df + t²)`
  (via the regularized incomplete beta function — no external dependency).
- One-tailed (H₁: A > B): `p = 1 − P(T ≤ t)`.

### Numerical precision
Student-t p-values (incomplete beta) match SciPy/mpmath to ~1e-8 across adversarial
grids. The z-based tests (DeLong / McNemar / Wilcoxon / Mann-Whitney) use a normal
CDF built on erfc computed from the regularised incomplete gamma function
Q(1/2, x²) (series and continued fraction, Numerical Recipes §6.2), which matches
`scipy.special.erfc` and `scipy.stats.norm.sf` to 1e-12 relative error from x = 0 to
x = 12 (erfc ≈ 1.4e-64; `tests/normal-erfc.test.ts`). It replaced the Abramowitz-Stegun 7.1.26
erf (absolute error 1.5e-7), whose relative error reached 0.4% at p ≈ 1e-9 and more
below. No reference value in the existing tests changed with the replacement.

## Additional comparison methods

Beyond the correctR corrected t-tests, the suite also implements the methods most
used for comparing radiology-AI models (all pure, all pinned to SciPy/reference
values in `tests/`):

- **DeLong's test** (`roc-compare.ts`) — compares two **correlated ROC AUCs** on
  the same cases (the medical-imaging standard). Fast midrank algorithm; z-test.
  DeLong, DeLong & Clarke-Pearson (1988); Sun & Xu (2014).
- **McNemar's test** (`paired-tests.ts`) — paired correct/incorrect at a
  threshold; exact binomial (b+c<25) or χ² with continuity correction. Recommended
  by Dietterich (1998) for classifier comparison.
- **Wilcoxon signed-rank** — non-parametric paired test (normal approximation,
  tie + continuity correction).
- **Permutation (sign-flip) test** — exact for n≤18, seeded Monte-Carlo otherwise.
- **Bootstrap CI** — percentile CI + p-value for a mean paired difference (seeded).
- **Bayesian correlated t-test** (`bayesian.ts`) — Benavoli, Corani, Demšar &
  Zaffalon (2017): posterior P(A worse) / P(equivalent, via a ROPE) / P(A better),
  using the same Nadeau-Bengio correlation correction.

### References
- Nadeau, C. & Bengio, Y. (2003). *Inference for the Generalization Error.* Machine Learning 52, 239–281.
- Bouckaert, R. & Frank, E. (2004). *Evaluating the Replicability of Significance Tests for Comparing Learning Algorithms.* PAKDD.
- DeLong, E. R., DeLong, D. M. & Clarke-Pearson, D. L. (1988). *Comparing the Areas under Two or More Correlated ROC Curves.* Biometrics 44, 837–845.
- Sun, X. & Xu, W. (2014). *Fast Implementation of DeLong's Algorithm.* IEEE SPL 21(11).
- Dietterich, T. G. (1998). *Approximate Statistical Tests for Comparing Supervised Classification Learning Algorithms.* Neural Computation 10(7).
- Benavoli, A., Corani, G., Demšar, J. & Zaffalon, M. (2017). *Time for a Change: a Tutorial for Comparing Multiple Classifiers Through Bayesian Analysis.* JMLR 18.
- Henderson, T. (2023). *correctR.* https://hendersontrent.github.io/correctR/

- **Paired t leaderboard, TOST, Holm / BH** (`paired-t.ts`) — for independent test
  cases (one score per case per model). Not for CV folds: use the corrected tests above.
  See [EVALUATION.md](../EVALUATION.md#1-paired-comparison-on-the-same-cases).
- **Threshold-weighted score S_ν and decision curves** (`src/lib/eval/decision.ts`) —
  see [EVALUATION.md](../EVALUATION.md#2-decision-aware-scoring).

All local / on-device — the on-prem invariant guard covers `src/lib/stats/` and `src/lib/eval/`.

## Several models, several datasets (`multi-model.ts`, `benchmark/compare.ts`, `benchmark/report-tables.ts`)

Ported from the released line (v0.16.2) and corrected after the review of PR #196. Pure code
with tests; no screen uses it yet.
Input is a cases × models matrix of one measure on one structure of one dataset
(`recordsToMatrix`): complete cases only, one value per model and case (a later record
replaces an earlier one, as in the paired comparison), and a value that is not a number is
missing, so the case leaves that measure's matrix for every model and is counted under
"Missing". A value is missing when exactly one mask is empty (HD95, ASSD and NSD are
undefined) or when surface distances were not computed for the case (HD95, ASSD and NSD;
Evaluate computes them only when asked). Each post-processing variant of a dataset
(`"<dataset> [lcc]"`) is its own dataset.

Structures are named from the records: "whole_liver" (label 1) and "tumour" (label 2) only
for records scored with the liver/tumour groups (`labelGroups: "liver-tumour"`, which
`scoreLiverTumourCase` writes); otherwise from the record's `labelNames`, otherwise
`label_<n>`. The released line named label 1 "whole_liver" whatever the data was. Records with a label mapping (#187) are named from `labelMapping.rows` (each row now records its label `value`). Structures are scored, ranked and compared only within one label-list stamp (`labelListId` + `labelSchemaHash`); the same name under two lists, or two names that print alike ("Kidney (L)", "kidney L"), become separate structures with a suffix (`_2`) and a sentence saying why. A bare `label_<n>` with neither names nor a list is ranked within a dataset only, never compared across datasets.

| Test or measure | Where | Formula source | Reference values in the tests |
|---|---|---|---|
| Friedman χ² with tie correction, mean ranks (1 = best) | `stats/multi-model.ts` `friedmanTest` | Friedman (1937); Demšar (2006) §3.2.2 | `scipy.stats.friedmanchisquare` (`tests/multi-model.test.ts`) |
| Exact permutation p of the Friedman statistic (each case's ranks permuted independently, (k!)ᴺ configurations, computed when there are at most 10⁶). When every case ranks the models the same strict way (F = ∞) only the k! configurations with all rows alike reach the observed statistic, so p = (k!)^(1−N) at any N (k = 3, N = 30: 6⁻²⁹ ≈ 2.7·10⁻²³) | `friedmanExactP` | permutation null of Friedman (1937) | brute-force enumeration with `itertools.product` (k = 3, N = 3 all alike: 1/36, equal to the closed form; k = 2, N = 6: 0.03125 = `scipy.stats.binomtest(6, 6)`) |
| Iman-Davenport F = (N−1)χ² / (N(k−1) − χ²) on k−1 and (k−1)(N−1) df, reported with every Friedman test; when every case ranks the models the same way F is infinite and has no p ("not estimable") | `imanDavenport` (F tail from the incomplete beta) | Iman & Davenport (1980); Demšar (2006) eq. 3 | `scipy.stats.f.sf` (`tests/multi-model.test.ts`, `tests/report-tables-review.test.ts`) |
| χ² survival function | `chi2Sf` (regularised incomplete gamma) | Numerical Recipes §6.2 series / continued fraction | `scipy.stats.chi2.sf` |
| Nemenyi critical difference `CD = q₀.₀₅ · sqrt(k(k+1)/(6N))`, k = 2..10; pairs are listed only when the omnibus test rejects at α = 0.05: the exact permutation p where it is computed, else the Iman-Davenport p; an infinite F turns them on through its exact p, (k!)^(1−N) | `nemenyiCriticalDifference` | Demšar (2006) Table 5a | Demšar's worked example (k = 4, N = 14: CD = 1.25); `scipy.stats.studentized_range.ppf(0.95, k, inf)/√2` |
| Pairwise Wilcoxon signed-rank, two-sided, Holm-corrected: exact when no difference is zero or tied and n ≤ 25, else the normal approximation with continuity correction (zero differences dropped); each result says which. The cutoff of 25 is narrower than SciPy's default (`wilcoxon(method="auto")` is exact up to n = 50), and values equal to 12 significant digits count as tied. Values that are not finite numbers throw | `signedRankTest`, `pairwiseWilcoxonHolm` (approximation from `paired-tests.ts`, Holm from `paired-t.ts`) | Wilcoxon (1945); Holm (1979) | `scipy.stats.wilcoxon(d, method="exact")` and `(d, correction=True, method="approx")`; R `p.adjust(…, "holm")` |
| Holm family: the k(k−1)/2 model pairs of one dataset × structure × measure. There is no correction across measures, structures or datasets | `buildReportFiles` | Holm (1979) | — |
| Mann-Whitney U, two-sided: exact when there are no ties and each group has at most 25 values, else the normal approximation with tie and continuity correction (SciPy's default `method="auto"` is exact only when a group has at most 8 values; ties detected at 12 significant digits; values that are not finite throw); rank-biserial r = 2U/(n₁n₂) − 1. Only between different datasets with the same post-processing, never a dataset and its own post-processed variant (those are the same cases) | `mannWhitneyU`; pairs from `benchmark/compare.ts` `crossDatasetPairs` | Mann & Whitney (1947) | `scipy.stats.mannwhitneyu(a, b, method="exact")` and `(…, method="asymptotic", use_continuity=True)` |
| Percentile bootstrap CI of the median paired difference (2000 resamples, mulberry32 seed 1; descriptive) | `report-tables.ts` `bootstrapMedianCI` | Efron & Tibshirani (1993) | deterministic, brackets the median (`tests/report-tables.test.ts`) |
| Power note: the smallest raw pairwise p of the section against the first Holm threshold 0.05/m; when every pair was tested exactly, the exact bound 2/2ⁿ | `buildReportFiles` | — | `tests/report-tables-review.test.ts` |
| External-only Friedman / Nemenyi (models not trained on the dataset, every case they share) | `buildReportFiles` | as above | `tests/report-tables.test.ts` |
| Normalised surface Dice at τ = 2 and 5 mm: share of the surface voxels of both masks within τ of the other surface (both empty = 1, one empty = 0). Surface voxels are counted, as MONAI's `compute_surface_dice` does; Nikolov et al. weight surface elements by area, so values can differ slightly from theirs | `metrics/segmentation.ts` `surfaceMetrics` | Nikolov et al. (2021), counted as in MONAI | hand-counted masks (`tests/benchmark-extensions.test.ts`) |
| Lesion-wise detection: 26-connected reference components of at least a minimum volume (0.5 mL by default; the caller can change it and the value used is recorded), matched one to one with predicted components over the pairs that overlap: the most pairs (maximum-cardinality matching), then the largest total overlap, then lesions first in raster order (Hungarian algorithm per connected group); a matched lesion is detected, so one predicted blob spanning two lesions detects one, and a blob touching a second lesion does not take that lesion's only match. Predicted components of at least the minimum touching no reference are false positives; pooled sensitivity with a Wilson 95% CI | `metrics/lesions.ts`, Wilson from `benchmark/concordance.ts` | Wilson (1927) | hand-counted masks, including one blob over two lesions, a whole-volume prediction and a case where greedy largest-overlap-first loses a lesion; 300 random masks against `scipy.ndimage.label` + `scipy.optimize.linear_sum_assignment`: no difference; `scipy.stats.binomtest(8, 10).proportion_ci(method="wilson")` |
| Tumour inclusion: share of reference tumour voxels the model labels liver or tumour | `metrics/label-groups.ts`, `metrics/score.ts` | — | hand-counted masks |
| Volume agreement per structure: Bland–Altman bias and 95% limits (bias ± 1.96 SD) and ICC(A,1) with its 95% CI; a note below 5 cases; cases without a recorded or derivable volume are counted | `plots/agreement.ts` `blandAltman`, `agreement/icc.ts` (ICC(2,1) = ICC(A,1)) | Bland & Altman (1986); Shrout & Fleiss (1979); McGraw & Wong (1996) case A | Shrout & Fleiss Table 2 (ICC(2,1) = 0.29), equal to the released ICC(A,1) to 1e-12; the CI against an independent McGraw & Wong computation with `scipy.stats.f.ppf` |
| Label groups (whole liver = liver ∪ tumour; tumour) and FOV (HU ≤ −1500) / largest 6-connected component clean-up. A bare "lesion", "mass" or "cancer" label is the tumour only in a model whose other labels are all liver | `metrics/label-groups.ts`, `metrics/postprocess.ts` | — | hand-counted masks (`tests/label-groups.test.ts`, `tests/postprocess.test.ts`) |

Small samples: the Friedman χ² and the Iman-Davenport F are both approximations; Demšar
(2006) asks for N > 10 and k > 5, and the report says so in every section below that.
Several studies of one patient are treated as independent cases (patient ids are not used
by these tests), so p-values and intervals are optimistic when a dataset holds repeat
studies of a patient.

The report files (`buildReportFiles`) are made from the pseudonymised records of
`benchmark/export-privacy.ts`: case ids, file names and dataset names appear only as salted
pseudonyms (`tests/report-tables-privacy.test.ts`). Free text the report prints (notes, model
names and versions, provider and environment strings, label names) goes through
`sanitizeFreeText`, which masks URLs, file paths to their end (spaces included), relative
paths, file names and DICOM caret names (`DOE^JANE`, `DOE ^ JANE` → `<name>`). A word with a
"/" counts as a relative path when it has three or more names, a file extension on the last
name, a name that reads as a person's (`export/Jane_Doe_ct`), or starts with `./`, `../` or
`~/`; "Dice/HD95", "w/o", "1/2 dose", "MONAI/swin_unetr" and "Liver/Tumour" read as written.
A label name that masking hits is printed as `label_<n>`, never as "path". Only paths, file
names and caret names are detected: a record number or a name written as plain text ("MRN
1234567", "smith_john_19620301") is not, so do not put such identifiers in notes, model
names or label names. It is applied
when text is written, never to a key the report groups by: two models whose names mask
alike stay two models, printed as `<path> (1)`, `<path> (2)` in the order of their original
names.

- Demšar, J. (2006). *Statistical Comparisons of Classifiers over Multiple Data Sets.* JMLR 7, 1–30.
- Iman, R. L. & Davenport, J. M. (1980). *Approximations of the critical region of the Friedman statistic.* Communications in Statistics — Theory and Methods 9(6), 571–595.
- Holm, S. (1979). *A Simple Sequentially Rejective Multiple Test Procedure.* Scand. J. Statist. 6, 65–70.
- Mann, H. B. & Whitney, D. R. (1947). *On a Test of Whether one of Two Random Variables is Stochastically Larger than the Other.* Ann. Math. Statist. 18, 50–60.
- Nikolov, S. et al. (2021). *Clinically Applicable Segmentation of Head and Neck Anatomy for Radiotherapy.* J. Med. Internet Res. 23(7), e26151.
- Shrout, P. E. & Fleiss, J. L. (1979). *Intraclass Correlations: Uses in Assessing Rater Reliability.* Psychological Bulletin 86(2), 420–428.
- McGraw, K. O. & Wong, S. P. (1996). *Forming Inferences about Some Intraclass Correlation Coefficients.* Psychological Methods 1(1), 30–46.
- Wilcoxon, F. (1945). *Individual Comparisons by Ranking Methods.* Biometrics Bulletin 1(6), 80–83.
- Wilson, E. B. (1927). *Probable Inference, the Law of Succession, and Statistical Inference.* JASA 22, 209–212.
