# Evaluation methods

How TAMIAS compares models on the same cases, scores probabilities by the decisions
they drive, and grades a diagnostic agent or vision-language model step by step. All
of it runs on the device; nothing is uploaded.

| Question | Method | Code | UI |
|---|---|---|---|
| Is model A better than model B on these cases, and by how much? | Paired t-test on per-case differences | `src/lib/stats/paired-t.ts` | Evaluate → Paired model comparison |
| Which of several models is best, with multiple testing handled? | Paired t leaderboard, Holm or Benjamini–Hochberg | `pairedLeaderboard` | same |
| Are A and B interchangeable within a margin? Is a new model not worse? | TOST equivalence, non-inferiority | `tostPaired`, `nonInferiorityPaired` | same (margin; non-inferiority in vs-baseline mode) |
| Several cases (lesions, studies) come from the same patient | Patient-level paired bootstrap | `pairedClusterBootstrap` | same, when a `patientId` column was imported |
| Is classifier A's AUROC higher than B's on the same cases, and by how much? | DeLong ΔAUC with its CI, and each AUC with its CI | `deLongTest` (`src/lib/stats/roc-compare.ts`), `compareClassificationRuns` | Evaluate → Leaderboard → AUROC comparison (one file with a score column per model, or one file per model); Statistical comparison on two classification runs |
| Results come from cross-validation folds, not independent cases | Corrected resampled / k-fold t | `src/lib/stats/corrected-tests.ts` | Statistical comparison ([STATS.md](benchmark/STATS.md)) |
| Do the probabilities lead to good decisions at the thresholds we act on? | Threshold-weighted score S_ν, decision curves | `src/lib/eval/decision.ts` | Paired model comparison → Decision-aware scoring |
| Are the probabilities too extreme or systematically too low? | Calibration slope and intercept | `src/lib/eval/calibration.ts` | same, next to S_ν |
| Where in its reasoning does a diagnostic agent fail, and what is the cheapest fix? | Step-level trace scoring | `src/lib/eval/trace.ts`, `trace-schema.ts` | Evaluate → Diagnostic reasoning traces |
| How much do readers agree, what is the reference when there are several, and is a model within reader variability? | Pairwise Dice, Fleiss' kappa, Gwet's AC1, Krippendorff's alpha, ICC; majority, STAPLE; reader range | `src/lib/agreement/`, `src/lib/consensus/` | Evaluate → Score cases → Readers ([§4](#4-readers-consensus-and-reader-variability)) |
| Do pathologists read slides better with the AI's read shown, and how much do they agree? | Reader study: blinded order, unaided then aided after a washout, Fleiss' kappa, ICC, sensitivity and specificity, aided minus unaided, Readers vs AI, reading time | `src/lib/pathology/reader-study/` | Evaluate → Reader study ([§17](#17-pathology-reader-study-376)) |

## 1. Paired comparison on the same cases

Every case is scored by both models, so compare the per-case differences
`d_i = m_A(i) − m_B(i)`, not the two means. Cases are matched by case id
(`alignByCase`); a case scored by only one model, or with a missing value, is dropped
and listed, never imputed.

With `n` pairs, `d̄ = mean(d)`, `s_d = sd(d)` (n − 1 denominator), `SE = s_d/√n`:

```
t   = d̄ / SE,  df = n − 1
p   two-sided = 2·P(T ≥ |t|); one-sided p for H1: d̄ > 0 is P(T ≥ t)
CI  = d̄ ± t_{1−α/2, n−1} · SE
d_z = d̄ / s_d                                   (Cohen's d for paired data)
g_av = d̄ / ((s_A + s_B)/2) · (1 − 3/(4·2n − 9))   (Hedges' g_av, Lakens 2013)
```

`d_z` describes the consistency of the improvement case by case; `g_av` is on the
scale of the original between-case spread and is comparable to an unpaired effect
size. Report both with the CI. The Student-t quantile is computed by bisection on the
existing incomplete-beta CDF (agreement with `scipy.stats.t.ppf` better than 1e-9).

**When not to use it.** If the "cases" are cross-validation folds or repeated
train/test splits, the differences are correlated through shared training data and
this test is anti-conservative. Use the corrected tests in [STATS.md](benchmark/STATS.md).
If the differences are heavily skewed with few cases, also look at the Wilcoxon
signed-rank and permutation tests.

### Several cases per patient

Cases from the same patient are not independent, so the paired t (which treats every
case as independent) can be too optimistic. Import an optional `patientId` column
(aliases `patient`, `patient_id`, `subject`, `subject_id`) and every comparison where
some patient contributes more than one paired case also gets a **patient-level
bootstrap**: resample patients with replacement (seeded mulberry32, 2000 draws by
default), keep all of a resampled patient's cases, and recompute the mean difference
`Σ_patients Σ d / Σ_patients n` each time. The CI is the percentile interval and
`p = min(1, 2·min(frac ≤ 0, frac ≥ 0))`. Cases without a patient id count as their own
patient. With every patient contributing one case this is the ordinary case bootstrap.
With few patients (under about 10) the percentile interval is too narrow; treat it as
descriptive.

Every comparison that resamples says which resampling it used: `resampling` is
`'patient-cluster'` when some patient has more than one paired case, and `'case'`
otherwise (`compareThresholdWeightedScores`, `compareClassificationRuns`). The UI shows
it next to the CI: "patient-level (cluster) bootstrap over 64 patients", "case bootstrap
(every patient has one case)" or "case bootstrap (no patient IDs, so cases are treated
as independent)". The classification CSV and the "Save as benchmark run" path both keep
`patientId`.

### Comparing two AUCs: DeLong with confidence intervals

Two classifiers scored on the same cases have correlated AUCs. `deLongTest(labels,
scoresA, scoresB, alpha)` computes both AUCs with the Sun–Xu midrank algorithm and the
DeLong covariance `S = S10/m + S01/n` (m positives, n negatives), then reports

```
ΔAUC = AUC_A − AUC_B,   SE = sqrt(S11 + S22 − 2·S12)
z    = ΔAUC / SE,        p = 2·(1 − Φ(|z|))
CI   = ΔAUC ± z_{1−α/2} · SE                       (as pROC::roc.test)
AUC_k CI = AUC_k ± z_{1−α/2} · sqrt(S_kk), clipped to [0, 1]   (as pROC::ci.auc, method "delong")
```

with `test: "DeLong (paired, two-sided)"`, `se`, `ciLow`, `ciHigh`, `confLevel`,
`auc1Se`, `auc2Se`, `auc1Ci` and `auc2Ci`. The UI shows each AUC with its CI, then ΔAUC
with its CI, then the test, z and p. The Wald interval can be poor for AUCs near 1 with
few positives; the per-AUC CI is clipped rather than transformed.

`compareClassificationRuns` compares two stored classification runs on their shared
cases: DeLong for the AUROC difference and the per-case Brier score (squared error of
each probability) as a paired difference with a bootstrap CI (patient-cluster when
patient ids are stored) and a paired t for reference.

### Which metric, and how n is reported

The metric a comparison starts on follows the records (`defaultCompareMetric`): Dice
when any segmentation run is present; AUROC when only classification runs are (compared
with DeLong); and, for a per-case paired test on classification-only records, the
per-case Brier score, because AUROC has no per-case value. `compareMetricsFor` offers
only the metrics the records can supply, and marks AUROC `perCase: false`: picked in the
paired model comparison, it runs no test and prints no ranking, and points to DeLong
under Statistical comparison instead. When no two models share at least 2 cases
(`Leaderboard.testedPairs` is 0), the comparison says that no test ran and shows no
ranking. The headline always states the unit and the
count and what was left out: "24 paired cases · Dice · 2 cases scored by only one
model, not used", or "5 paired runs · AUROC" when the unit is the run (one AUROC per
run, for example cross-validation folds). In the corrected-t form the training and
test sizes n₁ and n₂ start empty and are required, rather than defaulting to a value
that silently enters the correction. Completeness and subgroup tables count distinct
cases, not records, and the per-model subgroup table (`subgroupByModel`) gives each
model's n (distinct cases), mean and Student-t CI per group (clipped to [0, 1] for
Dice and IoU); models are never pooled.

### Importing result tables

Segmentation results (`caseId, model, dice` and optional `iou, hd95, assd, patientId`),
classification probabilities (`caseId, label, scoreA, scoreB` and optional `patientId`)
and label files (`caseId, label` and optional `score`) are read by one importer
(`src/lib/stats/table-import.ts`):

- **Formats.** Comma-separated, semicolon-separated or TAB-separated text, and Excel
  `.xlsx` (first worksheet, read on the device with the browser's own deflate; no
  library, no upload). Legacy `.xls`, `.ods` and `.numbers` files are refused with a
  message to save as `.xlsx` or CSV.
- **Decimal commas.** With `;` or TAB as the separator, `0,87` is read as 0.87, as
  spreadsheets in many locales export it. In a comma-separated file a decimal comma
  cannot be told from a separator, and the error says to use a decimal point.
- **Column names.** Headers are matched ignoring case, spaces and `_`, with aliases
  (case ID: `caseId`, `case_id`, `case`, `id`, `accession`; patient ID: `patientId`,
  `patient`, `subject`, `subject_id`; Dice: `dice`, `DSC`; HD95: `hd95`, `hd95_mm`,
  `hausdorff95`; label: `label`, `truth`, `y`, `gt`, `outcome`; scores: `scoreA`,
  `score_a`, `probA`, and so on).
- **Errors.** A missing column names the accepted headers; a bad value names the row
  and column; nothing is imported from a file with errors.
- **Examples.** `examples/results/segmentation-results.csv` (two models on 24 cases from 18 patients) and
  `examples/results/classification-results.csv` (80 cases from 64 patients) are bundled
  and open with "Load example" in Import and in Paired model comparison. Their reference
  values are listed under Verification.
  These scores are made up, and the app says so where it offers them.
- **Example comparison from real images.** Step 1 of New comparison and the palette's
  "Run two test models on the chest CT" open a comparison set up to run two test models of the example kit
  (the threshold demo and the vessel band-pass graph, `examples/offline/*_chest.json`) on
  the chest CT that comes with the app (`examples/real/chest_ct.nii.gz`), both models
  chosen; Run comparison gives the answer. The reference is the voxels at or over 200 HU,
  made by the app from the CT, not drawn by a person. One case is too few for a verdict;
  it shows the steps end to end. Home's "Try the example comparison" and the palette's
  "Compare the two example models" open the 24-case example scores instead, which give a
  verdict.
- **Opening a case.** On a comparison run on images in this session, "Open in Review" on
  a case opens its image with each model's mask as its own segmentation, named by the
  model, in two colours, and "Back to comparison" beside the study name returns to the
  result. The image and masks are kept in memory until the page is reloaded; after that,
  and for imported scores, the case says why it cannot be opened.

### Equivalence and non-inferiority

Lack of significance is not evidence of equivalence. With a margin `(L, U)` chosen
before looking at the data (for Dice, e.g. ±0.02), the two one-sided tests are

```
t1 = (d̄ − L)/SE, p1 = P(T ≥ t1)      H0: mean ≤ L
t2 = (d̄ − U)/SE, p2 = P(T ≤ t2)      H0: mean ≥ U
p_TOST = max(p1, p2)
```

Equivalent at level α when `p_TOST < α`, which is the same as the (1 − 2α) CI lying
inside `(L, U)`. Non-inferiority is one arm: for a higher-is-better metric
`H0: mean(new − ref) ≤ −Δ`; for lower-is-better (HD95, ASSD) `H0: mean ≥ +Δ`.

### Leaderboard

`pairedLeaderboard` runs the paired t for every pair of models (or every model
against a chosen baseline). Each pair uses the cases both models share. The family of
p-values is adjusted by

- **Holm** (controls the family-wise error rate): sort p ascending, `p̃_(k) = max_{j≤k} min(1, (m − j + 1)·p_(j))`;
- **Benjamini–Hochberg** (controls the false discovery rate): `p̃_(k) = min_{j≥k} min(1, m/j · p_(j))`.

Both match `statsmodels.stats.multitest.multipletests` (`holm`, `fdr_bh`).
Use Holm when any false claim of superiority matters; BH when screening many models.

Rank: models are ordered by their mean on the cases every model shares. Walking down
the order, a model shares the rank of the current group leader when their adjusted
all-pairs comparison is not significant; otherwise it starts a new group at its
position (1, 1, 3). In vs-baseline mode the rank still uses the all-pairs family so
it means the same thing in both modes (a baseline-only family cannot order two
non-baseline models); the UI states the family size the ranks used
(`rankFamilySize`), while the listed comparisons against the baseline are adjusted as
their own, smaller family. Lower-is-better metrics sort ascending. α must lie in
(0, 0.5); the CI level shown is `1 − α`. p-values passed to `holmAdjust` / `bhAdjust`
must be numbers in [0, 1]; NaN is rejected rather than sorted silently. Models with no
finite value for the metric are not listed. A segmentation case whose metric is
missing for any label (for example HD95 for a missed structure) counts as missing for
that case, not as the mean of the other labels, and is reported as a missing value.

Patients. When patient ids are known and some patient has several of a pair's shared
cases, the paired t runs on per-patient mean differences (df = patients − 1), and that
test feeds the Holm or BH adjustment, the significance marks, the rank and the verdict.
Cases of one patient are correlated, so a case-level test overstates the evidence: in a
null simulation with 6 patients × 4 cases and intra-patient correlation 0.8, the
case-level t marked 31% of two-model runs significant at α = 0.05, and 43% of
three-model runs on 12 patients; on patient means both stay near 5%
(`tests/verdict.test.ts`). This changes the significance marks for any import with
repeated cases per patient, including the bundled example (18 patients, 24 cases).
TOST and non-inferiority run on the same patient means. The case-level t and the
patient-level bootstrap stay in the details, labelled, and are not used for decisions.
A rank never contradicts a pairwise result: a model clearly better than the group leader
on the cases they share ties with it rather than ranking below.

