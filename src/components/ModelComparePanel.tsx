/**
 * Paired model comparison on the same cases.
 *
 *  - Leaderboard: paired t-test for every pair of models (or every model against a
 *    baseline) on a per-case metric, Holm or Benjamini–Hochberg adjusted, with the
 *    mean difference, its (1 − α) CI, d_z, g_av, an optional TOST equivalence test
 *    (or, against a baseline, a non-inferiority test) and, when patient ids are
 *    known, a patient-level bootstrap CI. Models whose difference is not significant
 *    share a rank.
 *  - Decision-aware scoring: from per-case probabilities (stored classification runs
 *    or a CSV), the threshold-weighted score S_ν (uniform ν = Brier/2, Beta, or
 *    kernels at clinical thresholds) with a paired bootstrap CI, calibration slope
 *    and intercept, and a decision curve (net benefit vs threshold).
 *
 * Everything is computed locally from records already on this device.
 * Methods: docs/EVALUATION.md.
 */

import { useMemo, useState } from 'react';
import { ArrowDown, Download, FileUp } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import {
  defaultCompareMetric,
  isBuiltinMetric,
  classificationRunModels,
  pairClassificationRuns,
  type CompareMetric,
} from '../lib/eval/compare-records';
import type { Adjustment, Leaderboard, PairComparison } from '../lib/stats/paired-t';
import { fewClustersNote } from '../lib/stats/paired-tests';
import { parseClsResultsFile, type ClsResultRow } from '../lib/stats/results-import';
import { exampleResultsFile } from '../lib/benchmark/example-results';
import {
  compareThresholdWeightedScores,
  decisionCurve,
  thresholdGrid,
  type ThresholdWeight,
} from '../lib/eval/decision';
import { calibrationSummary, type CalibrationSummary } from '../lib/eval/calibration';
import { LineChart } from './plots/Plots';
import { FilePicker } from './ui/FilePicker';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Input';
import { OptionsSummary } from './ui/OptionsSummary';
import { decisionOptions, pairedOptions, summarizeOptions } from '../lib/ui/options-summary';
import { PROBABILITIES_TEMPLATE } from '../lib/ui/templates';
import { downloadText } from '../lib/ui/download';
import { count, formatP } from '../lib/ui/format';
import { Term } from './ui/Term';
import type { PairedComparison } from './usePairedComparison';
import { RankVerdictChip } from './ui/VerdictChip';
import { ciLabel as intervalLabel, familySize, metricInfo, pairInterval, rankChips } from '../lib/benchmark/verdict';
import { maxOf } from '../lib/stats/extent';

const SELECT =
  'mt-1 block h-7 w-full rounded-sm border border-line-control bg-raised px-2 text-body text-fg hover:border-muted';
const NUM =
  'mt-1 block h-7 w-20 rounded-sm border border-line-control bg-raised px-2 text-body tabular-nums text-fg hover:border-muted';
const MUTED = 'text-muted';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}
/** "95% CI" for α = 0.05, "97.5% CI" for α = 0.025. */
function ciLabel(alpha: number): string {
  return `${Number(((1 - alpha) * 100).toFixed(2))}% CI`;
}
function alphaValid(alpha: number): boolean {
  return alpha > 0 && alpha < 0.5;
}

type NuKind = 'uniform' | 'beta' | 'kernels';

function buildNu(kind: NuKind, a: number, b: number, centers: string, width: number): ThresholdWeight {
  if (kind === 'uniform') return { kind };
  if (kind === 'beta') return { kind, a, b };
  const cs = centers
    .split(/[,\s]+/)
    .filter((s) => s.length > 0)
    .map(Number);
  return { kind, centers: cs, width };
}

