/**
 * Bridge from stored benchmark records to the paired comparisons in ../stats/paired-t
 * and ./decision.
 *
 *  - Per-model, per-case metric maps. One value per (model, case): the mean of the
 *    metric over the record's labels. If any label has no finite value (for example
 *    HD95 when a structure was missed entirely) the case value is NaN, so the
 *    comparison reports it as a missing value rather than averaging it away. A later
 *    record for the same model and case replaces an earlier one (re-runs supersede).
 *  - Patient ids per case, for the patient-level bootstrap.
 *  - Stored classification runs (one record = one model on a dataset, with per-case
 *    label and score) and their pairing by case id.
 *  - Foundation-model records (src/lib/foundation/eval/records.ts): every stored
 *    (evaluation kind, metric) pair, such as CHAIR's per-image CHAIRi or POPE's per-image
 *    accuracy, is offered as a per-case metric under the key "fm:<kind>:<metric>", with
 *    the direction the records carry.
 */

import { count, formatP } from '../ui/format';
import { classificationMetrics } from '../metrics/classification';
import type { BenchmarkRecord, ClassificationCase } from '../benchmark/types';
import { deLongTest, type DeLongResult } from '../stats/roc-compare';
import { alignByCase, pairedTTest, type PairedTResult } from '../stats/paired-t';
import { bootstrapDiffCI, fewClustersNote, pairedClusterBootstrap } from '../stats/paired-tests';

type BuiltinMetric = 'dice' | 'iou' | 'hd95' | 'assd' | 'auroc' | 'brier';
/** A built-in metric, or a stored foundation-model metric "fm:<kind>:<metric>". */
export type CompareMetric = BuiltinMetric | `fm:${string}`;

/** Whether `m` is a built-in metric rather than a foundation-model "fm:…" key. */
export function isBuiltinMetric(m: CompareMetric): m is BuiltinMetric {
  return !m.startsWith('fm:');
}

export interface CompareMetricInfo {
  key: CompareMetric;
  label: string;
  higherIsBetter: boolean;
  task: 'segmentation' | 'classification' | 'foundation';
  /**
   * Whether the metric has one value per case. AUROC does not: it is one value
   * per run, so a paired per-case test cannot use it (DeLong compares the runs).
   */
  perCase: boolean;
}

const COMPARE_METRICS: readonly CompareMetricInfo[] = [
  { key: 'dice', label: 'Dice', higherIsBetter: true, task: 'segmentation', perCase: true },
  { key: 'iou', label: 'IoU', higherIsBetter: true, task: 'segmentation', perCase: true },
  { key: 'hd95', label: 'HD95 (mm)', higherIsBetter: false, task: 'segmentation', perCase: true },
  { key: 'assd', label: 'ASSD (mm)', higherIsBetter: false, task: 'segmentation', perCase: true },
  { key: 'auroc', label: 'AUROC', higherIsBetter: true, task: 'classification', perCase: false },
  { key: 'brier', label: 'Brier score (per case)', higherIsBetter: false, task: 'classification', perCase: true },
];

const FOUNDATION_KIND_LABEL: Record<string, string> = {
  knn: 'kNN',
  'linear-probe': 'Linear probe',
  retrieval: 'Retrieval',
  'closed-vqa': 'Closed VQA',
  'open-vqa': 'Open VQA',
  chair: 'CHAIR',
  pope: 'POPE',
  'latent-prediction': 'Latent prediction',
};

function foundationKey(kind: string, metric: string): CompareMetric {
  return `fm:${kind}:${metric}`;
}

function parseFoundationKey(m: CompareMetric): { kind: string; metric: string } | null {
  if (!m.startsWith('fm:')) return null;
  const rest = m.slice(3);
  const i = rest.indexOf(':');
  return i < 0 ? null : { kind: rest.slice(0, i), metric: rest.slice(i + 1) };
}