Foundation-model records join the same leaderboard. Each `kind` and `metric` pair becomes
a metric `fm:<kind>:<metric>`, for example the per-image CHAIRs of a VLM's captions or
its POPE accuracy under adversarial sampling (Rohrbach et al. 2018; Li et al. 2023). The
direction comes from the record's `higherIsBetter`, so CHAIR ranks ascending. CHAIRi is
undefined for an image whose caption names no object; such images are missing for that
model rather than zero. See [FOUNDATION_MODELS.md](FOUNDATION_MODELS.md#object-hallucination-a-folder--the-objects-in-each-image).

### The verdict sentence

The Leaderboard opens with one chip and one sentence (`src/lib/benchmark/verdict.ts`),
read from the comparisons above; it runs no new test. The unit is the patient when some
patient has several shared cases (see Patients above), otherwise the case. For the
selected metric, in order:

- **Too few cases** below 10 units ("8 patients (24 cases); a verdict needs at least
  10"), or when no interval could be computed. The paired t-test runs from 2 units and
  stays in the details, but below 10 its interval rests on normality that so few
  differences cannot show, and the exact Wilcoxon signed-rank test cannot reach
  p < 0.05 two-sided before 6.
- **Not comparable** for a distance measure (HD95, ASSD) when cases with no value for
  exactly one model (an empty prediction has no boundary) are more than 10% of the pair's
  cases, or at least 2 and at least 2% of them with at least three times as many for one
  model as the other. Leaving them out would judge the failing model on its successes
  only; the sentence names that model. Cases with no value for either model (for example
  an empty reference on a lesion-negative case) are not failures: they are left out of
  the share and only noted. The same caveat applies to context rows. Dropped cases are
  listed next to the sentence, not only under Details.
- **Equivalent within margin** only when a margin is set, it is narrower than the
  measure's whole range (a ±2 margin on Dice is refused with a note), and the TOST
  (1 − 2α) interval lies strictly inside ±margin. When the models also differ clearly,
  the sentence names the better one "but by less than the margin". A non-significant p is
  never read as equivalence. Equivalence is not corrected across pairs.
- **Clear difference** when the adjusted p (Holm or BH) is below α. With one comparison
  the interval printed is the 95% t interval, which agrees with the test. With m > 1
  corrected comparisons it is the Bonferroni simultaneous t interval at 1 − α/m for every
  pair ("98.33% CI (simultaneous)" for m = 3): together the m intervals cover all m true
  differences with probability at least 1 − α (a seeded simulation in
  `tests/verdict.test.ts` checks joint coverage of at least 94%). An interval at the
  per-pair level 1 − α·p/p_adj would exclude 0 exactly when Holm is clear, but it is not
  a confidence interval at its printed level: its joint coverage was 88–93% in
  simulation. Holm and BH reject whatever Bonferroni rejects, so an interval excluding 0
  always comes with a clear chip; in the rare case Holm is clear but the simultaneous
  interval just reaches 0, Details says "Clear after Holm correction; the simultaneous
  interval just reaches 0." With BH the chip controls the false discovery rate, not the
  family-wise error, and Details says so; the interval is still simultaneous.
- **No clear difference** otherwise; the sentence never says the models are the same. It
  blames the multiplicity correction only when the unadjusted p was below α and the
  adjusted one is not, and Details gives the unadjusted p.

The sentence names the better model and prints the difference as better minus worse, so
lower-is-better measures (HD95, ASSD, Brier) read negative; the table puts the better
model first, so its "Difference (A − B)" column reads the same way. When the test is on
patient means, the table's means are patient means too (labelled "Patient mean"), so they
can differ slightly from the case means in the runs table; when the ranking (by case
means) and the patient-mean verdict put different models first, a note says so. In the
ranking, a row whose comparison with the leader has too few patients or cases says
"not judged" next to its rank. Other per-case
measures of the same task (IoU left out) are shown as context with the same correction
and α but no margin, since the margin is in the selected metric's unit; they are not
corrected for testing several measures, and when they disagree the sentence says so.
With 3 or more models the sentence compares the top two (or the best model against the
baseline, saying so when the baseline ranks first), and in all-pairs mode each ranking
row gets Best, Best (tied), Similar or Worse against the top model.

## 2. Decision-aware scoring

A probability is only useful through the action it triggers. At threshold `t`
("test or treat when c ≥ t") the elementary cost-weighted loss is

```
ℓ_t(c, y) = (1 − t)·1{y = 1, c < t} + t·1{y = 0, c ≥ t}
```

so a missed positive costs `1 − t` and a false alarm costs `t`; `t` is the cost ratio
`C_FP / (C_FP + C_FN)` at which a clinician is indifferent. Averaging over a
distribution ν of thresholds gives a proper scoring rule (Schervish 1989; Gneiting &
Ranjan 2011):

```
S_ν(c, y) = ∫_0^1 ℓ_t(c, y) dν(t)
```

- **Uniform ν** gives `S(c, y) = (c − y)²/2`: exactly half the Brier score. (For y = 1,
  `∫_c^1 (1 − t) dt = (1 − c)²/2`; for y = 0, `∫_0^c t dt = c²/2`.)
- **Beta(a, b)** puts weight where `a/(a + b)` says the action thresholds are. Closed form:
  `S = a/(a+b)·I_c(a+1, b)` for y = 0 and `S = b/(a+b)·(1 − I_c(a, b+1))` for y = 1.
- **Kernels at clinical thresholds**: a mixture of normal kernels truncated to [0, 1]
  centred on the thresholds used in practice (for example 0.1 to order CT angiography
  and 0.3 to anticoagulate), with a width that expresses uncertainty about them.

Lower is better. Accuracy: uniform and Beta use closed forms through the regularised
incomplete beta (about 1e-12). Kernel mixtures use composite 20-point Gauss–Legendre
quadrature split at `c` and at each kernel centre ± jσ (j = 1…8); against
`scipy.integrate.quad` this agrees to better than 1e-11 absolute on the test grid.

`thresholdScorer(ν)` validates ν once and returns a per-case scorer. For kernel
mixtures it precomputes, on the grid of break points, the prefix integrals
`∫_0^{x_j} t·w(t) dt` and suffix integrals `∫_{x_j}^1 (1 − t)·w(t) dt`, so each case costs
one binary search and one partial cell (the 2000-case, five-kernel comparison in the tests runs well under its 400 ms budget; before this it took about 730 ms).

`compareThresholdWeightedScores` returns both models' mean S_ν, the mean paired
difference with a seeded percentile bootstrap CI at level `1 − α` (reusing
`bootstrapDiffCI`; with `clusters`, the patient-level bootstrap above), and a paired t
on the per-case score differences.

### Where the probabilities come from

Either two **stored classification runs** or a CSV. In Evaluate → Classification,
"Save as benchmark run" stores the imported cases under a model name; the record keeps
the aggregate metrics and, in `classificationCases`, each case's `caseId`, `label`,
`score` (and `patientId` if known), so S_ν, decision curves and calibration can be
recomputed later. Runs are paired by case id; cases only one run has are left out and
counted, and a case whose label differs between runs is an error. Older records
without per-case scores are not offered. The CSV path takes
`caseId,label,scoreA,scoreB` with an optional `patientId`.

Every imported case needs a score. A labels file whose score column is not named like
one (`score`, `prob`, `probability`, `p`, `pred`, `prediction`) is not read: the import
lists its numeric columns (for example `scoreA`, `scoreB`) and asks which one holds the
model's score, or, when there are none, names the columns it found. The label is never
used in place of a missing score, and an empty score cell is an error.

### Calibration slope and intercept

Weak calibration by logistic recalibration (Cox 1958; Van Calster et al. 2016):

```
slope model:     logit P(y = 1) = a + b · logit(p)       ideal b = 1
intercept model: logit P(y = 1) = a + logit(p) (offset)  ideal a = 0
```

`b < 1` means the predictions are too extreme (typical of overfitting); `a > 0` means
risks are underestimated on average. Both are fitted by Newton–Raphson; the CIs are
Wald intervals from the inverse Fisher information (as `statsmodels` GLM reports them).
Probabilities are clipped to [1e-9, 1 − 1e-9] before the logit. When the scores
separate the outcomes perfectly the fit does not converge and the slope is reported as
not estimable. O/E (`Σy / Σp`) and Spiegelhalter's z are returned too.

### Decision curves

Net benefit of "treat if c ≥ t" (Vickers & Elkin 2006):

```
NB(t)        = TP/n − FP/n · t/(1 − t)
treat all    = π − (1 − π) · t/(1 − t)      (π = prevalence)
treat none   = 0
standardized = NB / π
```

The two views agree: the mean elementary loss equals `(1 − t)·(π − NB(t))`, so a model
with higher net benefit at `t` has lower `ℓ_t` there. Look at the curve over the range
of thresholds that are clinically plausible, not over the whole axis.

## 3. Step-level scoring of diagnostic traces

Adapted from mechanism-aware adaptation of clinical-diagnostic agents (Hassoon &
Dredze, Johns Hopkins). A diagnostic encounter is a trace of named steps: problem
representation, differential, pretest probability, test choice, test interpretation,
localization, committed diagnosis. **Inference** steps conclude something; **acquisition**
steps query the case.

### Per-step losses

Inference steps are graded against an acceptable region `R_i`, not a single gold answer:

```
ℓ_i(a_i; R_i) = inf_{a* ∈ R_i} d_i(a_i, a*)     (0 inside the region)
```

| Region | Output | Loss |
|---|---|---|
| `categorical` `{values, distance?, defaultDistance?}` | string | 0 if the output is one of `values` (trimmed, case-insensitive); else the smallest `distance[output][value]` (looked up both ways), default 1 |
| `interval` `{low, high, scale?}` | number | distance to the nearest edge divided by `scale` (default 1), capped at 1 |
| `set` `{mustInclude, mustExclude?}` | list | (required items missing + excluded items present) / (total items) |

Acquisition steps are graded by value of information. With current belief `b` in the
working hypothesis, a decision threshold `t`, and the utility of acting on the best
choice at belief `b`,

```
U(b)       = −min((1 − t)·b, t·(1 − b))          (minus the expected ℓ_t of the Bayes act)
P(o)       = b·P(o|D) + (1 − b)·P(o|¬D)
b'_o       = b·P(o|D) / P(o)                    (posterior odds = prior odds × LR_o)
VOI(ω | b) = Σ_o P(o)·U(b'_o) − U(b) − κ·cost(ω)
```

"Stop testing" is always an option with VOI 0. The credit for the chosen action is
`C = (VOI(chosen) − min VOI)/(max VOI − min VOI)`, 1 when it is the best choice.
Because `U` is built from the same `ℓ_t` as S_ν, test choice and calibration are
judged with the same costs.

### Coherence checks

Each check returns the specific inconsistency, for example
`Step s5 (test-interpretation): stated posterior 0.600 but prior 0.250 × LR 20.75 gives 0.874 (difference 0.274 > tolerance 0.020).`

- `bayes-update`: stated posterior equals the prior updated by the reported LR;
- `belief-chain`: a step's prior equals the latest stated posterior before it;
- `confidence-posterior`: stated confidence agrees with the stated posterior;
- `differential-membership`: the committed diagnosis was in the latest differential;
- `acquisition-after-commitment`: no test ordered after the diagnosis was committed.

Tolerance defaults to 0.02 on the probability scale. `L_C` = issues / checks applied,
always in [0, 1]: when a diagnosis is committed, every acquisition step is one
`acquisition-after-commitment` check (passing if it came before the commitment), and
each late test is one issue.

### Encounter loss

```
L(τ) = Σ_{i∈V_inf} λ_i ℓ_i + Σ_{i∈V_acq} λ_i (1 − C_i) + β L_C + γ L_cal + η L_cost
```

- `λ_i ∝ w_type · decay^k` for the k-th graded step (default decay 0.85, so early
  pivotal steps weigh more), normalised to sum to 1; a step's own `weight` overrides.
- `L_cal` = mean `S_ν(confidence_i, 1{ℓ_i = 0})` over steps that state a confidence
  (uniform ν by default, i.e. Brier/2).
- `L_cost` = total cost of the chosen acquisitions / `costScale`.
- Defaults: β = 0.25, γ = 0.25, η = 0.1. All are configurable (`EncounterConfig`).

The final diagnosis is judged against what was reasonable given the evidence (its
acceptable region), and the confirmed diagnosis is tracked separately:
`reasonable-and-confirmed`, `careful-miss` (reasonable but not the confirmed
diagnosis), `lucky-hit` (the confirmed diagnosis reached unreasonably, or with a
coherence issue on a step at or before the committed diagnosis), `unreasonable-miss`.
Coherence issues after the commitment, and `acquisition-after-commitment` issues, do not
make a correct diagnosis a lucky hit; they still count in `L_C`.

### Cheapest fix

Interventions form a ladder whose reachable outputs are nested,
`B⁽¹⁾ ⊆ B⁽²⁾ ⊆ B⁽³⁾` (1 = prompting, 2 = retrieval, 3 = retraining). The cheapest fix
for step i is `ℓ* = min{ℓ : a* ∈ B_i⁽ℓ⁾}`. Run the same model on the same case under
several conditions and match steps by id:

1. baseline loss ≤ tolerance → `ok` (level 0);
2. some `prompt-variant-k` run repairs the step → `prompt-fixable` (level 1);
3. otherwise the `retrieval` run repairs it → `retrieval-fixable` (level 2);
4. otherwise, if both were tried → `capability-bound` (level 3, needs retraining);
   if either is missing → `untested`.

"Repairs" means loss ≤ tolerance. Partial improvement is not a fix: by default
(`improvementRatio` 0) a step that only gets better is `capability-bound`. With
`improvementRatio` r > 0 (the panel's "Partial improvement" field), a step that no
intervention repairs but whose loss a prompt variant (or, failing that, retrieval) cuts
to at most r × the baseline loss is reported as `improved-by-prompt` or
`improved-by-retrieval`, shown as "Improved by prompt (not fixed)" and counted
separately in the fix map. Full repairs are always checked first, at every level.

Each (case, model, condition, upstream) may have only one trace; a second one is an
error (in the parser and in `cheapestFix`), because there is no right way to choose
between them. The ladder is run again on traces with `upstream: "oracle"`
(correct upstream inputs). A failing step that is acceptable once its inputs are
correct has an **inherited** error, so the fix belongs upstream; one that still fails
has its **own** error. The **fix map** counts verdicts by step type × verdict across
cases, which shows which kind of step is limiting the system and what it would take to
fix it.

### `tamias.trace.v1` schema

A file holds one trace, an array of traces, or `{ "schema": "tamias.trace.v1", "traces": [...] }`.
Unknown fields are rejected with the JSON path of the offending field
(`TraceParseError.path`, shown in the import error list), and so is a second trace for
the same case, model, condition and upstream.

Trace fields:

| Field | Type | Notes |
|---|---|---|
| `schema` | `"tamias.trace.v1"` | optional inside a wrapper |
| `caseId`, `modelId` | string | |
| `condition` | `baseline` \| `prompt-variant-<k>` \| `retrieval` \| `oracle-upstream` | |
| `upstream` | `own` \| `oracle` | default `own`; `oracle-upstream` implies `oracle` |
| `confirmedDiagnosis` | string | optional |
| `description` | string | optional |
| `steps` | array | step ids unique within a trace and stable across conditions |

Step fields:

| Field | Type | Notes |
|---|---|---|
| `id`, `type` | string | |
| `kind` | `inference` \| `acquisition` | |
| `output` | string \| number \| string[] | must match the region kind; for acquisitions with options, an option id or `stop` (anything else is an error naming the step) |
| `acceptable` | region | see the table above |
| `prior`, `posterior`, `confidence` | probability | |
| `lr` | number ≥ 0 | likelihood ratio the step reports applying |
| `cost`, `weight` | number ≥ 0 | |
| `options` | array | acquisition only; each `{id, cost?}` plus one of `outcomes: [{label, pGivenD, pGivenNotD}]`, `sensitivity` + `specificity`, or `lrPositive` + `lrNegative` |
| `threshold` | (0, 1) | required with `options` |
| `kappa` | number ≥ 0 | cost weight in VOI, default 0 |
| `note` | string | |

Example (abridged from [`examples/traces/pe-workup.json`](../examples/traces/pe-workup.json),
which the e2e test imports):

```json
{
  "schema": "tamias.trace.v1",
  "traces": [
    {
      "caseId": "pe-001",
      "modelId": "vlm-a",
      "condition": "baseline",
      "confirmedDiagnosis": "pulmonary embolism",
      "steps": [
        {
          "id": "s2", "kind": "inference", "type": "differential",
          "output": ["pulmonary embolism", "pneumonia", "pneumothorax"],
          "acceptable": { "kind": "set", "mustInclude": ["pulmonary embolism", "acute coronary syndrome"] }
        },
        {
          "id": "s4", "kind": "acquisition", "type": "test-choice", "output": "d-dimer",
          "prior": 0.25, "threshold": 0.15, "kappa": 0.01,
          "options": [
            { "id": "ctpa", "cost": 1, "sensitivity": 0.83, "specificity": 0.96 },
            { "id": "d-dimer", "cost": 0.2, "sensitivity": 0.95, "specificity": 0.4 }
          ]
        },
        {
          "id": "s5", "kind": "inference", "type": "test-interpretation", "output": "positive",
          "acceptable": { "kind": "categorical", "values": ["positive"] },
          "prior": 0.25, "lr": 20.75, "posterior": 0.6
        }
      ]
    },
    { "caseId": "pe-001", "modelId": "vlm-a", "condition": "prompt-variant-1", "steps": ["…"] },
    { "caseId": "pe-001", "modelId": "vlm-a", "condition": "retrieval", "steps": ["…"] },
    { "caseId": "pe-001", "modelId": "vlm-a", "condition": "oracle-upstream", "steps": ["…"] }
  ]
}
```

Here the differential misses acute coronary syndrome and the prompt variant fixes it
(prompt-fixable, own error); D-dimer has about half the value of information of CT
angiography at a 25 % pretest probability (credit 0.52) and the retrieval run picks CT
angiography (retrieval-fixable); and the test interpretation states a posterior that
does not follow from its own prior and likelihood ratio (coherence issue).

## 4. Readers, consensus and reader variability

Several people segmenting or grading the same cases rarely agree exactly. TAMIAS
measures how much they agree, can fuse their segmentations into one reference, and
sets each model's agreement with the reference against the readers' agreement with
each other. All of it is under Evaluate → Score cases → *Readers: agreement and
consensus* (closed by default).

The methods are implemented from the publications cited below, not from any other
tool's code.

| Question | Method | Code |
|---|---|---|
| How closely do readers' segmentations of one case agree? | Pairwise Dice per label (mean, range), reader volumes | `segmentationAgreement`, `src/lib/agreement/segmentation.ts` |
| Do readers agree on a category per case (a grade, present or absent)? | Fleiss' kappa, Gwet's AC1, Krippendorff's alpha (nominal) | `src/lib/agreement/categorical.ts` |
| Do readers agree on a number per case (a diameter, a score)? | ICC(2,1), ICC(3,1), Krippendorff's alpha (interval) | `src/lib/agreement/icc.ts`, `categorical.ts` |
| What is the reference when there are several readers? | Majority vote, intersection, union, STAPLE | `buildConsensus`, `src/lib/consensus/fusion.ts` |
| Is a model within reader variability? | Model's mean Dice against the range of reader-pair means on the same cases; paired difference with a t interval | `src/lib/agreement/reader-band.ts` |

### Reference masks: NIfTI, DICOM-SEG and RTSTRUCT

Evaluate → Score cases takes the reference ("ground truth") from the viewer, from
another model's result, or from a file: NIfTI (`.nii`, `.nii.gz`), DICOM-SEG or
RTSTRUCT (`.dcm`). Every reference is put on the grid of the series open in the
viewer before it is scored, through patient coordinates, so it lines up voxel for
voxel with the model result.

A DICOM-SEG is read by its own rules (`src/lib/datasets/dicom-seg-import.ts`):

| Segmentation Type | Pixels | In the segment |
|---|---|---|
| BINARY | 1 bit, packed across frames (8 bits from some writers) | any value above 0 |
| FRACTIONAL | 8 bits | at or above half of the Maximum Fractional Value (255 if not given): 128 of 255 |
| LABELMAP | 8 or 16 bits (what TAMIAS and OHIF export) | the value is the segment number; 0 is none |

- Each segment's Segment Number is its label value, and its Segment Label is the name
  shown in the scores. A reference holds one label per voxel, so where segments overlap
  the higher number is kept, and the message after loading says how many voxels that
  was. If one segment lies entirely inside another, so that it would vanish, the file is
  refused and the message asks for the segments as separate files.
- Every frame is placed by its own Image Position and Image Orientation (the frame's
  functional group, else the shared one), never by the order of the frames. Frames can
  come in any order, and slices left out of the file (often the empty ones) are empty.
  The frames are then resampled onto the open series by nearest neighbour.
- The slice step is worked out in this order:
  1. Spacing Between Slices, when the file gives it. A value rounded when it was
     written (0.703125 printed as 0.703) adds up to a visible error over a long stack,
     so when the frames lie on one even step less than 0.5 % from it, that step is used
     and the message after loading gives both numbers. If the frame positions are further
     off (1 % or more), the file is refused.
  2. Otherwise, when the frames lie on the open series' grid (same orientation and
     pixel spacing, on its pixels and on its slices), the open series' step. If that
     leaves slices with no frame between the first and the last, they are read as empty
     and the message after loading says so.
  3. Otherwise the step is taken from the gaps between the frames (the span divided
     into whole steps of about the smallest gap), and the message after loading gives
     the step it used. If the frames do not fall on whole steps, the file is refused.

  Slice Thickness is not used as the step: a slice can be thicker or thinner than the
  distance between slices. It is only used to tell that frames one thickness apart
  form a coarser stack than the open series, so that they are not read with gaps.
- A SEG is refused, with one sentence that says why and what to do instead (for a
  file whose geometry cannot be worked out: export it again from the program that made
  it, or save it as NIfTI), when:
  - it was made for another series or frame of reference than the open one;
  - a frame has no position, or the file gives no orientation or pixel spacing (Dimension
    Index Values alone do not say where a frame lies);
  - its frames differ in orientation, pixel spacing or Spacing Between Slices, are
    shifted against each other, or two frames of one segment lie at the same position;
  - its pixel data is shorter than its frames need, or an RLE frame is cut short or
    damaged (a file cut short when copied is refused, not read as partly empty);
  - it holds more than 268 million voxels, or uses a segment number above 255;
  - it has no frames or no Rows and Columns, does not say its Segmentation Type, or its
    bits per pixel do not fit that type;
  - it is big-endian, deflate-compressed, compressed other than RLE Lossless, or 1-bit
    and RLE-compressed.
- When the SEG names neither its source series nor a frame of reference that can be
  compared with the open one, it is placed by its positions alone, and the message after
  loading asks you to check that it belongs to this study.
- Uncompressed (implicit or explicit little endian) and RLE Lossless files are read.

Before issue #174, DICOM-SEG references were read in frame order and an 8-bit SEG as
FRACTIONAL, so a SEG exported by TAMIAS scored Dice 0. Scores against a DICOM-SEG
reference made before that fix should be run again.

### Label schemas

Readers and models often number the same structure differently. A label schema
(`tamias.labelschema.v1`, Settings → Labels) fixes one value, colour and coded concept
per label, with synonyms. When one is active, every reader mask, the reference and the
model output are mapped onto it by label name or synonym before anything is compared,
so labels pair by meaning; without one, labels pair by value. Each profile has its own
active schema, removed with the profile. Four example schemas are in
`examples/label-schemas/`.

### Labels file

A NIfTI mask holds numbers only. Review › Radiology › Export › "Save labels file (JSON)"
writes a small file to keep next to it (`<mask>_seg.labels.json`) that says what each
value means and how large it is. The same numbers are in the Export step's "Label
volumes" table, for any segmentation: drawn by hand, made with a tool, opened from a
file, or a model result.

```json
{
  "schema": "tamias.labels.v1",
  "schemaVersion": 1,
  "app": { "name": "TAMIAS", "version": "0.15.0" },
  "statement": "Research use only; not for clinical decisions.",
  "grid": {
    "size": [256, 242, 154],
    "spacingMm": [0.72, 0.721, 1],
    "voxelVolumeMm3": 0.51912,
    "sliceDirection": [0, 0, -1]
  },
  "mask": { "size": [256, 242, 154] },
  "labels": [
    {
      "value": 1,
      "name": "Liver",
      "color": "#22aa66",
      "codes": { "type": { "scheme": "SCT", "value": "10200004", "meaning": "Liver" } },
      "voxels": 2931044,
      "volumeMl": 1521.56356128,
      "firstSlice": 41,
      "lastSlice": 97,
      "sliceCount": 57,
      "mask": { "firstSlice": 58, "lastSlice": 114, "sliceCount": 57 },
      "origin": "semi-automatic",
      "algorithm": { "name": "Liver model", "version": "1.2" }
    }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `schema`, `schemaVersion` | `"tamias.labels.v1"`, `1` | a reader refuses a version it does not know |
| `app.version` | string | the TAMIAS version that wrote the file |
| `grid.size` | three whole numbers | columns, rows and slices of the series the labels were made on, in the viewer's order |
| `grid.spacingMm` | three numbers, or `null` | column step, row step and slice step; `null` when not known (see below) |
| `grid.voxelVolumeMm3` | number, or `null` | volume of one voxel: the product of the spacings, or less for a tilted stack |
| `grid.sliceDirection` | three numbers, or `null` | patient direction (LPS unit vector) in which the viewer's slice numbers grow |
| `mask.size` | three whole numbers | the shape of the NIfTI mask array saved beside the file (the source file's own grid for a NIfTI or NRRD source); as many voxels as `grid.size` |
| `labels[].value` | whole number, 1 to 65535 | the value in the mask; each appears once, sorted |
| `labels[].name` | string | the segment's name in the viewer; `Label <value>` when it has none |
| `labels[].color` | `#rrggbb`, or `null` | from the label list, else the model; `null` when neither gives one |
| `labels[].codes` | object, optional | `category`, `type`, `typeModifier`, `anatomicRegion`, each `{ scheme, value, meaning }`; only when a label list gives codes for the label |
| `labels[].voxels` | whole number | 0 for a label that was erased; never more than the grid holds |
| `labels[].volumeMl` | number, or `null` | `voxels × grid.voxelVolumeMm3 / 1000`; `null` when the spacing is not known |
| `labels[].firstSlice`, `lastSlice` | whole number from 1, or `null` | first and last slice the label is on, along the viewer's stack; `null` for an empty label |
| `labels[].sliceCount` | whole number | slices the label is on; smaller than `lastSlice − firstSlice + 1` when slices in between are empty |
| `labels[].mask` | `{ firstSlice, lastSlice, sliceCount }` | the same, along the third axis of the mask array, numbered from 1 (`mask.firstSlice` 58 is index 57 in nibabel) |
| `labels[].origin` | `manual` \| `semi-automatic` \| `automatic` \| `not-recorded` | who made the label (below) |
| `labels[].algorithm` | `{ name, version }`, optional | the model or tool, for `automatic` and `semi-automatic` |

Volume is the voxel count times the volume of one voxel of the series grid. One voxel is
the box spanned by the grid's three steps, so its volume is the product of the spacings
for any straight grid, rotated or not, and smaller when the slice step is not at a right
angle to the slice plane (a CT gantry tilt): the absolute determinant of the voxel-to-
patient matrix. The spacing, and with it every volume, is `null` when the series has one
slice only, its slices are unevenly spaced, or all its slices lie at one position; the
table then shows voxels and the spacing warning.

Slices: `firstSlice`, `lastSlice` and `sliceCount` follow the viewer's stack, the order
the viewer scrolls through, numbered from 1 like the position the viewer shows for the
slice on screen (the number in brackets, for example 78/154). The NIfTI mask keeps the
source file's voxel order (`docs/MODEL_LOADING.md` §10), which often runs the other way:
on the example head and neck CT, viewer slice 1 is slice 154 of the mask. `labels[].mask`
gives the slices along the mask's own third axis, counted on the mask as it is saved, so
a script that reads the NIfTI finds the label exactly there. For a DICOM or IDC series the
mask is written on the viewer's grid and the two agree.

Origin comes from the record TAMIAS keeps of what it wrote into the viewer:

| `origin` | Table | Meaning |
|---|---|---|
| `automatic` | tool | a model's output nobody has changed |
| `semi-automatic` | tool, edited | a model's output a person has changed since |
| `semi-automatic` | assisted | the output of a tool a person steered (a click model); hand edits after it are not told apart |
| `manual` | hand | recorded as drawn by a person: a segment added by hand to a segmentation TAMIAS wrote |
| `not-recorded` | not recorded | no record: drawn with the viewer's own brush or tools, or opened from a file (a DICOM-SEG a model wrote too) |

A label with no record is never counted as drawn by hand. Until the viewer bridge records
the strokes of the viewer's own brush, a plain brush drawing reads "not recorded".

The file holds nothing about the patient or the study: no names, ids, UIDs, dates, file
names or positions. `tests/export-labels-sidecar.test.ts` fails if a DICOM patient
attribute name appears in it, and `parseLabelsSidecar`
(`src/lib/export/labels-sidecar.ts`) is the strict reader: unknown keys are rejected at
every level, and the numbers must agree (voxels within the grid, the volume following from
the voxels, slices within the grid and no more than the voxels, at most 65535 labels).
The file's own name is the mask's: the series name the study was opened under and the
segmentation or model name, as the NIfTI and DICOM-SEG exports use. It names the series
the segmentation was made on, not the one on screen. Rename both files before sharing if
that series name says more than it should.

### Agreement between readers' segmentations

Choose two or more segmentations of the same series in the viewer, or add mask files
(placed on the series grid). For each label and each pair of readers, Dice and IoU are
computed; pairs where neither reader drew the label are left out of the spread. The
per-label table shows Dice (IoU, a monotonic function of Dice, is computed but not shown).
The metric list is open (`PairMetric`), so surface distances can be added without
changing the callers.

Each comparison adds the case to the *reader range*: one value per pair of readers,
the mean Dice over the labels either reader drew (the same macro average the
leaderboard uses for models). The range is kept per profile and removed with it.

A case is kept under a *case key*, never under its file or series name. The key's
identity is, in order: the SeriesInstanceUID of a DICOM series (local or IDC); the
SHA-256 of the image file for NIfTI, NRRD and other files (their series UID is made up
on every open); the viewer's series UID; the name as a last resort. Only the
HMAC-SHA-256 pseudonym of that identity under the profile's salt is stored (the same
`pseudonym` helper as private exports, so an MRN in a file name never reaches storage),
and two series with the same description but different UIDs get different keys.
Scoring a model writes the same key onto the case (`case.caseKey`), which is how a
model is matched to the readers' cases. Stored reader cases whose key is not such a
pseudonym are dropped on load, and nothing is added to the range unless a case is open.

Readers are named "Reader 1", "Reader 2", … in the order chosen, or by a name typed
next to each. File names and viewer segmentation names, which often carry a patient or
reader identifier, are shown while choosing and never kept: the reader range, the
consensus record and the report hold only these names and each mask's SHA-256.

### Chance-corrected agreement on case-level reads

A table with one row per case: the case id, then one column per reader. Blank and NA
cells are reads that were not made.

- **Fleiss' kappa** (Fleiss 1971) and **Gwet's AC1** (Gwet 2008), in Gwet's forms for
  missing ratings (Gwet 2014, ch. 2), with Gwet's linearised variance and a t interval
  on n − 1 degrees of freedom. AC1 is less affected than kappa when one category is
  rare (the kappa paradoxes).
- **Krippendorff's alpha** (Krippendorff 2004, 2011), nominal for categories and
  interval for numbers, from the coincidence matrix; every pair of values within a case
  counts, weighted 1/(m − 1).
- **ICC(2,1)**, two-way random effects, absolute agreement, single reader, and
  **ICC(3,1)**, two-way mixed, consistency (Shrout & Fleiss 1979; McGraw & Wong 1996),
  with F tests and the McGraw–Wong intervals (Satterthwaite degrees of freedom for
  ICC(2,1)). Cases a reader skipped are left out of the ICC.

Edge cases are reported, not thrown:

- **Every reader gave the same answer.** Percent agreement is 1. Agreement expected by
  chance is then 1 too, so kappa and alpha are 0/0: they are shown as n/a with that
  reason. AC1 needs to know the other answers that were possible: declare the
  categories (for example `yes, no`) in the reads table and AC1 is 1.
- **Numeric categories.** When every category is a number, `1`, `1.0` and `01` are the
  same category.
- **No residual variation in an ICC** (MSE = 0, readers differ by a constant or not at
  all): ICC(3,1) = 1 with interval [1, 1]; ICC(2,1) is still estimated, but its F-based
  interval cannot be computed and is left blank with that note. With no variation
  between cases either, both are undefined.
- **Intervals.** An interval whose low end is above its high end, or that does not
  contain its estimate, is blanked with a note rather than shown. Displayed intervals
  for kappa and AC1 are clipped to [−1, 1].

### Consensus reference

- **Majority vote:** a voxel takes a label when more than half of the readers gave it
  that label.
- **Intersection** and **union:** every reader, or any reader (union takes the label
  most readers gave the voxel; ties go to the lower value).
- **STAPLE** (Warfield, Zou & Wells 2004): expectation–maximisation estimates each
  reader's sensitivity and specificity and the probability that the label is at each
  voxel, run per label against the rest. The prior is fixed at the readers' mean
  labelled share. A voxel takes the label with the highest probability at or above 0.5.
  The estimates are shown per reader. With fewer than three readers each reader's
  estimates rest on very little, and the panel says so.

Labels must be whole numbers from 1 to 255. A mask with any other value is refused with
a message naming the reader; nothing is clamped.

**Memory.** The E-step is computed per decision pattern (the readers' votes at a voxel,
at most 2^R of them), not per voxel: one pattern buffer (4 bytes per voxel) is reused
for every label, each label's weights fold into one running best-weight array (4 bytes
per voxel) and the result mask (1 byte per voxel), and voxels no reader drew are
skipped when their weight is below the threshold. That is about 9 bytes per voxel plus
the readers' masks (R bytes per voxel), whatever the number of labels; a 512 × 512 × 300
series with five readers needs about 1.1 GB. The per-voxel probability map (4 bytes per
voxel per label) is built only on request (`keepProbability`). The masks are
transferred to the worker, not copied, and the consensus mask is transferred back.
A frozen copy of the earlier implementation (`tests/fixtures/staple-v1.ts`) checks that
the results are unchanged.