function ComparisonItem({ c, lb, margin }: { c: PairComparison; lb: Leaderboard; margin: number }) {
  const dropped = c.alignment.onlyA.length + c.alignment.onlyB.length + c.alignment.nonFinite.length;
  const ci = ciLabel(lb.alpha);
  // The interval the Answer prints: simultaneous over the family when it is corrected.
  const sim = pairInterval(c, lb.alpha, familySize(lb), lb.adjust);
  return (
    <li className="space-y-0.5 border-t border-line pt-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="font-medium text-fg">
          {c.a} − {c.b}
        </span>
        <span
          className={`tabular-nums ${c.significant ? 'font-semibold text-success' : MUTED}`}
        >
          adj. p {formatP(c.pAdjusted)}
        </span>
      </div>
      {c.inference ? (
        <>
          <div className="tabular-nums text-muted">
            {c.unit === 'patient' ? 'Patient means: mean diff' : 'Mean diff'} {fmt(c.inference.meanDiff, 4)}, {ci} [
            {fmt(c.inference.ciLow, 4)}, {fmt(c.inference.ciHigh, 4)}] over{' '}
            {c.unit === 'patient' ? `${count(c.units, 'patient')} (${count(c.alignment.n, 'case')})` : `${c.alignment.n} pairs`}
            {sim?.simultaneous && (
              <>
                ; {intervalLabel(sim.level, true)} [{fmt(sim.low, 4)}, {fmt(sim.high, 4)}]
              </>
            )}
          </div>
          <div className={`tabular-nums ${MUTED}`}>
            t({c.inference.df}) = {fmt(c.inference.t, 2)}, p {formatP(c.inference.pTwoSided)} · d_z {fmt(c.inference.dz, 2)}
            {c.unit === 'case' && <> · g_av {fmt(c.inference.gav, 2)}</>}
          </div>
        </>
      ) : (
        <div className={MUTED}>{c.alignment.n} pairs</div>
      )}
      {c.unit === 'patient' && c.test && (
        <div className={`tabular-nums ${MUTED}`}>
          Case-level, ignores that some patients have several cases: mean diff {fmt(c.test.meanDiff, 4)}, {ci} [
          {fmt(c.test.ciLow, 4)}, {fmt(c.test.ciHigh, 4)}], t({c.test.df}) = {fmt(c.test.t, 2)}, p {formatP(c.test.pTwoSided)}
        </div>
      )}
      {c.clusterBootstrap && (
        <div className={`tabular-nums ${MUTED}`}>
          Patient-level bootstrap ({c.clusterBootstrap.clusters} patients, not used for the decision): {ci} [
          {fmt(c.clusterBootstrap.ciLow, 4)}, {fmt(c.clusterBootstrap.ciHigh, 4)}], p {formatP(c.clusterBootstrap.pValue)}
        </div>
      )}
      {c.clusterBootstrap && fewClustersNote(c.clusterBootstrap.clusters) && (
        <div className="text-warning">{fewClustersNote(c.clusterBootstrap.clusters)}</div>
      )}
      {margin > 0 && c.tost && (
        <div className={`tabular-nums ${MUTED}`}>
          Equivalence (TOST, ±{margin}{c.unit === 'patient' ? ', on patient means' : ''}): p {formatP(c.tost.pValue)}
          {c.tost.equivalent ? ', equivalent' : ', not shown equivalent'}
        </div>
      )}
      {c.nonInferiority && (
        <div className={`tabular-nums ${c.nonInferiority.nonInferior ? 'text-success' : MUTED}`}>
          Non-inferiority to {c.b} (margin {c.nonInferiority.margin}): p {formatP(c.nonInferiority.pValue)}, one-sided bound{' '}
          {fmt(c.nonInferiority.bound, 4)}
          {c.nonInferiority.nonInferior ? ', non-inferior' : ', not shown non-inferior'}
        </div>
      )}
      {dropped > 0 && (
        <div className="text-subtle">
          Unpaired, dropped: {c.alignment.onlyA.length} only {c.a}, {c.alignment.onlyB.length} only {c.b}
          {c.alignment.nonFinite.length > 0 ? `, ${c.alignment.nonFinite.length} missing value` : ''}
        </div>
      )}
      {c.error && <div className="text-warning">{c.error}</div>}
    </li>
  );
}

/**
 * The ranking's metric header: built-in metrics explain themselves with a
 * Term; foundation-model metrics ("fm:…") have no glossary entry and show
 * their label.
 */
export function RankingMetricHeader({ metric, label }: { metric: CompareMetric; label: string }) {
  return (
    <>
      {isBuiltinMetric(metric) ? (
        <>
          <Term id={metric} variant="short" />, case mean (SD)
        </>
      ) : (
        `${label}, mean (SD)`
      )}
    </>
  );
}