/** Per-case foundation-model metrics present in the records, in first-seen order. */
function foundationMetrics(records: readonly BenchmarkRecord[]): CompareMetricInfo[] {
  const out = new Map<string, CompareMetricInfo>();
  for (const r of records) {
    const f = r.foundation;
    if (!f || typeof f.value !== 'number') continue;
    const key = foundationKey(f.kind, f.metric);
    if (out.has(key)) continue;
    out.set(key, {
      key,
      label: `${FOUNDATION_KIND_LABEL[f.kind] ?? f.kind} · ${f.metric}`,
      higherIsBetter: f.higherIsBetter,
      task: 'foundation',
      perCase: true,
    });
  }
  return [...out.values()];
}

/** Display name of a metric key. */
function compareMetricLabel(m: CompareMetric, records: readonly BenchmarkRecord[] = []): string {
  const fk = parseFoundationKey(m);
  if (fk) return foundationMetrics(records).find((x) => x.key === m)?.label ?? `${FOUNDATION_KIND_LABEL[fk.kind] ?? fk.kind} · ${fk.metric}`;
  return COMPARE_METRICS.find((x) => x.key === m)?.label ?? m;
}

function hasSegmentation(records: readonly BenchmarkRecord[]): boolean {
  return records.some((r) => r.task === 'segmentation' && (r.segmentation?.length ?? 0) > 0);
}
function hasClassification(records: readonly BenchmarkRecord[]): boolean {
  return records.some((r) => r.task === 'classification' && (r.classification || r.classificationCases?.length));
}

/**
 * Metrics that make sense for the records present: segmentation metrics when
 * there are segmentation runs, AUROC and per-case Brier when there are
 * classification runs (both when mixed; all when there are none yet).
 */
export function compareMetricsFor(records: readonly BenchmarkRecord[]): CompareMetricInfo[] {
  const seg = hasSegmentation(records);
  const cls = hasClassification(records);
  const fm = foundationMetrics(records);
  if (!seg && !cls) return fm.length > 0 ? fm : [...COMPARE_METRICS];
  return [...COMPARE_METRICS.filter((m) => (m.task === 'segmentation' ? seg : cls)), ...fm];
}

/**
 * The metric a comparison should start on: Dice when any segmentation run is
 * present (or nothing is), AUROC for classification-only records (compared with
 * DeLong). With `perCase`, classification-only records start on the per-case
 * Brier score, the metric a paired per-case test can use.
 */
export function defaultCompareMetric(records: readonly BenchmarkRecord[], opts: { perCase?: boolean } = {}): CompareMetric {
  const first = compareMetricsFor(records)[0]!.key;
  // A per-case paired test needs a per-case value: for classification that is the Brier score.
  return opts.perCase && first === 'auroc' ? 'brier' : first;
}

/** The model id the comparison uses: "name@version". */
export function recordModelKey(r: BenchmarkRecord): string {
  return `${r.model.name}@${r.model.version}`;
}

/**
 * Per-record metric value (label-averaged for segmentation). undefined when the record
 * has no such metric at all; NaN when some label's value is missing.
 */