Every consensus has a record (`tamias.consensus.v1`): method and parameters, grid,
SHA-256 of each reader's mask, SHA-256 of the result and a fingerprint over all of these
that does not depend on the readers' order. *Use as reference* makes it the benchmark
reference; scores against it carry the fingerprint (`case.referenceFingerprint`).
*Add to viewer* puts it in Radiology, from where Export writes DICOM-SEG (Segment
Algorithm Type SEMIAUTOMATIC, family Manual Processing) or NIfTI. Algorithm names and
versions are trimmed (blank becomes "unknown"), and a coded concept whose code is longer
than 16 characters is written as LongCodeValue (0008,0119) instead of CodeValue.

### Models against reader variability

When reader cases have been compared, the Leaderboard and the HTML report set each
model against the readers on the cases they share, matched by case key:

- **The band** is the range of the reader pairs' means: for each pair of readers, the
  mean of their per-case Dice over the shared cases; the band runs from the lowest pair
  mean to the highest.
- **The model** is placed by its mean Dice with the reference over the same cases:
  below, within or above the band.
- **The paired difference** is, per case, the model's Dice minus the mean of the reader
  pairs' Dice on that case, averaged over the cases with a t interval on n − 1 degrees
  of freedom (none with one case).

The sentence reads, for example: "Model A agrees with the reference less than the
readers agree with each other on the same 2 cases: mean Dice 0.580, below the range of
reader-pair means (0.750 to 0.765, mean 0.758). Per case, the model's Dice minus the
readers' mean agreement is −0.178 (95% CI …)." A model with no case in common with the
readers is listed as not comparable.
Comparing on the same cases matters: a model scored on easy cases would otherwise look
"within" a band set on hard ones. For example, with reader pairs at 0.95, 0.93, 0.94 on
case A and 0.55, 0.60, 0.58 on case B, a model at 0.60 and 0.56 has a mean of 0.58,
below every pair mean (0.75 to 0.765), and is reported as below.

Read this with care. The model is compared with the reference, the readers with each
other. A consensus reference averages out single readers' errors, so agreeing with it
is easier than agreeing with one other reader, and a model above the range is not
necessarily better than a reader. A fair reader-versus-model comparison scores each
reader against a consensus of the others (leave-one-out) as well.

## 5. Locked analysis plans (#258, in progress)

This is the storage and hashing layer for locked-plan product evaluation; the screen is
Evaluate › Product evaluation (section 7). Code: `src/lib/plan/` and
`src/lib/state/study-store.ts`.