function LeaderboardView({
  lb,
  margin,
  vsBaseline,
  metric,
  metricLabel,
  higherIsBetter,
}: {
  lb: Leaderboard;
  margin: number;
  vsBaseline: boolean;
  metric: CompareMetric;
  metricLabel: string;
  higherIsBetter: boolean;
}) {
  // A chip per row against the top model, from the all-pairs comparisons (3+ models only).
  const chips =
    lb.testedPairs > 0
      ? rankChips(lb, vsBaseline ? 'vs-baseline' : 'all-pairs', { metric: metricInfo(metric, metricLabel, higherIsBetter), margin })
      : null;
  const method = lb.adjust === 'holm' ? 'Holm' : lb.adjust === 'bh' ? 'Benjamini–Hochberg' : 'no';
  const hasTies = new Set(lb.rows.map((r) => r.rank)).size < lb.rows.length;
  if (lb.testedPairs === 0) {
    // No test ran, so there is no ranking and nothing is or is not significant.
    return (
      <div className="space-y-2">
        <div className="text-warning" role="status">
          No paired test ran: no two models share at least 2 cases, so there is no ranking. Score the models on the
          same cases (matched by case ID).
        </div>
        <ul className="space-y-1" aria-label="Paired comparisons">
          {lb.comparisons.map((c) => (
            <ComparisonItem key={`${c.a}|${c.b}`} c={c} lb={lb} margin={margin} />
          ))}
        </ul>
      </div>
    );
  }
  const everyModel = lb.unordered.length ? `model but ${lb.unordered.join(', ')}` : 'model';
  return (
    <div className="space-y-2">
      <table className="w-full border-collapse text-left text-caption" aria-label="Model ranking">
        <thead>
          <tr className={MUTED}>
            <th className="py-1 pr-2">Rank</th>
            <th className="py-1 pr-2">Model</th>
            <th className="py-1 pr-2">Cases</th>
            <th className={chips ? 'py-1 pr-2' : 'py-1'}>
              <RankingMetricHeader metric={metric} label={metricLabel} />
            </th>
            {chips && <th className="py-1">Against the best</th>}
          </tr>
        </thead>
        <tbody>
          {lb.rows.map((r) => (
            <tr key={r.id} className="border-t border-line align-top">
              <td className="py-1 pr-2 tabular-nums">
                {r.rank}
                {r.id !== lb.rows[0]!.id && (chips?.get(r.id) === 'too-few' || chips?.get(r.id) === 'not-comparable') && (
                  <span className="block text-muted">not judged</span>
                )}
              </td>
              <td className="break-all py-1 pr-2 font-medium text-fg">{r.id}</td>
              <td className="py-1 pr-2 tabular-nums">{r.n}</td>
              <td className={chips ? 'py-1 pr-2 tabular-nums' : 'py-1 tabular-nums'}>
                {fmt(r.mean)} ({fmt(r.sd)})
              </td>
              {chips && (
                <td className="py-1">
                  <RankVerdictChip chip={chips.get(r.id) ?? null} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
      <div className={MUTED}>
        {hasTies &&
          `Tied ranks: the difference from the higher-ranked model is not significant after ${method} adjustment over all ${count(lb.rankFamilySize, 'pairwise comparison')} at α = ${lb.alpha}. `}
        {chips &&
          lb.rows.some((r) => r.id !== lb.rows[0]!.id && (chips.get(r.id) === 'too-few' || chips.get(r.id) === 'not-comparable')) &&
          'Not judged: too few patients or cases, or too many values missing, to separate from the first-ranked model, whatever the rank says. '}
        {lb.orderUnit === 'patient'
          ? `Ordering uses the mean of the patients’ averages on the ${count(lb.commonCases, 'case')} scored by every ${everyModel} (${count(lb.orderUnits, 'patient')}), as the tests weight them.`
          : lb.commonCases > 0
            ? `Ordering uses the ${count(lb.commonCases, 'case')} scored by every ${everyModel}.`
            : 'No case was scored by every model, so the order uses each model’s own mean.'}
        {lb.unordered.length > 0 &&
          ` ${lb.unordered.join(', ')} ${lb.unordered.length === 1 ? 'shares' : 'share'} too few cases with the others to order, so ${lb.unordered.length === 1 ? 'it is' : 'they are'} listed last, by ${lb.unordered.length === 1 ? 'its' : 'their'} own mean.`}
        {vsBaseline &&
          ` Ranks use the all-pairs family because comparisons against the baseline alone cannot order two other models; the ${count(lb.comparisons.length, 'comparison')} below ${lb.comparisons.length === 1 ? 'is' : 'are'} against the baseline and adjusted as their own family.`}
      </div>
      <ul className="space-y-1" aria-label="Paired comparisons">
        {lb.comparisons.map((c) => (
          <ComparisonItem key={`${c.a}|${c.b}`} c={c} lb={lb} margin={margin} />
        ))}
      </ul>
    </div>
  );
}

function CalibrationLine({ name, cal, alpha }: { name: string; cal: CalibrationSummary | string; alpha: number }) {
  if (typeof cal === 'string') return <div className={MUTED}>{name}: calibration not available ({cal})</div>;
  if (!cal.converged) {
    return (
      <div className={MUTED}>
        {name}: calibration slope not estimable (the logistic fit did not converge, e.g. scores separate the outcomes
        perfectly).
      </div>
    );
  }
  const ci = ciLabel(alpha);
  return (
    <div className="tabular-nums">
      {name}: calibration slope {fmt(cal.slope, 2)} ({ci} {fmt(cal.slopeCi[0], 2)} to {fmt(cal.slopeCi[1], 2)}) ·
      intercept {fmt(cal.intercept, 2)} ({fmt(cal.interceptCi[0], 2)} to {fmt(cal.interceptCi[1], 2)}) · O/E{' '}
      {fmt(cal.observedExpected, 2)}
    </div>
  );
}

function tryCal(y: number[], p: number[], alpha: number): CalibrationSummary | string {
  try {
    return calibrationSummary(y, p, alpha);
  } catch (e) {
    return (e as Error).message.replace(/^Calibration: /, '');
  }
}

interface DecisionData {
  label: string;
  nameA: string;
  nameB: string;
  y: number[];
  a: number[];
  b: number[];
  clusters?: string[];
  note?: string;
}

/**
 * Decision-aware scoring of two classifiers. Exported so the empty Leaderboard
 * can offer it from a probabilities file before any run is stored.
 */
export function DecisionSection({ records, alpha }: { records: BenchmarkRecord[]; alpha: number }) {
  const stored = useMemo(() => classificationRunModels(records), [records]);
  const [sourcePick, setSourcePick] = useState<'stored' | 'file' | null>(null);
  const source = stored.length >= 2 ? (sourcePick ?? 'stored') : 'file';
  const [runA, setRunA] = useState('');
  const [runB, setRunB] = useState('');
  const pickA = stored.includes(runA) ? runA : (stored[0] ?? '');
  const pickB = stored.includes(runB) ? runB : (stored.find((m) => m !== pickA) ?? '');
  const [rows, setRows] = useState<ClsResultRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [fileError, setFileError] = useState<string | null>(null);
  const [nuKind, setNuKind] = useState<NuKind>('kernels');
  const [betaA, setBetaA] = useState(2);
  const [betaB, setBetaB] = useState(5);
  const [centers, setCenters] = useState('0.1, 0.3');
  const [width, setWidth] = useState(0.03);

  async function onFile(file: { name: string; bytes: Uint8Array } | File | undefined) {
    setFileError(null);
    if (!file) return;
    try {
      const bytes = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : file.bytes;
      const parsed = await parseClsResultsFile(file.name, bytes);
      const bad = parsed.find((r) => r.scoreA < 0 || r.scoreA > 1 || r.scoreB < 0 || r.scoreB > 1);
      if (bad) throw new Error(`case ${bad.caseId}: scores must be probabilities in [0, 1].`);
      if (parsed.length < 2) throw new Error('need at least 2 cases.');
      setRows(parsed);
      setFileName(file.name);
    } catch (e) {
      setRows(null);
      setFileError(`Could not read probabilities: ${(e as Error).message}`);
    }
  }

  const data = useMemo((): { data: DecisionData | null; error: string | null } => {
    if (source === 'file') {
      if (!rows) return { data: null, error: null };
      const ids = rows.map((r) => r.patientId);
      return {
        data: {
          label: fileName,
          nameA: 'Model A',
          nameB: 'Model B',
          y: rows.map((r) => r.label),
          a: rows.map((r) => r.scoreA),
          b: rows.map((r) => r.scoreB),
          // A case without a patient ID is its own cluster, so one missing ID does not switch off clustering.
          clusters: ids.some((p) => p !== undefined) ? rows.map((r) => r.patientId ?? `\u0000case:${r.caseId}`) : undefined,
        },
        error: null,
      };
    }
    if (stored.length < 2) return { data: null, error: null };
    if (pickA === pickB) return { data: null, error: 'Pick two different runs.' };
    try {
      const p = pairClassificationRuns(records, pickA, pickB);
      const left = p.onlyA.length + p.onlyB.length;
      return {
        data: {
          label: `${pickA} vs ${pickB}`,
          nameA: pickA,
          nameB: pickB,
          y: p.labels,
          a: p.scoresA,
          b: p.scoresB,
          clusters: p.patients,
          note:
            left > 0
              ? `Left out ${count(p.onlyA.length, 'case')} only in ${pickA} and ${p.onlyB.length} only in ${pickB}.`
              : undefined,
        },
        error:
          p.caseIds.length === 0
            ? 'The two runs share no case IDs; at least 2 shared cases are needed.'
            : p.caseIds.length === 1
              ? 'The two runs share only 1 case; at least 2 shared cases are needed.'
              : null,
      };
    } catch (e) {
      return { data: null, error: (e as Error).message };
    }
  }, [source, rows, fileName, stored, records, pickA, pickB]);

  const result = useMemo(() => {
    const d = data.data;
    if (!d || data.error || !alphaValid(alpha)) return null;
    try {
      const nu = buildNu(nuKind, betaA, betaB, centers, width);
      const clusters = d.clusters && new Set(d.clusters).size >= 2 ? d.clusters : undefined;
      const cmp = compareThresholdWeightedScores(d.a, d.b, d.y, nu, { alpha, seed: 20240501, clusters });
      const grid = thresholdGrid(0.01, 0.99, 0.01);
      const da = decisionCurve(d.a, d.y, grid);
      const db = decisionCurve(d.b, d.y, grid);
      return {
        cmp,
        da,
        db,
        calA: tryCal(d.y, d.a, alpha),
        calB: tryCal(d.y, d.b, alpha),
        grouped: clusters !== undefined && cmp.clusters < cmp.n,
        error: null as string | null,
      };
    } catch (e) {
      return { cmp: null, da: [], db: [], calA: '', calB: '', grouped: false, error: (e as Error).message };
    }
  }, [data, alpha, nuKind, betaA, betaB, centers, width]);

  const yMax =
    result && result.da.length
      ? Math.max(
          0.05,
          maxOf(result.da.map((p) => p.treatAll)),
          maxOf(result.da.map((p) => p.netBenefit)),
          maxOf(result.db.map((p) => p.netBenefit)),
        )
      : 1;
  const d = data.data;

  return (
    <div className="space-y-2 border-t border-line pt-2">
      <div className="font-medium text-fg">Decision-aware scoring</div>
      <div className={MUTED}>
        Scores two models on the decisions their probabilities would drive: lower S_ν is better; uniform weighting
        equals half the Brier score. Use two stored classification runs, or a file of both models&apos; probabilities.
      </div>
      {stored.length >= 2 && (
        <div className="grid grid-cols-2 gap-1">
          <label className={MUTED}>
            Source
            <select
              value={source}
              onChange={(e) => setSourcePick(e.target.value as 'stored' | 'file')}
              className={SELECT}
              aria-label="Probability source"
            >
              <option value="stored">Stored runs ({stored.length})</option>
              <option value="file">CSV file</option>
            </select>
          </label>
        </div>
      )}
      {source === 'stored' ? (
        <div className="grid grid-cols-2 gap-1">
          <label className={MUTED}>
            Model A
            <select value={pickA} onChange={(e) => setRunA(e.target.value)} className={SELECT}>
              {stored.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
          <label className={MUTED}>
            Model B
            <select value={pickB} onChange={(e) => setRunB(e.target.value)} className={SELECT}>
              {stored.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>
        </div>
      ) : (
        // The example and template buttons sit on the Choose file… line, above the help.
        <FilePicker
          label="Probabilities file (.csv, .tsv or .xlsx)"
          inputLabel="Per-case probabilities file"
          help="Columns caseId, label, scoreA, scoreB; add patientId for a patient-level bootstrap."
          accept=".csv,.tsv,.txt,.xlsx,text/csv"
          onFiles={(f) => void onFile(f[0])}
          chosen={fileName || null}
          actions={
            <>
              <Button variant="ghost" size="sm" onClick={() => void onFile(exampleResultsFile('classification'))}>
                Load example
              </Button>
              {!rows && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => downloadText(PROBABILITIES_TEMPLATE.name, PROBABILITIES_TEMPLATE.text, PROBABILITIES_TEMPLATE.type)}
                >
                  <Download /> Download a template
                </Button>
              )}
            </>
          }
        />
      )}
      {d && (
        <OptionsSummary
          id="leaderboard.decision"
          title="Threshold weighting"
          settings={decisionOptions({ nuKind, centers, width, betaA, betaB })}
          onReset={() => {
            setNuKind('kernels');
            setCenters('0.1, 0.3');
            setWidth(0.03);
            setBetaA(2);
            setBetaB(5);
          }}
        >
          <div className="flex flex-wrap items-end gap-2">
            <label className={MUTED}>
              Threshold weighting
              <select value={nuKind} onChange={(e) => setNuKind(e.target.value as NuKind)} className={SELECT}>
                <option value="kernels">Around clinical thresholds</option>
                <option value="beta">Beta(a, b)</option>
                <option value="uniform">Uniform (Brier / 2)</option>
              </select>
            </label>
            {nuKind === 'beta' && (
              <>
                <label className={MUTED}>
                  a
                  <input type="number" min={0.1} step={0.5} value={betaA} onChange={(e) => setBetaA(Number(e.target.value))} className={NUM} />
                </label>
                <label className={MUTED}>
                  b
                  <input type="number" min={0.1} step={0.5} value={betaB} onChange={(e) => setBetaB(Number(e.target.value))} className={NUM} />
                </label>
              </>
            )}
            {nuKind === 'kernels' && (
              <>
                <label className={MUTED}>
                  Thresholds
                  <input
                    type="text"
                    value={centers}
                    onChange={(e) => setCenters(e.target.value)}
                    className="mt-0.5 block w-24 rounded border border-line px-1"
                  />
                </label>
                <label className={MUTED}>
                  Width (SD)
                  <input type="number" min={0.005} step={0.005} value={width} onChange={(e) => setWidth(Number(e.target.value))} className={NUM} />
                </label>
              </>
            )}
          </div>
        </OptionsSummary>
      )}
      {source === 'file' && fileError && <div className="text-danger">{fileError}</div>}
      {source === 'file' && !rows && !fileError && (
        <div className="text-subtle">Load a probabilities file to see S_ν and the decision curve.</div>
      )}
      {data.error && <div className="text-danger">{data.error}</div>}
      {d?.note && <div className="text-subtle">{d.note}</div>}
      {result?.error && <div className="text-danger">{result.error}</div>}
      {d && result?.cmp && (
        <div className="space-y-2">
          <div className="space-y-0.5 rounded border border-line bg-raised px-2 py-1 text-fg">
            {source === 'stored' && (
              <div className={MUTED}>
                A = {d.nameA}, B = {d.nameB}
              </div>
            )}
            <div className="break-all">
              {d.label}: {count(result.cmp.n, 'case')} · S_ν A {fmt(result.cmp.scoreA, 4)} · S_ν B {fmt(result.cmp.scoreB, 4)}
            </div>
            <div>
              A − B {fmt(result.cmp.meanDiff, 4)}, {ciLabel(alpha)} [{fmt(result.cmp.ciLow, 4)}, {fmt(result.cmp.ciHigh, 4)}]
              by{' '}
              {result.grouped
                ? `patient-level (cluster) bootstrap over ${count(result.cmp.clusters, 'patient')}`
                : data.data?.clusters
                  ? 'case bootstrap (every patient has one case)'
                  : 'case bootstrap (no patient IDs, so cases are treated as independent)'}
              , p{' '}
              {formatP(result.cmp.bootstrapP)} (paired t p {formatP(result.cmp.t.pTwoSided)})
            </div>
            {result.grouped && fewClustersNote(result.cmp.clusters) && (
              <div className="text-warning">{fewClustersNote(result.cmp.clusters)}</div>
            )}
            <div className="font-semibold">
              {result.cmp.ciHigh < 0
                ? 'Model A has the lower decision loss.'
                : result.cmp.ciLow > 0
                  ? 'Model B has the lower decision loss.'
                  : 'No clear difference in decision loss.'}
            </div>
            <div className="space-y-0.5 border-t border-line pt-0.5 text-caption" aria-label="Calibration">
              <CalibrationLine name="A" cal={result.calA} alpha={alpha} />
              <CalibrationLine name="B" cal={result.calB} alpha={alpha} />
              <div className="text-subtle">Ideal slope 1 (below 1: too extreme), ideal intercept 0 (above 0: risks underestimated).</div>
            </div>
          </div>
          <div>
            <div className={MUTED}>Decision curve (net benefit vs threshold probability)</div>
            <LineChart
              width={420}
              height={260}
              xLabel="Threshold probability"
              yLabel="Net benefit"
              xDomain={[0, 1]}
              yDomain={[-0.05, yMax]}
              series={[
                { label: 'Model A', color: 1, points: result.da.map((p) => ({ x: p.threshold, y: p.netBenefit })) },
                { label: 'Model B', color: 2, points: result.db.map((p) => ({ x: p.threshold, y: p.netBenefit })) },
                { label: 'Treat all', color: 'ref', dash: true, points: result.da.map((p) => ({ x: p.threshold, y: p.treatAll })) },
                { label: 'Treat none', color: 'ref', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
              ]}
            />
          </div>
        </div>
      )}
    </div>
  );
}

/** "Dice · all pairs · Holm correction · α 0.05 · equivalence off." */
function frozenSummary(p: PairedComparison): string {
  return `${summarizeOptions(
    pairedOptions({
      metric: p.metric,
      metricLabel: p.meta.label,
      defaultMetric: p.metric,
      mode: p.mode,
      baseline: p.base,
      adjust: p.adjust,
      alpha: p.alpha,
      margin: p.margin,
    })
  ).summary}.`;
}

/**
 * Paired comparison on the leaderboard (its Level 2–3 details). `paired` comes
 * from {@link usePairedComparison}. `onShowDeLong` moves to the DeLong
 * comparison, offered when the metric (AUROC) has no per-case values.
 */
export function ModelComparePanel({ paired, onShowDeLong }: { paired: PairedComparison; onShowDeLong?: () => void }) {
  const {
    records,
    metricOptions,
    metric,
    setMetric,
    meta,
    mode,
    setMode,
    base,
    setBaseline,
    adjust,
    setAdjust,
    alpha,
    setAlpha,
    alphaOk,
    margin,
    setMargin,
    excluded,
    toggle,
    allModels,
    models,
    lb,
    error,
  } = paired;

  return (
    <section className="space-y-2 text-body-sm" aria-label="Paired model comparison">
      <div className={MUTED}>
        {lb?.comparisons.some((c) => c.unit === 'patient')
          ? 'Paired t-test matched by case ID; where a patient has several cases, it tests patient means.'
          : 'Paired t-test on per-case differences, matched by case ID.'}{' '}
        For cross-validation folds, use the corrected tests under Statistical comparison below.
      </div>

      {paired.fixed ? (
        <p className={MUTED} data-testid="frozen-settings">
          Settings frozen with the comparison: {frozenSummary(paired)}
          {excluded.size > 0 && ` Left out: ${[...excluded].join(', ')}.`} Unfreeze the comparison to change them.
        </p>
      ) : (
      <OptionsSummary
        id="leaderboard.paired"
        settings={pairedOptions({
          metric,
          metricLabel: meta.label,
          defaultMetric: defaultCompareMetric(records, { perCase: true }),
          mode,
          baseline: base,
          adjust,
          alpha,
          margin,
        })}
        onReset={() => {
          setMetric(null);
          setMode('all-pairs');
          setAdjust('holm');
          setAlpha(0.05);
          setMargin(0);
        }}
      >
        <div className="space-y-2">
          <div className="grid grid-cols-2 gap-1">
            <label className={MUTED}>
              Metric
              <select value={metric} onChange={(e) => setMetric(e.target.value as CompareMetric)} className={SELECT}>
                {metricOptions.map((m) => (
                  <option key={m.key} value={m.key}>
                    {m.label} ({m.higherIsBetter ? 'higher' : 'lower'} is better)
                  </option>
                ))}
              </select>
            </label>
            <label className={MUTED}>
              Comparisons
              <select value={mode} onChange={(e) => setMode(e.target.value as 'all-pairs' | 'vs-baseline')} className={SELECT}>
                <option value="all-pairs">All pairs</option>
                <option value="vs-baseline">Each model vs baseline</option>
              </select>
            </label>
            {mode === 'vs-baseline' && (
              <label className={MUTED}>
                Baseline
                <select value={base} onChange={(e) => setBaseline(e.target.value)} className={SELECT}>
                  {models.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className={MUTED}>
              Multiplicity
              <select value={adjust} onChange={(e) => setAdjust(e.target.value as Adjustment)} className={SELECT}>
                <option value="holm">Holm (family-wise)</option>
                <option value="bh">Benjamini–Hochberg (FDR)</option>
                <option value="none">None</option>
              </select>
            </label>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <label className={MUTED}>
              α
              <input
                type="number"
                min={0.001}
                max={0.49}
                step={0.01}
                value={alpha}
                aria-label="Significance level α"
                onChange={(e) => setAlpha(Number(e.target.value))}
                className={NUM}
              />
            </label>
            <label className={MUTED}>
              {mode === 'vs-baseline' ? 'Non-inferiority / equivalence margin (0 = off)' : 'Equivalence margin ± (0 = off)'}
              <input type="number" min={0} step={0.01} value={margin} onChange={(e) => setMargin(Math.max(0, Number(e.target.value) || 0))} className={NUM} />
            </label>
          </div>
        </div>
      </OptionsSummary>
      )}
      {!alphaOk && <div className="text-danger">α must be greater than 0 and less than 0.5.</div>}

      {!paired.fixed && allModels.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {allModels.map((m) => (
            <Checkbox key={m} className="break-all" checked={!excluded.has(m)} onChange={() => toggle(m)} label={m} />
          ))}
        </div>
      )}

      {!meta.perCase ? (
        <div className="space-y-2 rounded-sm border border-line bg-raised px-2 py-1.5" role="status">
          <div className="text-fg">
            {meta.label} is one value per run, not per case, so this paired per-case test has nothing to pair and no
            test ran.
          </div>
          <div className={MUTED}>
            Compare two runs&apos; AUROCs with DeLong&apos;s test under Statistical comparison (metric AUROC), or load
            per-case scores under AUROC comparison. For a per-case test here, choose Brier score (per case).
          </div>
          {onShowDeLong && (
            <Button size="sm" variant="outline" onClick={onShowDeLong}>
              <ArrowDown /> Compare AUROCs with DeLong
            </Button>
          )}
        </div>
      ) : models.length < 2 ? (
        <div className="text-subtle">
          Score or import at least two models on the same cases to compare them on {meta.label}.
        </div>
      ) : error ? (
        <div className="text-danger">{error}</div>
      ) : (
        lb && (
          <LeaderboardView
            lb={lb}
            margin={margin}
            vsBaseline={mode === 'vs-baseline'}
            metric={metric}
            metricLabel={meta.label}
            higherIsBetter={meta.higherIsBetter}
          />
        )
      )}

      <DecisionSection records={records} alpha={alpha} />
      <div className="flex items-center gap-1 text-caption text-subtle">
        <FileUp className="h-3 w-3" /> Files are read on this device only.
      </div>
    </section>
  );
}