export function recordMetric(r: BenchmarkRecord, m: CompareMetric): number | undefined {
  const fk = parseFoundationKey(m);
  if (fk) {
    const f = r.foundation;
    return f && f.kind === fk.kind && f.metric === fk.metric && typeof f.value === 'number' ? f.value : undefined;
  }
  if (m === 'brier') {
    const v = r.classification?.brier;
    return v !== undefined && Number.isFinite(v) ? v : undefined;
  }
  if (m === 'auroc') {
    const v = r.classification?.auroc;
    return v !== undefined && Number.isFinite(v) ? v : undefined;
  }
  const seg = r.segmentation;
  if (!seg || seg.length === 0) return undefined;
  const vals = seg.map((s) => (m === 'dice' ? s.dice : m === 'iou' ? s.iou : m === 'hd95' ? s.hd95Mm : s.assdMm));
  if (vals.some((v) => !Number.isFinite(v))) return NaN;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/** How cases are keyed for pairing and counting: see {@link casePairing}. */
export interface CasePairing {
  (r: BenchmarkRecord, caseId: string): string;
  /** Case ids kept apart by file (empty when none are). */
  readonly apart: ReadonlySet<string>;
  /** The files those cases are in, sorted (shown on the page, never stored). */
  readonly files: readonly string[];
}

/**
 * The key a case is paired by. Usually its id, so model A from one file and
 * model B from another pair on the cases they share. When two or more files
 * each hold that case id for two or more models (siteA.csv and siteB.csv,
 * both case001 to case024), the cases are different and the key is
 * "<case id> · <file>", so each file's cases pair within that file and none
 * replaces another. Counts of cases use the same key.
 */
export function casePairing(records: readonly BenchmarkRecord[]): CasePairing {
  // case id → dataset → models with that case there.
  const where = new Map<string, Map<string, Set<string>>>();
  for (const r of records) {
    const model = recordModelKey(r);
    for (const id of caseIdsOf(r)) {
      let byDataset = where.get(id);
      if (!byDataset) where.set(id, (byDataset = new Map()));
      let models = byDataset.get(r.datasetName);
      if (!models) byDataset.set(r.datasetName, (models = new Set()));
      models.add(model);
    }
  }
  const apart = new Set<string>();
  const files = new Set<string>();
  for (const [id, byDataset] of where) {
    let paired = 0;
    for (const models of byDataset.values()) if (models.size >= 2) paired++;
    if (paired < 2) continue;
    apart.add(id);
    for (const name of byDataset.keys()) files.add(name);
  }
  const key = (r: BenchmarkRecord, caseId: string) => (apart.has(caseId) ? `${caseId} · ${r.datasetName}` : caseId);
  return Object.assign(key, { apart, files: [...files].sort() });
}

/** The case ids a record holds: its case, or a classification run's cases. */
export function caseIdsOf(r: BenchmarkRecord): string[] {
  return r.classificationCases?.length ? r.classificationCases.map((c) => c.caseId) : [r.case.caseId];
}

/** How many cases the records cover, counted by the pairing key (so siteA's and siteB's case001 are two). */
export function caseCount(records: readonly BenchmarkRecord[], keyOf: CasePairing = casePairing(records)): number {
  const keys = new Set<string>();
  for (const r of records) for (const id of caseIdsOf(r)) keys.add(keyOf(r, id));
  return keys.size;
}

/**
 * model key → (case key → metric value), in record order; the case key is the
 * case id, or "<case id> · <file>" for files that share case ids (casePairing). Models with no finite value
 * for this metric (e.g. HD95 was never computed or imported) are left out. For
 * 'brier', stored classification runs contribute one value per case,
 * (score − label)²; for 'auroc' each run contributes one value (its AUROC).
 */
export function metricMapsByModel(
  records: readonly BenchmarkRecord[],
  metric: CompareMetric,
): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  const keyOf = casePairing(records);
  for (const r of records) {
    if (metric === 'brier' && r.classificationCases?.length) {
      // Per-case squared error: the paired unit is the case, not the run.
      const k = recordModelKey(r);
      if (!out.has(k)) out.set(k, new Map());
      for (const c of r.classificationCases) out.get(k)!.set(keyOf(r, c.caseId), (c.score - c.label) ** 2);
      continue;
    }
    const v = recordMetric(r, metric);
    if (v === undefined) continue;
    const k = recordModelKey(r);
    if (!out.has(k)) out.set(k, new Map());
    out.get(k)!.set(keyOf(r, r.case.caseId), v);
  }
  for (const [k, m] of out) if (![...m.values()].some(Number.isFinite)) out.delete(k);
  return out;
}

/**
 * Lookup case key (as metricMapsByModel keys it) → patient (cluster) id, from
 * the records that carry one. When cases are kept apart by file, patients are
 * too: siteA's P001 and siteB's P001 are "P001 · siteA.csv" and
 * "P001 · siteB.csv", two clusters.
 */
export function patientOfCase(records: readonly BenchmarkRecord[]): (caseId: string) => string | undefined {
  const m = new Map<string, string>();
  const keyOf = casePairing(records);
  const patient = (r: BenchmarkRecord, id: string) => (keyOf.apart.size > 0 ? `${id} · ${r.datasetName}` : id);
  for (const r of records) {
    if (r.case.patientId) m.set(keyOf(r, r.case.caseId), patient(r, r.case.patientId));
    for (const c of r.classificationCases ?? []) if (c.patientId) m.set(keyOf(r, c.caseId), patient(r, c.patientId));
  }
  return (caseId) => m.get(caseId);
}

