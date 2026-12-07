# Evaluation methods

How TAMIAS compares models on the same cases, scores probabilities by the decisions
they drive, and grades a diagnostic agent or vision-language model step by step. All
of it runs on the device; nothing is uploaded.

| Question | Method | Code | UI |
|---|---|---|---|
| Is model A better than model B on these cases, and by how much? | Paired t-test on per-case differences | `src/lib/stats/paired-t.ts` | Benchmark → Paired model comparison |
| Which of several models is best, with multiple testing handled? | Paired t leaderboard, Holm or Benjamini–Hochberg | `pairedLeaderboard` | same |
| Are A and B interchangeable within a margin? Is a new model not worse? | TOST equivalence, non-inferiority | `tostPaired`, `nonInferiorityPaired` | same (equivalence margin) |
| Results come from cross-validation folds, not independent cases | Corrected resampled / k-fold t | `src/lib/stats/corrected-tests.ts` | Statistical comparison ([STATS.md](benchmark/STATS.md)) |
| Do the probabilities lead to good decisions at the thresholds we act on? | Threshold-weighted score S_ν, decision curves | `src/lib/eval/decision.ts` | Paired model comparison → Decision-aware scoring |
| Where in its reasoning does a diagnostic agent fail, and what is the cheapest fix? | Step-level trace scoring | `src/lib/eval/trace.ts`, `trace-schema.ts` | Benchmark → Diagnostic reasoning traces |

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
it means the same thing in both modes. Lower-is-better metrics sort ascending.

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

`compareThresholdWeightedScores` returns both models' mean S_ν, the mean paired
difference with a seeded percentile bootstrap CI (reusing `bootstrapDiffCI`), and a
paired t on the per-case score differences.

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

Tolerance defaults to 0.02 on the probability scale. `L_C` = issues / checks applied.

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
diagnosis), `lucky-hit` (the confirmed diagnosis reached unreasonably or with coherence
issues), `unreasonable-miss`.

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

"Repairs" means loss ≤ tolerance, or loss cut to at most `improvementRatio` (default
0.5) of the baseline loss. The ladder is run again on traces with `upstream: "oracle"`
(correct upstream inputs). A failing step that is acceptable once its inputs are
correct has an **inherited** error, so the fix belongs upstream; one that still fails
has its **own** error. The **fix map** counts verdicts by step type × verdict across
cases, which shows which kind of step is limiting the system and what it would take to
fix it.

### `tamias.trace.v1` schema

A file holds one trace, an array of traces, or `{ "schema": "tamias.trace.v1", "traces": [...] }`.
Unknown fields are rejected with the JSON path of the offending field.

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
| `output` | string \| number \| string[] | must match the region kind; for acquisitions with options, an option id or `stop` |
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

## Verification

Reference values are hardcoded in the unit tests:

- `tests/paired-t.test.ts`: `scipy.stats.ttest_rel` (t, p, CI), `scipy.stats.t.ppf`,
  `statsmodels.stats.weightstats.ttost_paired`, `statsmodels.stats.multitest.multipletests`
  (SciPy 1.18.1, statsmodels 0.15.0).
- `tests/eval-decision.test.ts`: `scipy.integrate.quad` for Beta(2,5) and kernel-mixture
  S_ν; uniform S_ν against `brierScore / 2`; decision-curve formulas evaluated in NumPy.
- `tests/eval-trace.test.ts`: VOI from exact rational arithmetic (`fractions.Fraction`).

## References

- Lakens, D. (2013). Calculating and reporting effect sizes to facilitate cumulative science. *Frontiers in Psychology* 4:863.
- Schuirmann, D. J. (1987). A comparison of the two one-sided tests procedure and the power approach for assessing the equivalence of average bioavailability. *J Pharmacokinet Biopharm* 15, 657–680.
- Holm, S. (1979). A simple sequentially rejective multiple test procedure. *Scand J Stat* 6, 65–70.
- Benjamini, Y. & Hochberg, Y. (1995). Controlling the false discovery rate. *JRSS B* 57, 289–300.
- Schervish, M. J. (1989). A general method for comparing probability assessors. *Ann Stat* 17, 1856–1879.
- Gneiting, T. & Ranjan, R. (2011). Comparing density forecasts using threshold- and quantile-weighted scoring rules. *J Bus Econ Stat* 29, 411–422.
- Vickers, A. J. & Elkin, E. B. (2006). Decision curve analysis. *Med Decis Making* 26, 565–574.
- Pauker, S. G. & Kassirer, J. P. (1980). The threshold approach to clinical decision making. *NEJM* 302, 1109–1117.
- Hassoon, A. & Dredze, M. Mechanism-aware adaptation of clinical-diagnostic agents (poster, Johns Hopkins University).