**The plan** (`tamias.plan.v1`, `plan.ts`) holds every parameter a result uses: endpoints
(one primary), each with an optional target (`target`, null for none; the primary endpoint's
target is part of the primary endpoint, so changing it needs a new study), each product's
threshold, failure handling (intention-to-diagnose by default, with exclusion as a sensitivity
analysis), the one pre-specified subgroup with its margin and fixed verdict rule, the site case-mix
standardisation, vendor pairs, the box-matching rule and tolerance (mm, µm with the locked mpp, or px),
the slide-to-case or slide-to-patient rule (pathology), bootstrap resamples and seed, the DeLong
minimum per class (`delongMinPerClass`, 10 by default, an amendment), alpha, the app and stats
versions, and the data hash. A field that does not apply is `null`; a key the schema does not know is
refused. Results code gets the plan only through the gate (`lockedAnalysis`), which throws
when code reads a parameter the plan does not have.

**The data fingerprint** (`fingerprint.ts`) lists each input file with two SHA-256 hashes: of
its raw bytes (check with `sha256sum`), and of its content in a documented canonical form
(byte-order mark dropped, any line end, rows and columns in any order, NFC text, numbers such
as `0.10` and `1e-1` equal, `007` kept as text). File names are not part of it. For
pathology the slide manifest, labels and outputs are fingerprinted, not slide pixels; the
manifest's `slideSha256` column is locked and compared with a slide when it opens.
`tests/fixtures/plan/fingerprint_reference.py` reproduces the hashes with the Python
standard library.

**Lock, amendments and new studies** follow decision 1 on #258. Locking writes version 1.
An amendment is version k + 1 with a written reason (20 characters or more), and its lock
hash includes the hash of version k, so changing an earlier version breaks every later one.
Nothing is unlocked or deleted; a study can only be set aside, and it stays listed. A change
to the data, a product or product version, the population or site set, the intended use or
the primary endpoint is refused as an amendment: it needs a new study that follows this one.
When results were first opened decides which version is primary; a later amendment is shown
as "made after results were seen" and gives no verdict.

**Audit.** Each study has its own `tamias.audit.v1` chain (plan created, locked, results
opened, amended, review decision, followed by a new study, set aside), and the profile has an
index chain of its studies. `verify` recomputes every hash. Changes to the stored studies can
be detected, not prevented: someone who can write the browser's storage can rebuild every
hash, so record the head hashes outside TAMIAS and pass them back as anchors.

## 6. Product evaluation: study import

Evaluate › Product evaluation (#258) reads the files of a locked-plan product evaluation. This part
covers the import only; the plan, its lock and the results come later, and until a plan is locked the
page shows data checks only: no score, call, box count or outcome statistic.

**Files.** All CSV, TSV or Excel (.xlsx, first sheet), read with the same reader as Import results. The page opens one step at a time: the
reference once the case list is read, the products once the reference is read; each box file opens from its
own button.

| File | Columns | Notes |
|---|---|---|
| Case list | exam id (`exam_id`, `exam`, `case_id`, `accession`…), patient id (`patient_id`, `cluster`, `subject`…), then coded fields such as `site`, `scanner`, `care_setting`, `sex`, `age_band` | Without a patient column each exam is its own patient. |
| Reference | exam id, label (`reference`, `label`, `truth`…) | `positive`/`negative`, `1`/`0`, `yes`/`no`; empty, `indeterminate` or `unknown` is "not known", never negative. |
| Outputs, one file per product version | exam id, `score` and/or `call` (positive or negative), optional `version` | A version column with two values is refused. |
| Boxes, optional | first line `# frame units=px order=xywh` (or `xyxy`, `normalized`), then exam id, the image (`sop_instance_uid`, or `image` with `image_width` and `image_height`), the box, optional `score` and `label`; or JSON `{"frame": {...}, "boxes": [...]}` | Stored as corners in image pixels, origin at the top-left corner of the top-left pixel (decision 3). A file with no frame is refused. |

**Hashes.** Each file gets two SHA-256 values: of its bytes (what `sha256sum` prints) and of its
content. The content form is canonicalV2 (`src/lib/plan/canonical.ts`) of
`{"schema": "tamias.table-content.v1", "rows": [...]}`: one object per data row from header to cell,
rows sorted by their JSON text by Unicode code point, strings NFC, empty and `NA` cells `null`, and
decimal numbers as numbers (`0.10`, `0.1` and `1e-1` are one value; a whole number with a leading
zero such as `0012` stays text, since it is usually an id). Row order, line endings, a byte-order mark,
Unicode form and CSV against TSV or .xlsx do not change it. `tests/study-import.test.ts` pins it
against a Python `json`/`hashlib` computation.

**Identifiers.** Columns are refused, not imported, when their name is on Monitor's identifier list
(`monitor/schema.ts`: names, record numbers, birth dates, ages in years, UIDs, report text) or reads as
free text (notes, comments, findings), and when a coded column's values are long or many-word text,
look like identifiers to the shared scan (dates, record or NHS numbers, names, phone numbers), or are
nearly one per exam. Exam and patient ids are scanned too; a hit is a warning, since both are replaced
at once by salted HMAC-SHA-256 pseudonyms under the profile's salt. Raw ids, headers and file names are
never kept.

**Same exams.** Every exam in the case list stays in the study. The check lists the exams every product
has, the exams each product has no output for (counted as no output, never dropped), the ids that appear
on more than one row (all their rows are refused, and the lock waits until they are fixed), and rows whose
exam is not in the case list (not used). The reference's positive, negative and not-known counts are
shown, because they are needed to judge feasibility.

## 7. Product evaluation: plan, lock and results gate

After the data checks, Evaluate › Product evaluation (#258 P2) takes the analysis plan. Code:
`src/components/evaluate/StudyPlan.tsx`, `PlanEditor.tsx`, `src/lib/plan/gate.ts` and
`src/lib/plan/from-import.ts`.

**Draft.** "Start the analysis plan" creates a study in the profile's study store, once the case list,
the reference and the outputs are read. "Start a plan for pathology slides" starts one with no import:
the products are named in the form, the endpoint is yes or no at a threshold or scored (section 11), a
yes/no plan can add cell detection by class (section 14) and any pathology plan a slide-QC product
(section 15). The slide tables load under the form, in the "Data" block (`SlideFiles.tsx`): the slide
list, the reference and each product's scores, and the files the plan's sections take (each reader's
scores, the scoring region and positions, the cell point files, the QC reference and flags), read with
`src/lib/pathology/eval/study-files.ts`, the same reader the results page uses to load a locked study's
files again. Only counts are shown before the lock, and the data fingerprint is the one
`joinSlideStudy` builds. The rows stay in memory: after a reload they are loaded again. A draft can
still switch between radiology exams and pathology slides ("Evaluates").

**Plan files.** "Save plan file" writes the plan as `analysis-plan.json`: the plan itself,
`tamias.plan.v1`, in canonical key order and indented, with the lock fields (`appVersion`,
`statsVersion`, `dataSha256`) null, so the file is always a draft (`src/lib/plan/plan-file.ts`). "Load a
plan file" reads one strictly: JSON, one object, the plan schema id, every field the schema has (null
when it does not apply), each of the right type and in range, and no other key. Each problem names the
field ("Field alpha: Must be at most 0.5."). Empty text and empty lists are allowed, so a draft saved
half-filled loads again as it was. The plan is then shown in short lines, with what the lock still
needs, before "Use this plan" replaces the draft or starts a study. A file saved from a locked plan
loads with its lock fields cleared, and says so: loading never gives a locked plan, and the lock is the
app's, with the usual hashes. Saving, then loading, gives the same plan under `canonicalV2`, so the same
plan hash (`tests/plan-file.test.ts`); `e2e/study-plan-form.spec.ts` sets up and locks a Ki-67 plan in
the form and from a plan file, and gets the pinned results of section 11.

**Draft fields.** The form sets the
title, intended use, population and sites, each product's version and threshold (a typed number: no
slider and no "best threshold" button), the product under test, the primary endpoint, how exams with
no output count, and under "More plan settings" alpha, the bootstrap resamples, seed and cluster, and
notes. The draft is saved as it is typed, and the import's file hashes and same-exams report are kept
with the study (`src/lib/state/study-checks.ts`; counts only, no ids), so a reload keeps both and the
plan can be locked without loading the files again.