// --- Stored classification runs -----------------------------------------------

export interface ClassificationRunInput {
  profileId: string;
  appVersion: string;
  modelName: string;
  /** Default "run". */
  modelVersion?: string;
  datasetName: string;
  cases: ClassificationCase[];
  /** Decision threshold for the threshold metrics (default 0.5). */
  threshold?: number;
  id: string;
  createdAt: string;
}

/** One classification record: aggregate metrics plus the per-case labels and scores. */
export function classificationRunRecord(input: ClassificationRunInput): BenchmarkRecord {
  if (input.cases.length === 0) throw new Error('A classification run needs at least one case.');
  const ids = new Set<string>();
  for (const c of input.cases) {
    if (ids.has(c.caseId)) throw new Error(`Case ${c.caseId} appears twice in this run.`);
    ids.add(c.caseId);
  }
  const labels = input.cases.map((c) => c.label);
  const scores = input.cases.map((c) => c.score);
  return {
    schema: 'tamias.benchmark.v1',
    id: input.id,
    profileId: input.profileId,
    datasetName: input.datasetName,
    task: 'classification',
    model: { name: input.modelName, version: input.modelVersion ?? 'run', sha256: '' },
    case: { caseId: input.datasetName, imageName: input.datasetName },
    runtime: { provider: 'imported', inferMs: NaN, totalMs: NaN },
    classification: classificationMetrics(labels, scores, input.threshold ?? 0.5),
    classificationCases: input.cases.map((c) => ({ ...c })),
    createdAt: input.createdAt,
    appVersion: input.appVersion,
  };
}

/** Model keys of stored runs that carry per-case scores. */
export function classificationRunModels(records: readonly BenchmarkRecord[]): string[] {
  return [...new Set(records.filter((r) => r.classificationCases?.length).map(recordModelKey))].sort();
}

export interface PairedClassification {
  caseIds: string[];
  labels: number[];
  scoresA: number[];
  scoresB: number[];
  /**
   * Patient id per paired case, when at least one paired case has one; a case without
   * an id gets a unique id of its own (it counts as its own patient).
   */
  patients?: string[];
  onlyA: string[];
  onlyB: string[];
}

function casesOf(records: readonly BenchmarkRecord[], model: string): Map<string, ClassificationCase> {
  const out = new Map<string, ClassificationCase>();
  for (const r of records) {
    if (recordModelKey(r) !== model || !r.classificationCases) continue;
    for (const c of r.classificationCases) out.set(c.caseId, c);
  }
  if (out.size === 0) throw new Error(`Model ${model} has no per-case scores stored.`);
  return out;
}

/** Pair the per-case scores of two stored classification runs by case id. */
export function pairClassificationRuns(
  records: readonly BenchmarkRecord[],
  modelA: string,
  modelB: string,
): PairedClassification {
  const a = casesOf(records, modelA);
  const b = casesOf(records, modelB);
  const out: PairedClassification = { caseIds: [], labels: [], scoresA: [], scoresB: [], onlyA: [], onlyB: [] };
  const patients: (string | undefined)[] = [];
  for (const [id, ca] of a) {
    const cb = b.get(id);
    if (!cb) {
      out.onlyA.push(id);
      continue;
    }
    if (ca.label !== cb.label) {
      throw new Error(`Case ${id} has label ${ca.label} in ${modelA} but ${cb.label} in ${modelB}.`);
    }
    out.caseIds.push(id);
    out.labels.push(ca.label);
    out.scoresA.push(ca.score);
    out.scoresB.push(cb.score);
    patients.push(ca.patientId ?? cb.patientId);
  }
  for (const id of b.keys()) if (!a.has(id)) out.onlyB.push(id);
  // Cases without a patient id count as their own patient (docs/EVALUATION.md).
  if (patients.some((p) => p !== undefined)) {
    out.patients = patients.map((p, i) => p ?? `${OWN_UNIT}${out.caseIds[i]}`);
  }
  return out;
}

/** Prefix for the cluster id of a case without a patient id (cannot collide with a typed id). */
const OWN_UNIT = '\u0000case:';