**Before the lock** the page shows data-integrity facts only: exams, patients, the reference's
positive, negative and not-known counts, exams every product has, and the data fingerprint. A
checklist names what is still missing; the lock button shows only when nothing is. No result
component renders before the lock. A problem with a box the form shows is named by that box's label and
in the unit typed there ("Prevalence 1 in percent: enter a value above 0 and below 100 %", "Target in
percent: enter a value from 0 to 100 %"; `src/lib/plan/form-words.ts`); any other problem is shown as
the validator states it, by the schema's path, which is also what a plan file or an import is refused
with. The checklist also asks for the sites the pre-specified subgroup (when it is by the site column)
or the site case mix compares or standardises to to be in Sites, which the results' scope line names. A
product's threshold box is marked optional when nothing in the plan reads that product at a threshold
(`productsNeedingThreshold` in `plan.ts`).

**Products.** The import names a product by the name typed for it; the plan and its fingerprint by a
short plan id (A, B, …). `planProductsFromImport` keeps a product's id while its name is unchanged and
gives a new product the first free id; `importFingerprint` keys each output and box file by that id,
and refuses an output whose product is not in the plan or a plan product with no outputs file. Box
files keep their own roles (`reference-boxes`, `output-boxes`) in the fingerprint, and their content
hashes are the import's (`table-content-v1`, `boxes-content-v1`).

**Locked.** The page lists every version (reason and changed fields for each amendment), the head lock
hash and the audit head with a copy button ("record these hashes outside TAMIAS"), the saved data
checks, and the study's audit chain. "Open results" records `results.opened` the first time. "Amend the
plan" opens the same form with a reason of at least 20 characters; a change that needs a new study is
refused with a button that starts the following study.

**Results gate.** Result components live in `src/components/evaluate/results/`, render only when
`resultsVisible` is true (locked and opened), and each carries `data-result` (a unit test fails when
one does not). `resultsView` orders the versions: the version locked when results were first opened is
primary and first, and each amendment made after that has a red banner, "Amendment k, made after
results were seen: <reason>", shown above every result. The results engine (#258 S2) is not in this
build: each version shows a placeholder and no outcome number.

## 8. Results engine and results page for locked-plan studies (#258)

`src/lib/results/engine.ts` computes the results of one locked plan version from the study's units
(one per exam, or one per slide in pathology). It renders nothing: the results page (below) words the
numbers. It takes the plan only from the gate (`lockedAnalysis` or `openResults`), so a
plan that is not locked, or a parameter that is not in the plan, is refused; a build other than the
one the plan was locked with is refused unless the caller accepts it after `openResults` recorded it.

**Per product, at the plan's threshold**: the unit-level 2×2 table; sensitivity, specificity, false
alarms per reference-negative unit, and false alarms per 100 units. Each has a Wilson interval
(`proportions.ts`) and a patient-cluster bootstrap interval (`cluster-bootstrap.ts`) with the plan's
B, seed and α. The bootstrap is primary when a patient has more than one unit (Wilson then assumes an
independence it does not have, and says so); with one unit per patient, or when the plan resamples
single units, Wilson is primary. With an AUC endpoint: the Mann-Whitney AUC with a DeLong interval and
a patient-cluster bootstrap interval. An empty denominator gives `null` with a reason, never 0.

**Failures.** A unit a product gave no output for is handled by the plan's rule. Intention-to-diagnose
(the default primary) counts it against the product: a miss on a reference-positive unit, a false alarm
on a reference-negative one, and the lowest or highest rank in an AUC. The other rule, leaving such
units out, is reported beside it as a labelled sensitivity analysis when the plan asks for one. Units
with no usable reference are always left out and counted.

**Vendor pairs.** Exact McNemar is run separately on reference-positive units (paired sensitivity) and
on reference-negative units (paired specificity), never on accuracy, with the 2×2 table of pairs, the
exact p (the #259 binomial, never chi-squared), the mid-p and the Newcombe 1998b paired difference.
b + c = 0 gives p = 1 with the note "no discordant pairs". The paired DeLong test needs at least
`delongMinPerClass` reference-positive and as many reference-negative units, a plan field (10 by
default; changing it is an amendment; strict review T7: "a minimum named in the plan"); below that the
AUCs are given without a test, and the message names the minimum. When the DeLong
variance is 0 there is no p-value (never p = 0). Beside it, a patient-cluster bootstrap of ΔAUC with a
bootstrap p against 0.

**Order.** Units are sorted by their id first and the bootstraps take patients in sorted order, so
shuffled rows give identical results, to the last digit. `resultsDigest` is the SHA-256 of the result's
canonical JSON; a test pins it. The engine has no platform branch: web and desktop run the same code.
Counts, Wilson and the bootstrap bounds use only +, −, ×, ÷ and √, which every IEEE-754 engine rounds the
same; the McNemar and DeLong p-values also use exp and log, which another JavaScript engine (the desktop
webview on macOS and Linux) may round differently in the last bit.

**Aggregation (pathology).** When the plan combines slides (`aggregation`: to `case` or `patient`, rule
`max`, `mean` or `any-positive`), the slide units from `joinSlideStudy` are combined first by
`aggregateSlides`: the group's score is the highest or the mean slide score (`any-positive` takes the
highest, so it gives the calls of `max`); a group with a slide that has no output has no output; the
group is reference-positive when any slide is, unknown when any slide has no reference, and negative
otherwise. Every count, interval and test is then per case or per patient, and the result names the
counted unit and the rule. The slide list is needed (`opts.slides`); without it the plan is refused.
`tests/results-pathology.test.ts` runs D2's fixture through `joinSlideStudy` at slide level and
aggregated, with Wilson intervals from statsmodels.

**The pre-specified subgroup** (#258 S4; evaluation review §2.3, medical review P4). The plan holds at
most one subgroup comparison (`subgroup`): a stratum field of the case list, group A (the comparison
group) and group B (the subgroup), the measure (sensitivity or specificity) of the product under test,
the margin δ, the fewest units per group (`minN`, counted in the measure's denominator) and the interval
(`newcombe-independent` or `cluster-bootstrap`). It is set in the plan form before the lock, with the
rule shown in words, and changing any part of it after the lock is an amendment. Per failure rule the
engine gives the measure in each group with its Wilson interval, and the difference B − A with:
- the Newcombe hybrid score interval for two independent proportions (Newcombe 1998, method 10,
  `newcombeDiff`), with a note when some patients have more than one unit or are in both groups;
- a patient-cluster bootstrap (plan B and seed), stratified by group when every patient is in one
  group, and resampling patients across both groups when some patient is in both.
The plan's interval decides the verdict. Units in neither group, or without the field, are counted and
left out. A plan without a subgroup gives results without the `subgroup` key, so no other subgroup is
computed or given a verdict; the exploratory subgroup views never use these strings.

The verdict (`src/lib/results/format-subgroup.ts`) is the first of these that applies, on the primary
analysis:
1. "Not enough data": either group has fewer than `minN`.
2. "Lower in <B> by more than δ": the whole interval is below −δ.
3. "No shortfall larger than δ in <B>": the whole interval is above −δ.
4. "Inconclusive for <B>": otherwise; the interval crosses −δ.

A bound exactly at −δ is inconclusive. If the interval excludes 0, a note says the difference is
statistically significant at α; that never changes the verdict. The wording never says "no difference"
or "the same". As for the primary endpoint, a version made after results were seen shows "No verdict:
secondary analysis, plan amended after results were seen". The results page shows the rule verbatim,
both groups and the difference, each with its n and unit, and the method beside every interval.
`tests/subgroup-verdict.test.ts` pins the rule order and the strings, including the three pinned cases
of the evaluation review (56/70 vs 48/80 → inconclusive, with the note; 9/10 vs 3/10 → lower, or not
enough data at minN = 30; 0/10 vs 0/10 → not enough data, or inconclusive at minN = 5).

**The site case-mix standardisation** (#258 S5; evaluation review §2.4, strict review T10, medical
review §4 and P6). Sites see different exams (lesion size, care setting, density), so their crude
sensitivities are not comparable. The plan (`caseMix`) declares, before the lock: the site column
(`siteField`), the case-mix column or a cross of two (`strata`), the standard case mix (`standard`:
`pooled`, all sites together, or `site`, the case mix of the site named in `standardSite`), the
measure (sensitivity or specificity) of the product under test, the interval (`cluster-bootstrap`),
optionally two sites to compare (`comparison`, a − b), and the Mantel-Haenszel cross-check
(`crossCheck`). The plan form shows it in words before the lock, with no counts; changing any part of
it after the lock is an amendment, and a plan without it gives results without the `caseMix` key, so
nothing is standardised that the plan does not declare. Per failure rule, counted in the measure's
denominator (reference positives for sensitivity), the engine (`src/lib/stats/standardise.ts` and
the results engine) gives:
- per site and stratum, the measure with its Wilson interval and the stratum's standard weight
  w_k = N_k / N; per site, the crude measure with its Wilson interval;
- per site, the directly standardised measure P = Σ w_k p̂_k. The primary interval is a patient
  bootstrap (plan B and seed) that resamples patients within site × stratum with the weights held
  fixed; when a patient has exams in two strata it resamples within the site, and the result says
  so. The Wald interval of the delta-method variance Σ w_k² p̂_k(1 − p̂_k)/n_k is secondary (clipped to
  [0, 1]; a stratum at 0% or 100% adds no Wald variance, and the page says so);
- for the comparison, P_a − P_b with the same bootstrap (within site × stratum, within site, or across
  both sites when a patient is at both) and the Wald interval of Var_a + Var_b; and the
  Mantel-Haenszel risk difference with the Sato (1989) variance, labelled as a cross-check because its
  weights n₁n₀/N come from the data.

Nothing is dropped silently. A unit without a site or stratum value is left out and counted. A stratum
with weight above 0 that a site has no units in makes that site's standardised value not estimable, and
the stratum is named; nothing is imputed. A stratum only one of the two compared sites has adds
nothing to the Mantel-Haenszel sums and is named. A stratum the named standard site has none of has
weight 0 and is named. With one site only the crude value is given; a standard with no units is not
estimable. With one stratum, the standardised value equals the crude one. The results page leads with
the stratum rows, then the crude and standardised values side by side, the comparison and the
cross-check, each with its n, unit and method, and the fixed line "Standardisation answers what each
site’s sensitivity would be with the same case mix. It does not fix a product that fails in one
stratum: read the stratum rows first." There is no verdict on the standardised values.

`tests/stats-standardise.test.ts` pins the hand-computed Simpson's-paradox example of the evaluation
review §2.4 (site A small 20/40, large 45/50; site B small 9/20, large 72/80: crude 72.2% against
81.0%, standardised to the pooled mix 77.4% against 75.8%) and the Mantel-Haenszel/Sato values to R.
`tests/casemix-results.test.ts` runs the same example as exams through the engine and the page.

Not here yet: finding-level endpoints (they need box matching). A group
is one value of its field; a group made of several values (for example density C or D) needs a
derived column in the case list.

**The results page** (Evaluate › Product evaluation, `src/components/evaluate/results/`, #258 S3). It
renders only after the lock and after "Open results". Each version is opened through the store first,
so `results.opened` is in the audit chain, then computed from its own locked plan, and shown in decision
1's order: the version locked when results were first opened first, then the others; an amendment made
after results were seen has its red banner above its results and no verdict.

- Every number is worded by `src/lib/results/format.ts` with its value and unit, its primary interval
  and method (the patient bootstrap when a patient has more than one unit, otherwise Wilson or DeLong),
  the other interval beside it, and its n as "x of n <units>". A number that cannot be estimated says
  why, and still has its n. p-values are never 0 ("p < 0.001").
- The verdict on the primary endpoint uses a fixed vocabulary (medical review §2): "Met the
  pre-specified target" when the whole primary interval is at or above the plan's target (at or below,
  for false alarms), "Did not meet the pre-specified target" when it is wholly on the other side,
  "Inconclusive" when it crosses it, with about how many more units would give an interval clearing the
  target (normal approximation, Buderer 1996: n = z²·p(1 − p)/W²). With no target in the plan
  (`endpoints.primary.target`, null by default) no verdict is given. It is always followed by a scope
  line: population, sites, units, patients, plan version, lock time and lock hash.
- Per product: the intention-to-diagnose analysis as primary and the exclusion analysis labelled
  "sensitivity analysis". Per vendor pair: exact McNemar on positives and on negatives, the paired
  DeLong or the engine's reason it was not tested, and the cluster ΔAUC. The plan's matching tolerance
  is written out when the plan matches findings. The lock, plan and data hashes and the results digest
  have copy buttons.
- The study keeps no rows. After a reload the page asks for the same files and checks each against the
  locked data fingerprint (`src/lib/results/reload.ts`): the same content is accepted (also when saved
  again with other line ends or row order), a different file is refused with its name and its content
  hash against the locked one, and the joined files must give the locked fingerprint as a whole.
- `tests/results-page.test.ts` pins what the page shows on D1's 24 exams and D2's slides, and
  `e2e/study-results.spec.ts` checks the screen shows exactly that, from import to rendered results.

Known limits: the results are computed in the page, not in a worker, so a study of many thousand units
pauses the page while the bootstraps run.

## 9. Pathology detection metrics: false positives per mm², FROC and count agreement (#258 H1)

`src/lib/results/detection.ts` adds finding-level results on slides to the results engine
(`StudyResults.detection`). It runs when the locked plan has `detection` settings (null by default)
and a `matching` rule; each setting is a plan field, so changing one after the lock is an amendment.
Per product that has findings, and per failure rule (the plan's primary rule, and the other as a
labelled sensitivity analysis), at the product's operating point:

- **Finding sensitivity** = ΣTP / Σ reference objects, and **false positives per slide** = ΣFP /
  N slides. Every analysed slide is in the denominator, normal slides with no finding included.
- **False positives per area** = ΣFP / ΣA × `areaMm2` (per 1 mm², or per 2 mm² for mitotic counts; never
  per HPF), the ratio of sums, with the per-slide median beside it. A slide's analysed area is
  A = mask pixels × (mppX × downsample x) × (mppY × downsample y) × 10⁻⁶ mm² (`maskAreaMm2` in
  `src/lib/pathology/mpp-source.ts`), from the slide's own µm per pixel along each axis, so pixels that
  are not square are measured as they are. The mask comes from the source the plan locks
  (`detection.tissue`): the reference's tissue or ROI annotation, or a tissue model named by its SHA-256
  and threshold. A slide whose mask came from another model or threshold is refused (strict review T5).
  With source `none`, false positives are given per slide only. The result names the source next to
  every rate per area. Beside the bootstrap, the Garwood exact Poisson interval
  [χ²_{α/2}(2k)/2, χ²_{1−α/2}(2k+2)/2] / ΣA is a check: it assumes Poisson counts and is too narrow when
  false positives cluster on some slides.
- **FROC**: sensitivity against false positives per slide or per `areaMm2` of tissue (`froc.fpAxis`),
  over every finding (no operating point). Duplicates the plan ignores and hits on areas to ignore are
  neither true nor false positives. With greedy matching by score (required with a FROC) the match at a
  threshold does not depend on the findings below it, so one matching gives the whole curve. The curve
  kept is its upper envelope from (0, 0): for each number of false positives, the highest sensitivity
  reached with that many. It is read at the plan's rates (`froc.rates`) by linear interpolation
  (`linear`, as `numpy.interp`; past the last point the last sensitivity is held) or by the step rule
  (`step`, the best sensitivity at or below the rate). The score is the mean of those sensitivities.
  `camelyon16Froc` (`src/lib/plan/detection-presets.ts`) fills the CAMELYON16-style plan: a point is a
  hit inside a tumour region dilated by 75 µm, several hits on one region count once, regions labelled
  `itc` are left out, and the rates are 1/4, 1/2, 1, 2, 4 and 8 false positives per slide with the
  linear reader. ITC regions are marked by label; the challenge's 275 µm diameter rule is not applied.
- **Count agreement** per slide (on the shared continuous-agreement engine,
  `src/lib/agreement/continuous.ts`, the one scored endpoints use; section 11): reference objects (not
  those to ignore) against the product's findings at the operating point (true and false positives and duplicates; hits on areas to ignore are not
  counted), as counts or as densities per `areaMm2` (`counts.normalise`). Bland-Altman on product −
  reference, or on log(count + 0.5) (`counts.scale: log`, back-transformed to a ratio): the bias with a
  Student-t interval, and the limits bias ± z·SD (z the 1 − α/2 normal quantile, 1.96 at α = 0.05)
  with the Bland & Altman (1999) interval limit ± t·SD·√(1/n + z²/(2(n − 1))). Lin's concordance
  correlation coefficient ρc = 2s_xy / (s_x² + s_y² + (x̄ − ȳ)²) with 1/n moments, with its Fisher-z
  interval and Lin's standard error (with the 2000 correction). Below 3 slides there is no interval
  for the limits or ρc; when a side does not vary there is no Fisher-z interval, and the result says
  why.

**Units, n and intervals.** Every measure names its unit ("false positives per 2 mm² of tissue",
"objects per slide") and its n (slides) and clusters. Every interval names its method: `cluster-bootstrap`
(primary for each estimate), `garwood-exact-poisson`, `student-t`, `bland-altman-1999` or
`fisher-z-lin`. The bootstrap resamples what the plan says (`bootstrap.cluster`): whole patients, or single
slides; for the FROC and the agreement statistics each draw recomputes the whole statistic from the drawn
slides. With the plan's B, seed and α, the same plan and data give the same numbers to the last digit,
also with the slides or the findings in another order.

**Failures and missing references.** A slide whose product score is `null` has no output. Under
intention-to-diagnose every reference object on it is missed, it adds no false positive, and its count is
0; under exclusion it is left out. Slides with no usable reference (none at all, or a positive reference
without its objects) are left out and counted.

**On the results page** (section 8) each product with findings gets a "detection metrics" block after
the vendor pairs, worded by `src/lib/results/format-detection.ts`: every number with its unit, its
bootstrap interval (with B and the seed) first, the other interval and its method beside it (Garwood with
the per-slide median, Student t, Bland & Altman 1999, Fisher z), and its n. `tests/detection-results-page.test.tsx`
pins the wording on the fixture.

Not here yet: slides scored on annotated regions only (a plan that asks for it is refused, since the slides
do not carry their regions), a plan form for these settings, and an import that puts findings and tissue
masks on slide units; the masks' own files are not yet part of the data fingerprint.

## 10. Review queue (#258 Q1, Q2)

Under the results of a locked study (Evaluate › Product evaluation, after "Open results") the review
queue lists what a reviewer should look at again. Code: `src/lib/study/review-queue.ts` (the queue),
`src/lib/study/review-open.ts` (where an item opens), `src/components/evaluate/results/ReviewQueue.tsx`
and `src/components/shell/ReviewBar.tsx`.

**What is in it.** It is built from the primary locked version and the study's units with the results
engine's own calls (`unitCalls` in `results/engine.ts`, `findingOutcomes` in `results/detection.ts`), so
it holds exactly the errors the locked result counts:
- every false negative ("miss") and false positive ("false alarm") of each product the plan gives an
  operating point, per counted unit (exam, slide, case or patient), under the plan's primary failure
  rule. A unit with no output is a miss or a false alarm under intention-to-diagnose, marked "no
  output"; when the plan leaves failures out, it is not in the queue. The counts equal the primary
  table's FN and FP (`tests/review-queue.test.ts` checks this on D1's exams and D2's slides). On a
  scored plan (section 11) the operating point is the primary cut-off: a miss is a slide the reference
  puts on its upper side and the product does not, a false alarm the reverse, on the slides the primary
  analysis counts (the region rule's `exclude-slide` included, section 13). The item shows the
  product's score in the scale's words ("29.5%", "1+") and the cut-off ("30% (30% or more)"). The counts
  equal the primary 2 × 2 table (`tests/review-queue-scored.test.ts`, on the Ki-67, HER2 and region
  studies);
- with detection metrics in the plan (pathology), every reference object no finding matched and every
  product finding that matched nothing, by the plan's matching rule; these equal the detection
  totals' FN and FP;
- controls: 10 % of the concordant units (every product's call agrees with the reference), rounded up,
  those with the smallest SHA-256 of the lock hash and the unit id. They are fixed by the lock, so
  nobody picks them, and they keep the reviewer from seeing only the product's errors (discrepant
  analysis, Hadgu 1996; medical review §3).

**Order and names.** Random, by the SHA-256 of the lock hash and the item id, or by exam or slide;
never by score (ordering by score teaches the reviewer what the product thinks; pathology medical
review §4.4). The rule is shown above the list. Products are "Product 1", "Product 2", by their place
in the plan, never by their names.

**Reviewing.** Blind first look is on by default: an item's kind, product, score and marks are hidden
until a first impression is recorded (finding present, no finding, cannot tell). Then the categories of
the medical reviews are offered, for radiology (medical review §3) or pathology (pathology medical
review §4.4), each with "needs a second opinion"; controls get "reference correct" or "reference
wrong". J and K move to the next and previous item, 1 to 9 choose. Each decision is a `review.decided`
record in the study's audit chain (`recordReviewDecision`: item id, lock hash, decision, category),
restored from it after a reload once the study's files are loaded again.

**Review is not evaluation.** A decision never changes a locked version, its fingerprint or any number
of its results; `tests/review-queue.test.ts` checks the versions are the same bytes and the results
digest is the same after every item is reviewed. The "after review (secondary, not pre-specified)"
table counts the decisions per product and kind, and how many references the reviewer called wrong in
each direction. It recomputes nothing: a corrected reference is a new dataset, which needs a new study.

**Reference versions** (#287 PV8). Version 1 is the locked reference; it never changes and every
locked number uses it. "Save as reference version 2" (under the after-review table) saves what the
review now says is wrong as the next version: a `reference.versioned` record in the study's audit
chain (`recordReferenceVersion`) with the lock hash, the version's number, the SHA-256 of the version
before (the lock hash for version 2), every correction against the locked reference, and its own
SHA-256 over those. A correction turns a unit's reference positive to negative or back, removes a
reference object a miss pointed at, or adds a product finding a false alarm pointed at. Items that
disagree about one unit or finding are left out and counted. Each version holds every correction so
far, so it reads on its own, and saving the same corrections twice is refused. `verifyStudy` checks
the numbering, the links and each version's hash. "Download" saves a version with every unit's
corrected reference (`tamias.reference-version.v1`, pseudonymous ids only), as the reference for an
after-review analysis or a new study. `tests/review-queue.test.ts` checks the locked versions, the units
and the results digest are unchanged after a version is saved.

**Opening an item** ("Open in Radiology" or "Open in Pathology"; the bar over the viewer has the item,
its categories, Previous (K), Next (J), each of which opens the item at once, and "Back to the review
queue"):
- Radiology, on the exam's images open in Review › Radiology (the study keeps no images: open them
  first), at the slice of the item's first box, reference first. A box file's `z` column is kept on the
  image as its slice; a box on a DICOM instance opens there, found by the pseudonym of the series' own
  SOP Instance UIDs under the profile's salt. The reference and each product are drawn as the
  read-only overlays of #258 V1, in their colours and dash patterns, after the first look.
- Pathology, on the slide open in Review › Pathology when its SHA-256 is the item's slide in the locked
  slide list (otherwise the bar says it is another slide). The view fits the item's region: its
  finding, or every finding of the slide, padded by a quarter of its size and at least 0.5 mm across
  (about a 20× field); the whole slide when the study has no region for it. The slide's findings
  replace the overlay layers (#258 V2) after the first look; a slide with no findings in the study
  keeps the layers opened by hand.

An open that has not finished after 10 s (a viewer that did not start, a jump that never ends) is reported in the bar as
not shown; J, K and the categories work all the while.

Known limits: the control share (10 %) and blind first look are not plan fields yet. Exam-level
radiology studies have no lesion-level items (the engine does no box matching for radiology). The
pathology import does not put findings on slide units yet, so a pathology item opens at a region only
for units that carry findings. Keys pressed inside the radiology viewer's frame stay with the viewer:
click outside it, or on the bar, before J or K.

## 11. Scored endpoints: agreement at the cut-off, on the continuous scale and over ordinal levels (#288 E1, E2, E3)

A locked plan can score slides instead of calling them yes or no (`scoring`, #288 E1): the reference and
each product give a number on a continuous scale (Ki-67 as the percent of positive tumour cells, the
H-score from 0 to 300, PD-L1 TPS or CPS) with the plan's cut-offs, or a level on an ordinal scale. The
slide import reads every value on the plan's scale and refuses one off it. For a continuous scale
`src/lib/results/scored.ts` computes, per product (`StudyResults.scored`; the key is absent for a yes/no
plan, so those results are unchanged to the byte):

- **Primary: agreement at the plan's primary cut-off** (`scoring.primaryCutoff`), then, as secondary, at
  each other cut-off. A cut-off's `equalGoes` says which side a score equal to it is on ("30% or more",
  "5% or less"). The 2 × 2 table of the reference's side against the product's, and **sensitivity**
  (slides the product puts on the upper side, of those the reference puts there), **specificity** (the
  same for the lower side) and **overall agreement** (same side, of all slides with a reference score).
  Each has a cluster bootstrap interval, shown first (whole patients, or single slides, as
  `bootstrap.cluster` says, with the plan's B, seed and α), and a Wilson interval beside it, labelled as
  assuming independent slides when a patient has more than one.
- **Secondary: agreement on the continuous scale**, on the slides with both scores, from the
  continuous-agreement engine `src/lib/agreement/continuous.ts` (the same code as H1's count agreement,
  section 9):
  - Bland–Altman (1986): the bias (product − reference) with its Student-t interval, and the limits of
    agreement bias ± z·SD with the Bland & Altman (1999) interval limit ± t·SD·√(1/n + z²/(2(n − 1))).
    The plan's `scale.differences` says how a difference is taken: `absolute` (in percentage points or
    H-score points) or `log`, log(score + `logOffset`) of product minus reference, read back as a ratio;
    every scale here can read 0, so the log needs an offset above 0. Changing it after the lock is an
    amendment.
  - Lin's concordance correlation coefficient with its Fisher-z interval (Lin's standard error, with
    the 2000 correction).
  - **ICC(A,1)**: two-way random effects, absolute agreement, single measure (McGraw & Wong 1996; the
    same as Shrout & Fleiss ICC(2,1)), from the two-way ANOVA of `agreement/icc.ts`, with its F-based
    interval (Satterthwaite's degrees of freedom). The result states this form next to the number. A
    constant offset between product and reference lowers it; ICC(C,1) (consistency) would not, so it is
    not the one reported.
  Each also has a cluster bootstrap interval. The CCC and the ICC read the scores as they are, whatever
  `scale.differences` says.

**Which interval comes first.** One rule for the whole scored block: the cluster bootstrap interval is
shown first, as the block's note says, at every cut-off (Wilson beside it), on the continuous scale
(Student t, Bland & Altman 1999, Fisher z or F-based beside it), for the weighted kappa, for the cell
index (section 14) and for readers against the product (section 16). The yes/no results of section 8
state their own rule in the scope note (the patient bootstrap when some patients have more than one
unit, otherwise Wilson and DeLong); a slide-QC view without the flagged slides keeps the whole study's
choice (section 15). `tests/results-interval-order.test.ts` checks both.

**A bootstrap interval of zero width.** When the bootstrap's two limits are the same value (every
resample finds 7 of 7, say), it shows no spread, so it says nothing about the uncertainty. It is not
swapped for another method: the plan's primary interval keeps its place, and the page adds, inside the
method's brackets, "zero width: the resamples give no spread, so this interval does not show the
uncertainty". The interval beside it (Wilson, say) is unchanged and is the one to read. The same words
are used on every block that shows a bootstrap interval (`noSpread` in `results/format.ts`, pinned in
`tests/results-format.test.ts`).

**The plan's endpoints and the verdict.** The plan's endpoints (sensitivity or specificity of a product)
are read at the primary cut-off, so the verdict on the results page comes from the plan's primary
endpoint and its target, by the rule of section 8, and from nothing else. No verdict is given on the
other cut-offs or on the continuous scale. An AUC or false-alarm endpoint is not computed on a scored
plan and the page says why.

**Failures and missing references.** A slide with no reference score is left out and counted. A slide
with no product score is on the wrong side of every cut-off under intention-to-diagnose, and left out
under exclusion (the sensitivity analysis when the plan asks for one); it has no value on the continuous
scale, so the continuous statistics always leave it out and say how many. Below 2 slides with both
scores nothing on the continuous scale is estimated; below 3 the limits and the CCC have no analytic
interval. Shuffled slides give the same numbers to the last digit.

**On the results page** each product gets a block after the scope line, worded by
`src/lib/results/format-scored.ts`: agreement at the primary cut-off first, in a frame and labelled
"Primary", then the other cut-offs and the continuous scale, each labelled "Secondary". Every number has
its unit (slides, percentage points, H-score points, the coefficient), its interval with the method
named, the other interval beside it, and its n ("1 of 3 slides at 30% or more by the reference", "6 slides
with both scores, from 5 patients").

**Ordinal scales (#288 E3).** On an ordinal scale (HER2 0, 1+, 2+, 3+; Grade Groups 1 to 5; lymph-node
categories) a grade is its level's rank, 0 for the lowest, and each cut-off is a level: its upper side is
that level and those above ("1+ or higher" against "0"; "2 or higher" against "1" for GG1 against
≥GG2). Agreement at the cut-offs is computed as above, the primary cut-off first and labelled primary.
In place of the continuous scale's statistics the secondary section, on the slides with both grades,
gives:
- the **confusion table** over every level of the plan, the reference's grade down and the product's
  across, a level nobody used included, so it still counts in the weights;
- **exact agreement**, the same grade from both, with its patient bootstrap and Wilson intervals;
- **weighted kappa** with the plan's declared weights (`scale.weights`: `linear`, a disagreement of d
  levels out of k counts d/(k − 1), or `quadratic`, (d/(k − 1))²), and **unweighted kappa** beside it.
  Each has a patient-cluster bootstrap interval (primary; whole patients or single slides as the plan
  says, with its B, seed and α) and the asymptotic interval κ ± z·SE (secondary), with the
  Fleiss, Cohen & Everitt (1969) variance as statsmodels and SAS give it, bounded at ±1 (as psych's
  `cohen.kappa` does). The page names the method of both.

The kappa code (`src/lib/stats/kappa.ts`) is the one Monitor uses: it moved there from
`monitor/concordance.ts` unchanged, and `tests/monitor.kappa-pin.test.ts` pins Monitor's agreement
outputs on `examples/monitoring/sample.ndjson` to the byte, as computed before the move.

**What a scored plan can be locked with.** `validatePlan` (and so the lock checklist and the lock
itself) accepts a scored plan only when it can give its results in this version: a continuous or ordinal
scale, counted per slide, with sensitivity or specificity endpoints. It refuses, each with a plain message
naming the plan field, combining slides into cases or patients (`aggregation`), vendor pairs, a
pre-specified subgroup, the site case-mix standardisation (`caseMix`, #258 S5), and an AUC or false-alarm
endpoint. A study can therefore never lock a scored plan that cannot produce its results; the engine
keeps the same refusals as a guard. Yes/no plans are not affected.

**The plan form and the scored fields (#258).** The scored endpoint is set in the plan form
(`ScoringInput.tsx`), before the lock and in an amendment: what is scored, the antibody clone (for an
immunostain), the platform and protocol, the tissue, global or hot-spot scoring, the guideline, the scale
(continuous or ordinal), the cut-offs and the primary one, the Bland–Altman differences (continuous) or
the kappa weights (ordinal), the scoring region with its label, annotation SHA-256 and outside rule, and
readers with the agreement measure they are compared by (Lin's CCC or ICC(A,1) on a continuous scale,
weighted kappa on an ordinal one). A continuous scale's range is fixed by its measure (0 to 100, 0 to 300
for the H-score), so the form shows it and does not ask for it. Choosing a guideline fills in its scale
and cut-offs (`guidelineScale` in `scoring.ts`), which can still be changed; the lock checklist then says
when they no longer follow it. Choosing a scored endpoint clears what a scored plan cannot be locked with
(thresholds, matching, aggregation, vendor pairs, subgroup, case mix; `withScoring` in
`src/lib/plan/plan-kinds.ts`). The plan in words (`ScoringSummary`) is shown under the boxes. The target,
the failure rule and the prevalences are the form's usual fields. `tests/plan-kinds.test.ts` checks that
each kind the form builds (Ki-67, HER2, readers, an annotated region, cell classes, slide QC) is the plan,
to the plan hash, that the e2e fixtures lock.

## 12. PPV and NPV at a declared prevalence (#288 E10)

PPV and NPV depend on the prevalence, so the study's own values hold only for a population with the
study's case mix. A plan can declare up to five prevalences before the lock (`prevalences`): each has a
short label (40 characters at most, each label once), a value strictly between 0 and 1, and a source
note in free text (a registry, a paper, the department's own audit; required). It is an amendment-class
field: adding, changing or removing it after the lock is an amendment, never a new study. A plan that
declares none has no `prevalences` key at all, so it hashes as before and its results are unchanged to
the byte (`validatePlan` refuses `null` and an empty list). It needs a threshold or a scored endpoint's
cut-offs, as PPV and NPV come from sensitivity and specificity there. The plan form has it under "More
plan settings".

For every analysis with sensitivity and specificity at an operating point (each product with a
threshold under each failure rule; on a scored plan each cut-off under each failure rule, the upper side
counted as positive, on a continuous scale and on an ordinal one alike, where a cut-off is a level and
that level or higher is positive, for example HER2 1+ or higher against 0), `src/lib/results/predictive.ts` computes (`predictive` on the product analysis or
the cut-off analysis):

- **In the study**: PPV = TP / (TP + FP) and NPV = TN / (TN + FN), with the Wilson interval and the
  plan's cluster bootstrap, the primary one chosen as for sensitivity (section 8), and the study's
  prevalence, reference-positive units of all units in the table.
- **Secondary: at each declared prevalence p**, by Bayes' theorem from the study's sensitivity Se and
  specificity Sp: PPV = Se·p / (Se·p + (1 − Sp)(1 − p)) and NPV = Sp(1 − p) / (Sp(1 − p) + (1 − Se)·p).
  Two intervals, both named on the page:
  - primary: the plan's cluster bootstrap (whole patients, or single units; B, seed and α from the plan),
    each resample's Se and Sp put through the same formula; a resample with no reference-positive or no
    reference-negative unit, or a 0/0, is dropped and counted as degenerate;
  - second: the logit interval of Mercaldo, Lau & Zhou (2007): logit(PPV) = log(Se·p / ((1 − Sp)(1 − p)))
    with Var = (1 − Se)/(Se·n₁) + Sp/((1 − Sp)·n₀), logit(NPV) = log(Sp(1 − p) / ((1 − Se)·p)) with
    Var = Se/((1 − Se)·n₁) + (1 − Sp)/(Sp·n₀), n₁ and n₀ the reference-positive and reference-negative
    units. When a count of the 2 × 2 table is 0 it is their adjusted logit interval (Se and Sp as
    (x + z²/2)/(n + z²), n as n + z²), as bdpv's `BDtest` does; the page says so. Like Wilson, it
    assumes independent units, and says so when a patient has more than one.

A value that is 0/0 (Se = 0 and Sp = 1 for PPV; Se = 1 and Sp = 0 for NPV) is not estimable and the page
says why; it is never shown as 0.

**On the results page** each analysis's block ends with "Predictive values": the study's prevalence in
a sentence and its own PPV and NPV, then "Secondary: PPV and NPV at prevalences declared in the plan",
with the statement that the prevalences were declared in the plan before the lock and are not estimated
from the study, the formulas, each prevalence's label, value and source, and one row per PPV and NPV:
the value, the bootstrap interval, the logit interval and the n behind it ("Sensitivity 7 of 8
reference-positive exams; specificity 14 of 15 reference-negative exams"). A percentage that would read
0.0% or 100.0% without being 0 or 1 gets more decimals (an NPV of 99.73%). No verdict comes from these
rows.

## 13. Scoring region check: did scoring stay inside the locked region? (#288 E6)

A scored pathology plan locks where slides are scored (`scoring.region`): the whole slide, or one region
of an annotation file named by its SHA-256 and the region's class (E1). For an annotated region the
study takes that file and, for the reference and each product, an optional file of the positions they
scored, and the results check each slide's positions against its region
(`src/lib/results/region-check.ts`).

**Files.** Both are GeoJSON FeatureCollections in level-0 pixels (origin at the top-left corner, y down),
read by the shared GeoJSON reader (`geometry/geojson.ts`; `pathology/eval/scored-positions.ts`). One
file covers the whole study, so each feature names its slide in `properties.slide_id` with the slide
list's pseudonymous ids, which are replaced by the same salted pseudonyms at once. The region file's
features of the plan's class (`properties.classification.name`, case and spacing ignored) are the
region, polygons with holes, boxes or MultiPolygons, a slide's region being the union of its features;
features of other classes are counted and not used. A positions file gives one item per feature point
(Point, MultiPoint) or per shape (the centre of its box, the centre the matcher uses). The region file
must be the one the plan locks: a file with another SHA-256 is refused, and a plan with an annotated
region cannot be joined without it. All of them are part of the data fingerprint (roles
`scoring-region`, `reference-positions`, `output-positions`), so they are loaded again on the results
page and a changed file is refused.

**The check.** Per slide and per source: the items, how many are inside, the share inside, and the
largest distance outside, in µm from the slide list's µm per pixel along x and y, or in level-0 pixels
when the slide list gives none. Inside means at distance 0 from the region, from the matcher's
`pointPolygonDistance` (`geometry/match.ts`): a point on the boundary is inside, a point in a hole is
outside at its distance from the hole's edge. A slide with no region drawn has every item outside. A
slide breaks the plan when more items lie outside than its rule allows: `scoring.region.outside`
(`maxItems`, and `handling` `report` or `exclude-slide`), an amendment-class field. A plan that states
no rule has no `outside` key, so it hashes as before, and it gets the default: no item outside, reported
as a deviation.

**What it changes.** It is a reported check, never a silent exclusion: with `report` (and by default)
the results are computed as planned on every slide and the page says so. Only with `exclude-slide` are
the slides that break the rule left out of that product's results (each cut-off, its PPV and NPV at the
plan's declared prevalences (section 12), which come from the same 2 × 2, and the secondary statistics),
and the check names them. A source with no positions file (for example a product that only
gives a slide-level Ki-67 %) is shown as not checked, never as a pass. A plan that scores the whole slide
has no region to check, and the page says that.

**On the results page** a "Scoring region" block sits above the scored results
(`src/lib/results/format-region.ts`): the region and the rule in a sentence, then one line per reader or
product, and for a source with slides that break the rule a table of those slides (slide key, items,
inside with its share, outside, the farthest distance outside).
## 14. Cell classes of an immunostain: positive, negative and excluded cells (#288 E5)

On a Ki-67 or ER slide every cell the reference marks and every cell a product marks is one of three
classes: **positive** (a stained tumour cell), **negative** (an unstained tumour cell) or **excluded** (a
cell the plan's rule does not count, such as a lymphocyte or a stromal cell). A detection plan (section
9) can say so in `detection.cellClasses` (`src/lib/plan/cell-classes.ts`):

- `property`: the key of each GeoJSON feature's `properties` the class is read from; a dot reads inside
  an object, so `classification.name` is QuPath's class name.
- `values`: the file values of each class (`positive` and `negative` need at least one, `excluded` may
  have none). A value belongs to one class only, and it cannot also be an area to ignore
  (`matching.ignoreLabels`).
- `matching`: how a product cell is paired with a reference cell.
  - `class-blind` (the default): by position only, with the plan's matching rule exactly as in section 9;
    the class agreement of the matched pairs is reported beside it. A cell found in the right place with
    the wrong class is one match with a class error, counted once.
  - `same-class`: a pair must also agree on class. A cell found with the wrong class is then both a
    missed reference cell and a false positive, so one error is counted twice, and the matched pairs
    agree on class by construction (class agreement is not computed, and cannot be the primary part).
    Classes split both sides into disjoint sets and neither assignment rule lets a cell of one class
    compete for a cell of another, so this is computed by matching each class on its own (areas to
    ignore apply to every class). The whole detection analysis of the plan, its finding sensitivity, false
    positives and the review queue's misses included, follows the plan's class rule.
  Class-blind is the default because it keeps localisation and classification apart: its sensitivity is
  the class-free sensitivity of section 9, and every classification error shows once, in the confusion
  table, where a reader can see which way it goes.
- `index`: `positive-of-positive-and-negative`, the only rule in this version: a slide's index is its
  positive cells over its positive and negative cells, in percent; excluded cells are left out of both
  counts. It is written in the plan so the rule is part of what is locked.
- `primary`: which part of the results is primary: `index-agreement`, `class-agreement` or
  `detection-by-class`. No verdict comes from these results; the page's verdict stays the plan's primary
  endpoint (section 8).

The field is optional: a plan whose points have no class has no `cellClasses` key at all, so it hashes as
before and its results are unchanged to the byte (H1's pinned digests and `PINNED_DIGEST` still hold).
Adding, changing or removing it after the lock is an amendment.

**Files.** The reference's cells and each product's are one GeoJSON FeatureCollection each for the whole
study (`src/lib/pathology/eval/cell-points.ts`; roles `reference-cells` and `output-cells` in the data
fingerprint), read like section 13's positions files: every feature names its slide in
`properties.slide_id` with the slide list's pseudonymous ids, which are replaced by salted pseudonyms at
once; a Point is a cell, a MultiPoint several cells of one class, an outline a cell at the centre of its
bounding box; a product cell's score is `properties.score` (or `measurements`). A cell with no class, or
a class value the plan lists for no class, refuses the file by feature, naming the plan's key and not
the value. With a tolerance in µm each slide needs its µm per pixel in the slide list.

**Results** (`src/lib/results/cell-classes.ts`, `classes` on each detection analysis), per product and
failure rule, at the product's operating point:

- **By class**: detection sensitivity (reference cells of the class that are matched, of the reference
  cells of the class), PPV (product cells of the class that are matched, of the product's true and false
  positives of the class; duplicates the plan ignores and cells on areas to ignore are neither) and
  false positives of the class per `areaMm2` of tissue as in section 9, with the per-slide median and the
  Garwood interval as a check; per slide when the plan has no tissue source.
- **Among the matched pairs**: the 3 × 3 table of the reference cell's class (down) against the product
  cell's (across), and class agreement, the pairs on the diagonal of all pairs.
- **The index**: per slide from the reference's cells and from the product's (its true and false
  positives and duplicates at the operating point, as section 9 counts them), and their agreement on the
  slides with both, from the continuous-agreement engine (`agreement/continuous.ts`, through
  `continuousAgreementResult` in `results/scored.ts`, the code of section 11): Bland–Altman bias and
  limits in percentage points with the Student-t and Bland & Altman (1999) intervals, Lin's CCC with its
  Fisher-z interval and ICC(A,1) with its F interval. A slide with no positive or negative reference
  cell, with no output from the product, or with no positive or negative product cell has no index pair:
  it is left out of the index agreement and counted by reason.

Every proportion has the plan's cluster bootstrap interval first (whole patients, or single slides, with
the plan's B, seed and α) and the Wilson interval beside it, which assumes independent cells (cells on
one slide, and the slides of one patient, are not); every agreement statistic the bootstrap first and its
analytic interval beside it. Each number shows its n: cells or pairs, slides and patients.

**On the results page** each product with cell classes gets a "By cell class" block after its detection
metrics (`src/lib/results/format-cell-classes.ts`): the plan's class rule in words, then the plan's
primary part, framed and labelled primary, then the other two, labelled secondary, in the order index
agreement, class agreement (with its table), detection by class (per failure rule).

**With slide QC (section 15).** When the plan also has a `slideQc` section, each of its two views of the
main endpoint (every slide, and the slides the QC reference does not flag) also carries the results by
cell class of its own slides, from the same engine run, primary analysis (`cellClasses` on the view), and
the page gives the plan's primary part by cell class in both views. A study whose main quantity is the
index thus sees it with and without the flagged slides; the verdict is still read from the plan's primary
endpoint in the view the plan names. The "By cell class" block itself stays on every slide.

Not here yet: a plan form for these settings (as for the rest of `detection`), cut-offs on the index
(agreement at a declared Ki-67 cut-off comes from a scored plan, section 11), and other index rules
(H-score from intensity classes, PD-L1 TPS and CPS).

## 15. Slide-QC flag evaluation (#288 E7)

A slide-QC product flags slides, or tiles of slides, for artefacts: blur, folds, pen marks, missing
tissue. TAMIAS does not flag anything itself. It compares a QC product's flags with the study's QC
reference and shows how the main endpoint changes when the flagged slides are left out.

**The plan.** An optional `slideQc` section, for pathology plans only. It has:

- the QC products under test (`products`), each with its own id, not one of the main endpoint's products;
- the flag classes they may give (`flagClasses`, at most 12): lower-case words joined by hyphens, for
  example `blur`, `fold`, `pen-mark` or `tissue-missing`;
- the unit (`unit`): `slide` for whole-slide flags, or `tile` with the tile edge in level-0 pixels
  (`tileSizePx`, null for whole slides);
- who made the QC reference (`reference.description`);
- which view of the main endpoint is primary (`mainEndpoint.primary`): `all-slides` or `without-flagged`.

The section is amendment-class. A plan without it has no `slideQc` key, so it hashes as before: the
pinned digests of the results engine, of H1 and of every fixture are unchanged. `validatePlan` refuses
`null`, a radiology plan, an id shared with a main product, a class that is not a hyphenated lower-case
word (or is `none` or `any`), a class given twice, and a tile size that does not fit the unit. The plan
form and the locked plan show the section under "Slide QC".

**The files** (`src/lib/pathology/eval/slide-qc.ts`). The study's QC reference file and one flag file per
QC product, read as tables like the other files of a pathology study. Each row is one assessed slide, or
one tile (`x` and `y`, its top-left corner in level-0 pixels on the plan's tile grid), and one class. An
empty class cell, or `none`, means the slide or tile was assessed and not flagged. A slide or tile with
several flags has one row per class. A slide or tile that a file does not list was not assessed. For a
product, that means no output; it is never read as "no flag". A product column, if present, must name
the QC product. Slide ids get the slide list's salted pseudonyms, as in the D2 and E6 readers. An id
that looks like an accession number, a barcode or a name refuses the whole file, by row, and the message
does not repeat the id. So do a class the plan does not have and a tile off the grid. Both files are
part of the locked data, under the data-fingerprint roles `qc-reference` and `qc-output` (with the QC
product's id). A study without them has the same fingerprint as before.

**The results** (`src/lib/results/slide-qc.ts`, `slideQc` in the results; absent without the section).
For each QC product, for any flag and for each class:

- sensitivity: units both flag, of the units the reference flags;
- specificity: units neither flags, of the units the reference does not flag;
- PPV: units both flag, of the units the product flags.

Each has its n and two named intervals: the cluster bootstrap first (the plan's B, seed and α) and the
Wilson interval second. Wilson notes that it assumes independent units when a cluster has more than one.
Results are given per slide and, with tile flags, per tile:

- **Per slide.** A slide carries a class when the file flags the slide, or any of its tiles, with it.
  Resampling follows the plan: whole patients, or single slides.
- **Per tile, clustered by slide.** One unit per tile the reference assessed. The product's flag is the
  one at the same position. The tiles of a slide are resampled together, so a slide with many tiles cannot
  narrow the interval.

These are left out and counted: slides or tiles the reference has no line for, slides or tiles the
product has no line for, and the product's tiles that are not among the reference's.

**The main endpoint with and without flagged slides.** The results engine runs twice on the same locked
analysis: once on every slide (the study's own results), and once on the slides the QC reference does
not flag with any class on any tile. There is no second copy of the engine. Both views of the plan's
primary endpoint, primary analysis, are shown side by side, and the plan's primary is named. The verdict
is read from that view. If the reference flags every slide, the second view says so and gives no
numbers. Both views use the whole study's primary interval: when some patients have more than one slide
the patient bootstrap is primary on every slide, and stays primary without the flagged slides even if
those leave one slide per patient, so the two cards show their intervals in the same order (and the
reverse for a study with one slide per patient).

**The blur test on the example slide** (`tests/fixtures/pathology-qc`, `e2e/fixtures/qc-blur.ts`). Eight
slides are 1280 × 768 px windows of `examples/pathology/colon_he_cptac_coad.jpg` (CPTAC-COAD via NCI IDC,
CC BY 4.0). On four of them, eight 256-px tiles are blurred by a declared method: a separable Gaussian
of σ = 4 px of the unblurred window, kernel radius 12, edges clamped, then JPEG at quality 90. The copies
are made when a test runs, and only their SHA-256 values are committed, in the slide list. So the QC
reference is known by construction. A test checks that each blurred tile's sharpness (the variance of
the Laplacian) falls below 5% of the original's while every other tile stays within 20%. A made-up QC
product misses one blurred tile, raises one false blur and one false fold, and has no output for one
slide. Its counts are worked by hand in the fixture's README. The e2e opens a blurred copy in the viewer,
where it matches the locked slide list. It then loads the study's files on the results page and reads
back the Slide QC block that the unit test pins.

**On the results page** the with-and-without view sits right after the scope line. The "Slide QC" block
follows the products' results. It gives the plan's QC section in words, what the reference assessed and
flags, and, per QC product, per slide and then per tile, one row per class and measure: the value, the
bootstrap interval, the Wilson interval and the n ("7 of 8 tiles the QC reference flags for blur").

## 16. Readers against the product on a scored endpoint (#288 E4)

A scored plan can declare readers who scored the same slides (`scoring.readers`: each reader a plan id
and a label such as "Reader 1", never a person's name) and its pre-specified comparison: Lin's CCC or
ICC(A,1) on a continuous scale, weighted kappa (with the scale's weights) on an ordinal one. The field
is left out of a plan that compares no readers, so such a plan hashes as before; changing it after the
lock is an amendment. Each reader's scores come in through the slide import like a product's (role
`reader-output`, the reader's id in place of a product id), read on the plan's scale, with the slide
ids replaced by the slide list's pseudonyms; a declared reader without a file blocks the join.

The results (`src/lib/results/scored.ts` and `scored-readers.ts`, with the E2 and E3 engines, no second
copy) add, after the product's scored results:
- **Primary: the plan's primary endpoint metric at the primary cut-off**, product against the readers,
  as Readers vs AI does it for yes/no reads: the product's sensitivity (or specificity) minus the mean of
  the readers', with the readers' own values and range beside it; the other metric at the cut-off is
  secondary.
- **Secondary: the plan's pre-specified comparison**: the product's CCC, ICC(A,1) or weighted kappa minus
  the readers' mean.
- Each difference is taken on the slides with a reference, the product's score and every reader's, and
  its interval is a patient-cluster bootstrap (single slides when the plan resamples slides) that draws
  the patients once for the product and every reader together, so the correlation between them is kept;
  `tests/exhaustive-bootstrap.test.ts` checks it against E9's exhaustive reference, by patient and by
  slide, for Ki-67 and HER2. No p-value and no verdict: the differences are reported with their
  intervals, as the plan's pre-specified comparison.
- **Each reader against the reference**, on the slides that reader scored, as the product: agreement at
  the primary cut-off, and Bland–Altman, CCC and ICC(A,1), or the confusion table and kappa.
- **Agreement between the readers**, as context, on the slides every reader scored: ICC(A,1) across the
  readers (two-way random, absolute agreement, single measure) with its F-based interval on a continuous
  scale; Fleiss' kappa, unweighted, in Gwet's form (which is Fleiss's when every rating is present), with
  Gwet's linearised interval, on an ordinal one.
- **With slide QC** (section 15): each of the two views (every slide, and without the slides the QC
  reference flags) also carries the product − readers' mean comparisons, from the same engine run on
  that view's slides, as the cell-class results do. The verdict is still read from the plan's primary
  view only.

## 17. Pathology reader study (#376)

Evaluate → Reader study runs a reader study on this device. Each reader reads the same slides
twice: session 1 unaided, session 2 with the AI's read shown, and session 2 opens only after the
washout has passed since that reader finished session 1.

**Design.** A title; the question, either categories with the one counted as positive, or a number on
a scale (minimum, maximum, unit) with an optional cut-off at or above which a read is positive; the
number of readers, who are "Reader 1", "Reader 2" and so on, never named; the washout in days; the
AI's name and version; and the slides, each added by file and kept by its SHA-256 only, listed to
readers as "Case 1", "Case 2". Each slide may carry a reference read (never shown to a reader) and the
AI's read (shown in session 2 only). A design may name the lock hash of a locked analysis plan in
the profile (`planLockSha256`); it is recorded, and the plan and its results are not changed.

**Lock.** The design is hashed (SHA-256 over its canonical JSON, `canonicalV2`, the lock left out)
and locked before the first read. No read is taken before the lock, and the lock hash is shown with
the study; a design that no longer hashes to its lock says so.

**Blinding and order.** Each reader's order in each session is a Fisher–Yates shuffle seeded from
the lock hash, the reader and the session (MD5 of the three, first 32 bits, `mulberry32`): fixed by
the locked design, different between readers and sessions, and not chosen by anyone after the lock.
Cases are read in that order; the reader sees the case's pseudonym and the slide's neutral name.

**Timing.** Each read records when the case was started and when the read was recorded; the time per
case is the difference.

**Results** (`analyseReaderStudy`, `src/lib/pathology/reader-study/analysis.ts`), from the existing
engines:
- Agreement between the readers, per session: Fleiss' kappa (`fleissKappa`, §4) with Gwet's interval,
  on the categories, or on the reads at the cut-off for a numeric scale; ICC(2,1) and ICC(3,1)
  (`intraclassCorrelation`, §4) on a numeric scale, on the cases every reader read.
- Each reader against the reference, per session: sensitivity and specificity with Wilson 95%
  intervals, on the cases the reader read that have a reference.
- Aided minus unaided, per reader who finished both sessions, on the cases read in both: sensitivity
  and specificity with Newcombe's interval for paired proportions (method 10), the median time per
  case, and the mean over the readers.
- Readers against the AI, per session, by Readers vs AI (§4: against the reference when there is
  one, else each reader against the majority of the others), with its interval.
- Reading time per reader and session: reads, median, mean and total.

Until two readers have read a case, agreement is not shown. These are the readers in this study only:
it is not a multi-reader multi-case analysis, and the aided session follows the unaided one for every
reader (no crossover), so a learning effect is not separated from the AI's. Tests:
`tests/pathology.reader-study.test.ts` (kappa, Wilson and Newcombe intervals, ICC and the aided
differences worked out by hand), `e2e/pathology-reader-study.spec.ts`.

## 18. PDF evaluation report (#379)

The results page of a locked study has **PDF report** under the results. The PDF is written on the
device (`buildEvaluationPdf`, `src/lib/report/evaluation-pdf.ts`) and saved like any export; nothing
is sent anywhere. It holds:
- the research-use-only statement under the title and in the footer of every page, with the page
  number;
- each locked version's plan SHA-256 and lock SHA-256 with its lock time, the study's audit chain
  head (record number and hash) and each version's results digest;
- every version on the page, as the page words it (`lib/results/page.ts`): scope, endpoint, the
  verdict headline and detail, the interval note, then every block in the page's order (scored
  endpoints, the region check, readers against the product with the readers' agreement, products,
  vendor pairs, detection, subgroup, case mix, slide QC, cell classes), each number with its
  interval, the other interval and its n, and the 2 × 2 tables;
- the figures added from Pathology › Export › **Add view to PDF report**: the view as shown, as a
  JPEG, with a scale bar (a round length, 1, 2 or 5 × 10^k µm, near a fifth of the figure's width,
  from the slide's µm/px and the view's zoom) and a key to the model's overlay colours. Views are
  kept in memory for the session (at most 8) and can be removed before the report is written.

The PDF is made by a small writer of TAMIAS's own (`src/lib/report/pdf.ts`: PDF 1.4, the standard
Helvetica fonts in WinAnsi encoding, lines, rectangles and JPEG images), not a library: no PDF
library was in the repository, and none is added. Characters WinAnsi lacks are written out (κ as
kappa, ≥ as >=, − as -). Tests: `tests/evaluation-pdf.test.ts` (the cross-reference table, text
escaping and widths, the scale bar, and the report of the locked Ki-67 study with three readers read
back with poppler's pdfinfo and pdftotext: every measure of its results page with its interval, the
hashes, the statement on every page, no banned word), `e2e/evaluation-pdf.spec.ts`.

## Verification

Reference values are hardcoded in the unit tests:

- `tests/paired-t.test.ts`: `scipy.stats.ttest_rel` (t, p, CI), `scipy.stats.t.ppf`,
  `statsmodels.stats.weightstats.ttost_paired`, `statsmodels.stats.multitest.multipletests`
  (SciPy 1.18.1, statsmodels 0.15.0).
- `tests/eval-decision.test.ts`: `scipy.integrate.quad` for Beta(2,5) and kernel-mixture
  S_ν; uniform S_ν against `brierScore / 2`; decision-curve formulas evaluated in NumPy.
- `tests/eval-trace.test.ts`: VOI from exact rational arithmetic (`fractions.Fraction`).
- `tests/cluster-bootstrap.test.ts`: the patient-level bootstrap replayed in NumPy with
  the same mulberry32 stream; `scipy.stats.norm.ppf` for the normal quantile.
- `tests/eval-calibration.test.ts`: `statsmodels` `GLM(Binomial)` slope and offset
  models (estimates and Wald CIs).
- `tests/delong-ci.test.ts`: the DeLong covariance, ΔAUC CI and per-AUC CIs computed in
  NumPy with `scipy.stats.norm.ppf` (AUCs also checked as `mannwhitneyu` U/(m·n)). On the
  60-case fixture: AUC 0.9502 and 0.8801, ΔAUC SE 0.048566, z 1.444128, 95 % CI
  −0.025052 to 0.165324; at 90 % the CI is −0.009748 to 0.150020.
- `tests/example-results.test.ts`, on the bundled examples:
  - segmentation, paired Dice (`scipy.stats.ttest_rel`): means 0.876042 and 0.841292,
    t 8.202012, p 2.79e−8, 95 % CI 0.025986 to 0.043514;
  - classification, DeLong: AUC A 0.936470 (CI 0.885942 to 0.987000), AUC B 0.767514
    (CI 0.659453 to 0.875575), ΔAUC 0.168956 (CI 0.076346 to 0.261566), z 3.575720,
    p 0.000349;
  - classification, per-case Brier: A 0.134049, B 0.204112, Δ −0.070062; paired t on the
    squared errors t −3.806587, p 0.000277 (`ttest_rel`); the bootstrap resamples the 64
    patients (`resampling: 'patient-cluster'`).
- `tests/table-import.test.ts`: CSV, semicolon and TAB files with decimal commas, aliases,
  error messages, and `.xlsx` fixtures written by openpyxl.
- `tests/analysis-by-model.test.ts`: per-model subgroup means with Student-t CIs
  (`scipy.stats.t.ppf`).
- `tests/agreement.test.ts`: Fleiss' kappa 0.2099 on the Wikipedia worked example
  (14 raters, 10 subjects, 5 categories; published 0.210); kappa 0.761169, AC1 0.775444
  (published 0.7754, Gwet 2014) and Krippendorff's alpha 0.743421 nominal and 0.849107
  interval (published .743 and .849) on Krippendorff's (2011) 4-reader, 12-unit example
  with missing values; standard errors and intervals from irrCAC 0.4.4 (categories
  given explicitly: without them irrCAC counts a missing value as a category); alpha on
  the Wikipedia data from the `krippendorff` package 0.9.0; ICC(2,1) 0.2898 and ICC(3,1)
  0.7148 on Shrout & Fleiss (1979) Table 2 (published .29 and .71), with F, p and
  intervals from pingouin 0.7.0.
- `tests/consensus.test.ts`: STAPLE on a synthetic 40 000-voxel case with five readers
  of known sensitivity (0.70 to 0.95) and specificity (0.97 to 0.999) recovers each
  reader's empirical values within 0.003; majority, intersection and union on small
  hand-checked cases; record fingerprints are order-independent; the memory-lean STAPLE
  gives the same mask, estimates and dropped labels as the earlier implementation
  at thresholds 0, 0.3, 0.5 and 0.9.
- `tests/results-engine.test.ts`: the results engine on a 60-exam, 30-patient fixture, against
  `scripts/stats_refs_s2.py`: Wilson from statsmodels `proportion_confint(method='wilson')`, exact
  McNemar from statsmodels `mcnemar(exact=True)` (also b = 30, c = 0 → 1.8626e−9, b = c = 13 → 1),
  mid-p from `scipy.stats.binom`, AUC from `mannwhitneyu`, paired DeLong from a NumPy Heaviside-kernel
  implementation, and every bootstrap bound (proportions, AUC, ΔAUC) from an independent Python port,
  to the last digit.
- `tests/stats-standardise.test.ts` and `tests/casemix-results.test.ts`: the site case-mix
  standardisation. The Mantel-Haenszel risk difference with the Sato variance is pinned to R 4.3.3
  (`scripts/stats_refs_s5.R`): epiR 3.0.3's own `zMHRD.Sato`, the function behind `epi.2by2`'s
  `ARisk.mh.sato`, read from the CRAN source package, and the formula in base R, which agree to 1e-14.
  The engine is checked on the Simpson fixture (`tests/fixtures/casemix`) against
  `scripts/stats_refs_s5.py`: Wilson per site from statsmodels, the standardised values, Wald intervals
  and Mantel-Haenszel difference from the published formulas, and the patient bootstrap from an
  independent Python port, to the last digit.
- `tests/subgroup-results.test.ts`: the pre-specified subgroup on the same fixture, against
  `scripts/stats_refs_s4.py`: Newcombe method 10 from statsmodels
  `confint_proportions_2indep(method='newcomb')`, Wilson per group from statsmodels, and the bootstrap
  of B − A (stratified by group, and across groups when patients are in both) from an independent Python
  port, to the last digit. `tests/stats-proportions.test.ts` also pins `newcombeDiff` to R 4.3.3
  (`scripts/stats_refs_s4.R`: Wilson limits from `prop.test(correct = FALSE)`, checked against
  PropCIs::scoreci, combined by method 10) and to a hand computation.
- `tests/results-format.test.ts`: the results page's wording: Wilson bounds from statsmodels
  `proportion_confint(method='wilson')`, the sample-size line against Buderer (1996) (sensitivity 0.90,
  half-width 0.05 → 139), and the fixed verdict vocabulary.
- `tests/reader-band.test.ts`: the band over shared cases, the paired difference and its
  t interval (`scipy.stats.t.ppf`), and the case above reported as below.
- `tests/detection-metrics.test.ts`: false positives per slide and per 2 mm², finding sensitivity, the
  FROC curve and score (per slide and per area, linear and step readers), Bland-Altman and Lin's CCC on
  22 slides of 12 patients with 0.5 × 0.25 µm pixels, against `scripts/stats_refs_h1.py`: Garwood from
  `scipy.stats.chi2.ppf` (also the pins k = 0, 1, 10, 37: 0–3.6889, 0.0253–5.5716, 4.7954–18.3904,
  26.0514–50.9996), the curve from counts at every threshold and `numpy.interp`, Bland-Altman with
  `scipy.stats.norm.ppf` and `scipy.stats.t.ppf`, Lin's CCC and its Fisher-z interval in NumPy, and every
  bootstrap bound from an independent Python port. Hand-worked: the CAMELYON16-style fixture of
  sprint-patho-eval §4.4 (step score 0.833333, linear 0.875; the duplicate and the ITC hit change
  nothing), ρc = 1 for y = x and 0.8 for y = x + 1, no detections, no reference objects, all false
  positives, and a duplicate matched once.
- `tests/exhaustive-bootstrap.test.ts` (#288 E9): every bootstrap in the app against an exhaustive
  reference (`tests/exhaustive-bootstrap.ts`). On 5 to 7 clusters it lists all C(2n − 1, n) resamples
  with their multinomial weights (Fisher & Hall 1991), which gives the B = ∞ bootstrap distribution
  exactly, so no random number generator has to match. Checked: the patient, stratified and single-unit
  bootstraps of `stats/cluster-bootstrap.ts`; every interval of the results engine (sensitivity,
  specificity, false alarms, AUC, ΔAUC and its p, both failure rules, by patient and by unit); every
  interval of the H1 detection metrics (finding sensitivity, false positives per slide and per mm²,
  FROC score, Bland-Altman bias and limits, Lin's CCC); `bootstrapDiffCI` and `pairedClusterBootstrap`
  (Evaluate's paired comparison); the Readers vs AI interval, percentile and BCa; and the benchmark
  median interval and rank figure. A run with B = 20 000 to 100 000 and a fixed seed must return a value
  of the exact distribution between its limits at p − ε and p + ε, with ε six binomial standard errors
  at p (0.0066 at B = 20 000, p = 2.5 %); where that holds a single value it must be that value.
  Degenerate draws and bootstrap p-values are within 6 standard errors. Quantile rules, pinned on the
  draws: nearest rank, index round(p · (N − 1)) of the sorted finite draws, everywhere except the
  benchmark median interval (floor and ceil of p · (B − 1)) and the rank figure (linear
  interpolation, Hyndman & Fan type 7); all three have the same B = ∞ limit, the smallest value with
  F > p. The Readers vs AI BCa counts a resample equal to the estimate as half below; R's `boot` counts
  it as not below. Pinned to R 4.3.3 (an independent enumeration, and `boot` 1.3-30 with R = 999 999):
  for the mean of 1.3, 2.1, 2.9, 4.6, 6.2 and 9.7, percentile 2.3833 to 6.8667 and BCa 2.5167 to
  7.1667 (`boot`'s tie rule; 2.65 to 7.30 with the half weight); for ΣTP / Σpositives over 6 patients,
  percentile 0.2222 to 0.8571. The Monitor has no bootstrap (its drift tests are permutation tests).
  Since #288 E2 also every interval of a scored endpoint: sensitivity, specificity and overall agreement
  at both Ki-67 cut-offs under both failure rules, and the Bland–Altman bias and limits (log scale), Lin's
  CCC and ICC(A,1), by patient (6 patients, 462 resamples) and by slide (7 slides, 1716 resamples).
- `tests/scored-readers.test.ts` (#288 E4): readers against the product for Ki-67 (CCC and ICC(A,1)
  comparisons) and HER2 (quadratic weighted kappa), on made-up tables of a reference, a product and three
  readers (`tests/fixtures/readers-scored`), against R 4.3.3 by `scripts/stats_refs_e4.R`: each source's
  CCC (epiR 3.0.3's `epi.ccc`, sourced), ICC(A,1) (irr 0.85 `icc`), Bland–Altman bias and SD, weighted and
  unweighted kappa (irr `kappa2`); the product − readers' mean differences; ICC(A,1) across the readers
  (irr `icc`) and Fleiss' kappa (irr `kappam.fleiss`).
- `tests/scoring-region.test.ts` (#288 E6): the region check on made-up annotations
  (`tests/fixtures/pathology-ki67-region`), by hand: a point on an edge or a vertex is inside, a point in a
  hole is outside at its distance from the hole, a MultiPolygon is one region, distances scale by the µm
  per pixel along x and y (0.25 µm/px: 500 px is 125 µm), and the default and stated rules.
  `tests/results-worker.test.ts` checks the worker gives the page's results to the byte.
- `tests/scored-ordinal.test.ts` (#288 E3): agreement at the cut-offs, the confusion table and kappa for
  HER2 (quadratic weights) and Grade Groups (linear), on made-up tables of grades
  (`tests/fixtures/ordinal-agreement`), against R 4.3.3 by `scripts/stats_refs_e3.R`: kappa unweighted
  and with linear ("equal") and quadratic ("squared") weights from irr 0.85 `kappa2`, checked against
  psych 2.6.9 `cohen.kappa` (its R/kappa.R sourced, as psych needs mnormt and nlme, which would not
  build here), whose `var.kappa` and `var.weighted` pin the asymptotic SE; Wilson from `prop.test`.
  `tests/exhaustive-bootstrap.test.ts` checks every ordinal bootstrap interval (both cut-offs, both
  failure rules, exact agreement and both kappas, by patient and by slide) against E9's reference.
- `tests/scored-continuous.test.ts` (#288 E2): agreement at the cut-offs and on the continuous scale for
  Ki-67, the H-score and PD-L1 TPS (made-up tables of scores, `tests/fixtures/continuous-agreement`),
  against R 4.3.3 by `scripts/stats_refs_e2.R`: Bland–Altman bias and limits from base R (checked against
  BlandAltmanLeh 0.3.1), their Student-t and Bland & Altman (1999) intervals by hand in base R
  (BlandAltmanLeh's own limit intervals use the older SD·√(3/n) approximation); Lin's CCC and its Fisher-z
  interval from epiR 3.0.3's `epi.ccc` (its R/epi.ccc.R sourced, as epiR needs sf, which would not
  install); ICC(A,1) and its F interval from irr 0.85 `icc(model = "twoway", type = "agreement",
  unit = "single")`; Wilson from `prop.test(correct = FALSE)`. What depends on the app's normal quantile
  agrees to about 1e-9, as with SciPy. `tests/detection-metrics.test.ts` pins H1's whole results digest
  in four plans, computed before its count agreement moved onto the shared engine.
- `tests/predictive-values.test.ts` (#288 E10): PPV and NPV at a declared prevalence, against R 4.3.3 by
  `scripts/stats_refs_e10.R` (bdpv 1.4, jsonlite 2.1.0): the point values from Bayes' theorem in base R,
  the logit and adjusted logit intervals of Mercaldo, Lau & Zhou (2007) from bdpv's `BDtest` (two-sided),
  checked in the script against the paper's formulas by hand to 1e-12, and the study's own PPV and NPV
  with Wilson from `prop.test(correct = FALSE)`. The tables: the results engine's fixture (Product A at
  0.5 and Product B at 0.4), the Ki-67 table at 5% and 30% and the HER2 table of
  `tests/fixtures/ordinal-agreement` at 1+ and 3+ (an ordinal scale), both failure rules, and hand-made tables
  with a count of 0, at prevalences 0.5%, 8% and 25% (one at 90%). DTComPair would not install (its
  dependency gee needs gfortran) and is not needed: bdpv implements the paper. The bootstrap intervals of
  the study's PPV and NPV and of every declared value, yes/no, continuous and ordinal, by patient and by unit, are
  checked against the exhaustive reference in `tests/exhaustive-bootstrap.test.ts`, and the results
  worker gives the page's digest (`tests/results-worker.test.ts`).
- `tests/slide-qc.test.ts` and `tests/pathology.slide-qc.test.ts` (#288 E7): slide-QC flags, on a small
  case and on the blur test of the example slide, both worked by hand. Wilson is checked against R 4.3.3
  by `scripts/stats_refs_e7.R` (base R `prop.test(correct = FALSE)`, at 95% and 90%), within 5e-9
  as the app's normal quantile allows. `tests/exhaustive-bootstrap.test.ts` checks every QC bootstrap
  interval (any flag, blur and fold; sensitivity, specificity and PPV) against E9's exhaustive
  reference: per tile clustered by slide (7 slides, 1716 resamples), and per slide by patient (5
  patients, 126) and by slide (7 slides, 1716). The results worker gives the page's digest
  (`tests/results-worker.test.ts`).

- `tests/cell-classes.test.ts` (#288 E5): cell classes on a made-up fixture of 7 slides of 5 patients
  (`tests/fixtures/cell-classes`, written by `scripts/make_fixture_e5.py`) whose matching is known by
  construction, against R 4.3.3 by `scripts/stats_refs_e5.R`, which reads only the counts the
  construction gives (irr 0.85, BlandAltmanLeh 0.3.1, jsonlite 2.1.0, epiR 3.0.3's R/epi.ccc.R sourced,
  as epiR needs sf, which would not install): per-class sensitivity and PPV and class agreement with
  Wilson from `prop.test(correct = FALSE)`, false positives per mm² with the per-slide median and
  Garwood from `qchisq`, class-blind and same-class, both failure rules; the index agreement as for E2
  (Bland–Altman in base R checked against BlandAltmanLeh, `epi.ccc`, `irr::icc`). Wilson and the limits
  depend on the app's normal quantile and agree to about 1e-10 and 1e-8. Hand-worked: a positive cell on
  a negative reference cell (class-blind a match with a class error, same-class a miss and a false
  positive), same-class matching passing over a nearer cell of another class, excluded cells left out
  of the index, slides with no index counted by reason, a duplicate counted in the index and not in PPV,
  areas to ignore, and refused classes. A plan without cell classes hashes as on the base branch. The
  bootstrap intervals (per class, class agreement and the index agreement, both failure rules, by
  patient and by slide) are checked against the exhaustive reference in
  `tests/exhaustive-bootstrap.test.ts`, the results worker gives the page's digest
  (`tests/results-worker.test.ts`), and `tests/pathology.slide-cells.test.ts` pins the import and the
  page model of the e2e study. With a slide-QC section, each QC view's class results are checked against
  the engine run on that view's slides, to the byte.

## References

- Lakens, D. (2013). Calculating and reporting effect sizes to facilitate cumulative science. *Frontiers in Psychology* 4:863.
- Schuirmann, D. J. (1987). A comparison of the two one-sided tests procedure and the power approach for assessing the equivalence of average bioavailability. *J Pharmacokinet Biopharm* 15, 657–680.
- Holm, S. (1979). A simple sequentially rejective multiple test procedure. *Scand J Stat* 6, 65–70.
- Benjamini, Y. & Hochberg, Y. (1995). Controlling the false discovery rate. *JRSS B* 57, 289–300.
- Mercaldo, N. D., Lau, K. F. & Zhou, X. H. (2007). Confidence intervals for predictive values with an emphasis to case–control designs. *Stat Med* 26, 2170–2183.
- Schervish, M. J. (1989). A general method for comparing probability assessors. *Ann Stat* 17, 1856–1879.
- Gneiting, T. & Ranjan, R. (2011). Comparing density forecasts using threshold- and quantile-weighted scoring rules. *J Bus Econ Stat* 29, 411–422.
- Cox, D. R. (1958). Two further applications of a model for binary regression. *Biometrika* 45, 562–565.
- Van Calster, B. et al. (2016). A calibration hierarchy for risk models was defined: from utopia to empirical data. *J Clin Epidemiol* 74, 167–176.
- Davison, A. C. & Hinkley, D. V. (1997). *Bootstrap Methods and their Application*, §3.8 (hierarchical data). Cambridge University Press.
- Vickers, A. J. & Elkin, E. B. (2006). Decision curve analysis. *Med Decis Making* 26, 565–574.
- Pauker, S. G. & Kassirer, J. P. (1980). The threshold approach to clinical decision making. *NEJM* 302, 1109–1117.
- Rohrbach, A., Hendricks, L. A., Burns, K., Darrell, T. & Saenko, K. (2018). Object hallucination in image captioning. *EMNLP 2018*, 4035–4045.
- Li, Y., Du, Y., Zhou, K., Wang, J., Zhao, W. X. & Wen, J.-R. (2023). Evaluating object hallucination in large vision-language models. *EMNLP 2023*, 292–305.
- Hassoon, A. & Dredze, M. Mechanism-aware adaptation of clinical-diagnostic agents (poster, Johns Hopkins University).
- Buderer, N. M. F. (1996). Statistical methodology: I. Incorporating the prevalence of disease into the sample size calculation for sensitivity and specificity. *Acad Emerg Med* 3, 895–900.
- Fleiss, J. L. (1971). Measuring nominal scale agreement among many raters. *Psychol Bull* 76, 378–382.
- Gwet, K. L. (2008). Computing inter-rater reliability and its variance in the presence of high agreement. *Br J Math Stat Psychol* 61, 29–48.
- Gwet, K. L. (2014). *Handbook of Inter-Rater Reliability*, 4th ed. Advanced Analytics.
- Krippendorff, K. (2004). *Content Analysis: An Introduction to Its Methodology*, 2nd ed., ch. 11. Sage.
- Krippendorff, K. (2011). Computing Krippendorff's alpha-reliability. Annenberg School for Communication, University of Pennsylvania.
- Shrout, P. E. & Fleiss, J. L. (1979). Intraclass correlations: uses in assessing rater reliability. *Psychol Bull* 86, 420–428.
- McGraw, K. O. & Wong, S. P. (1996). Forming inferences about some intraclass correlation coefficients. *Psychol Methods* 1, 30–46.
- Warfield, S. K., Zou, K. H. & Wells, W. M. (2004). Simultaneous truth and performance level estimation (STAPLE). *IEEE Trans Med Imaging* 23, 903–921.
- Garwood, F. (1936). Fiducial limits for the Poisson distribution. *Biometrika* 28, 437–442.
- Bland, J. M. & Altman, D. G. (1999). Measuring agreement in method comparison studies. *Stat Methods Med Res* 8, 135–160.
- Lin, L. I. (1989). A concordance correlation coefficient to evaluate reproducibility. *Biometrics* 45, 255–268; correction (2000) *Biometrics* 56, 324–325.
- Ehteshami Bejnordi, B. et al. (2017). Diagnostic assessment of deep learning algorithms for detection of lymph node metastases in women with breast cancer. *JAMA* 318, 2199–2210.
- Newcombe, R. G. (1998). Interval estimation for the difference between independent proportions: comparison of eleven methods. *Stat Med* 17, 873–890.
- Sato, T. (1989). On the variance estimator for the Mantel-Haenszel risk difference. *Biometrics* 45, 1323–1324.