// --- Pairing per metric, with the unit stated ----------------------------------

export interface PairedMetricValues {
  metric: CompareMetric;
  caseIds: string[];
  a: number[];
  b: number[];
  /** Number of paired units. */
  n: number;
  /**
   * What one pair is: a case, or a whole run (AUROC from stored classification runs,
   * whose cases are compared with DeLong by {@link compareClassificationRuns}).
   */
  unit: 'case' | 'run';
  onlyA: string[];
  onlyB: string[];
  nonFinite: string[];
}

/** Paired values of one metric for two models, with the number and kind of units. */
export function pairedMetricValues(
  records: readonly BenchmarkRecord[],
  modelA: string,
  modelB: string,
  metric: CompareMetric,
): PairedMetricValues {
  const maps = metricMapsByModel(records, metric);
  const al = alignByCase(maps.get(modelA) ?? new Map(), maps.get(modelB) ?? new Map());
  const perRun =
    metric === 'auroc' &&
    records.some((r) => recordModelKey(r) === modelA && r.task === 'classification' && r.classificationCases?.length);
  return {
    metric,
    caseIds: al.caseIds,
    a: al.a,
    b: al.b,
    n: al.caseIds.length,
    unit: perRun ? 'run' : 'case',
    onlyA: al.onlyA,
    onlyB: al.onlyB,
    nonFinite: al.nonFinite,
  };
}

// --- Full comparison of two stored classification runs --------------------------

export interface BrierComparison {
  test: 'Paired per-case Brier score (bootstrap CI, paired t)';
  /** Mean Brier score of A and B (lower is better). */
  scoreA: number;
  scoreB: number;
  /** mean(Brier_A − Brier_B): negative means A is better. */
  meanDiff: number;
  /** Bootstrap percentile CI at 1 − α (patient-level when `resampling` says so). */
  ciLow: number;
  ciHigh: number;
  bootstrapP: number;
  resampling: 'patient-cluster' | 'case';
  /** Units resampled (patients or cases). */
  clusters: number;
  /** Paired t on the per-case squared errors, for reference. */
  t: PairedTResult;
}

export interface ClassificationRunComparison {
  modelA: string;
  modelB: string;
  /** Paired cases (both runs scored them). */
  n: number;
  nPos: number;
  nNeg: number;
  onlyA: string[];
  onlyB: string[];
  /** Distinct patients among the paired cases (a case without an id counts once); undefined when no ids. */
  patients?: number;
  /** Resampling used for the bootstrap CI. */
  resampling: 'patient-cluster' | 'case';
  /** ΔAUC (A − B) with the DeLong CI, plus each AUC with its CI. */
  auc: DeLongResult;
  brier: BrierComparison;
  /** Plain-language caveats to show next to the numbers. */
  notes: string[];
}

/**
 * Compare two stored classification runs on their shared cases: DeLong for the
 * AUROC difference (with its CI), and the paired per-case Brier score with a
 * bootstrap CI. When patient ids are stored and some patient has several cases,
 * the Brier CI resamples patients (cluster bootstrap); `resampling` says which.
 */
export function compareClassificationRuns(
  records: readonly BenchmarkRecord[],
  modelA: string,
  modelB: string,
  opts: { alpha?: number; samples?: number; seed?: number } = {},
): ClassificationRunComparison {
  const alpha = opts.alpha ?? 0.05;
  const p = pairClassificationRuns(records, modelA, modelB);
  if (p.caseIds.length < 2) throw new Error(`Only ${p.caseIds.length} case(s) are scored by both runs; need at least 2.`);
  const auc = deLongTest(p.labels, p.scoresA, p.scoresB, alpha);
  const sqA = p.labels.map((y, i) => (p.scoresA[i]! - y) ** 2);
  const sqB = p.labels.map((y, i) => (p.scoresB[i]! - y) ** 2);
  const d = sqA.map((v, i) => v - sqB[i]!);
  const nUnits = p.patients ? new Set(p.patients).size : p.caseIds.length;
  const grouped = p.patients !== undefined && nUnits < p.caseIds.length;
  const bo = { samples: opts.samples ?? 2000, seed: opts.seed ?? 20240501 };
  const boot = grouped ? pairedClusterBootstrap(d, p.patients!, alpha, bo) : bootstrapDiffCI(d, alpha, bo);
  const mean = (x: number[]) => x.reduce((s, v) => s + v, 0) / x.length;
  const notes: string[] = [];
  if (!p.patients) {
    notes.push('No patient ids are stored with these runs, so every case is treated as an independent unit (case bootstrap).');
  } else if (grouped) {
    notes.push(
      `${p.caseIds.length} cases come from ${nUnits} patients: the Brier CI resamples patients. DeLong treats cases as independent, so its CI may be too narrow when patients contribute several cases.`,
    );
    const few = fewClustersNote(nUnits);
    if (few) notes.push(few);
  }
  if (p.onlyA.length + p.onlyB.length > 0) {
    notes.push(`Left out ${p.onlyA.length} case(s) only in ${modelA} and ${p.onlyB.length} only in ${modelB}.`);
  }
  const resampling = grouped ? 'patient-cluster' : 'case';
  return {
    modelA,
    modelB,
    n: p.caseIds.length,
    nPos: auc.nPos,
    nNeg: auc.nNeg,
    onlyA: p.onlyA,
    onlyB: p.onlyB,
    ...(p.patients ? { patients: nUnits } : {}),
    resampling,
    auc,
    brier: {
      test: 'Paired per-case Brier score (bootstrap CI, paired t)',
      scoreA: mean(sqA),
      scoreB: mean(sqB),
      meanDiff: boot.meanDiff,
      ciLow: boot.ciLow,
      ciHigh: boot.ciHigh,
      bootstrapP: boot.pValue,
      resampling,
      clusters: grouped ? nUnits : p.caseIds.length,
      t: pairedTTest(sqA, sqB, { alpha }),
    },
    notes,
  };
}

// --- Plain-language summaries ---------------------------------------------------

/**
 * Headline for a paired comparison: how many units were paired and what a unit
 * is ("24 paired cases", "1 paired run"), plus what was left unpaired.
 */
export function describePairs(p: PairedMetricValues): string {
  const label = compareMetricLabel(p.metric);
  const parts = [`${count(p.n, `paired ${p.unit}`)} · ${label}`];
  const unpaired = p.onlyA.length + p.onlyB.length;
  if (unpaired > 0) parts.push(`${count(unpaired, p.unit)} scored by only one model, not used`);
  if (p.nonFinite.length > 0) parts.push(`${count(p.nonFinite.length, p.unit)} with a missing value, not used`);
  return parts.join(' · ');
}

const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : '—');

/** Result lines for a classification-run comparison: test, effect size, CI, p, resampling. */
export function describeClassificationComparison(c: ClassificationRunComparison): string[] {
  const d = c.auc;
  const lvl = Math.round(d.confLevel * 100);
  const units =
    c.resampling === 'patient-cluster' ? `patient-level bootstrap over ${c.patients} patients` : `case bootstrap over ${c.n} cases`;
  return [
    `${count(c.n, 'paired case')} (${c.nPos} positive, ${c.nNeg} negative)${c.patients !== undefined ? ` from ${count(c.patients, 'patient')}` : ''}`,
    `AUROC A ${f3(d.auc1)} (${lvl}% CI ${f3(d.auc1Ci[0])} to ${f3(d.auc1Ci[1])}) · B ${f3(d.auc2)} (${lvl}% CI ${f3(d.auc2Ci[0])} to ${f3(d.auc2Ci[1])})`,
    `ΔAUC (A − B) ${f3(d.aucDiff)}, ${lvl}% CI ${f3(d.ciLow)} to ${f3(d.ciHigh)} · ${d.test}: z ${f3(d.z)}, p ${formatP(d.pValue, { digits: 4 })}`,
    `Brier A ${f3(c.brier.scoreA)} · B ${f3(c.brier.scoreB)} · Δ ${f3(c.brier.meanDiff)}, ${lvl}% CI ${f3(c.brier.ciLow)} to ${f3(c.brier.ciHigh)} (${units})`,
    ...c.notes,
  ];
}

