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
import { Scale, FileUp } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import {
  compareMetricsFor,
  defaultCompareMetric,
  classificationRunModels,
  metricMapsByModel,
  pairClassificationRuns,
  patientOfCase,
  type CompareMetric,
} from '../lib/eval/compare-records';
import { pairedLeaderboard, type Adjustment, type Leaderboard, type PairComparison } from '../lib/stats/paired-t';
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

const SELECT =
  'mt-0.5 block w-full rounded border border-slate-300 px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800';
const NUM = 'mt-0.5 block w-16 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800';
const MUTED = 'text-slate-500 dark:text-slate-400';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}
function fmtP(p: number | undefined): string {
  if (p === undefined || !Number.isFinite(p)) return '—';
  return p < 0.001 ? '<0.001' : p.toFixed(3);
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
  return (
    <li className="space-y-0.5 border-t border-slate-100 pt-1 dark:border-slate-800">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2">
        <span className="font-medium text-tamias-ink dark:text-slate-100">
          {c.a} − {c.b}
        </span>
        <span
          className={`tabular-nums ${c.significant ? 'font-semibold text-emerald-700 dark:text-emerald-400' : MUTED}`}
        >
          adj. p {fmtP(c.pAdjusted)}
        </span>
      </div>
      {c.test ? (
        <>
          <div className="tabular-nums text-slate-600 dark:text-slate-300">
            Mean diff {fmt(c.test.meanDiff, 4)}, {ci} [{fmt(c.test.ciLow, 4)}, {fmt(c.test.ciHigh, 4)}] over{' '}
            {c.alignment.n} pairs
          </div>
          <div className={`tabular-nums ${MUTED}`}>
            t({c.test.df}) = {fmt(c.test.t, 2)}, p {fmtP(c.test.pTwoSided)} · d_z {fmt(c.test.dz, 2)} · g_av{' '}
            {fmt(c.test.gav, 2)}
          </div>
        </>
      ) : (
        <div className={MUTED}>{c.alignment.n} pairs</div>
      )}
      {c.clusterBootstrap && (
        <div className={`tabular-nums ${MUTED}`}>
          Patient-level bootstrap ({c.clusterBootstrap.clusters} patients): {ci} [{fmt(c.clusterBootstrap.ciLow, 4)},{' '}
          {fmt(c.clusterBootstrap.ciHigh, 4)}], p {fmtP(c.clusterBootstrap.pValue)}
        </div>
      )}
      {margin > 0 && c.tost && (
        <div className={`tabular-nums ${MUTED}`}>
          Equivalence (TOST, ±{margin}): p {fmtP(c.tost.pValue)}
          {c.tost.equivalent ? ', equivalent' : ', not shown equivalent'}
        </div>
      )}
      {c.nonInferiority && (
        <div className={`tabular-nums ${c.nonInferiority.nonInferior ? 'text-emerald-700 dark:text-emerald-400' : MUTED}`}>
          Non-inferiority to {c.b} (margin {c.nonInferiority.margin}): p {fmtP(c.nonInferiority.pValue)}, one-sided bound{' '}
          {fmt(c.nonInferiority.bound, 4)}
          {c.nonInferiority.nonInferior ? ', non-inferior' : ', not shown non-inferior'}
        </div>
      )}
      {dropped > 0 && (
        <div className="text-slate-400">
          Unpaired, dropped: {c.alignment.onlyA.length} only {c.a}, {c.alignment.onlyB.length} only {c.b}
          {c.alignment.nonFinite.length > 0 ? `, ${c.alignment.nonFinite.length} missing value` : ''}
        </div>
      )}
      {c.error && <div className="text-amber-600 dark:text-amber-400">{c.error}</div>}
    </li>
  );
}

function LeaderboardView({ lb, margin, vsBaseline }: { lb: Leaderboard; margin: number; vsBaseline: boolean }) {
  const method = lb.adjust === 'holm' ? 'Holm' : lb.adjust === 'bh' ? 'Benjamini–Hochberg' : 'no';
  return (
    <div className="space-y-2">
      <table className="w-full border-collapse text-left text-[11px]" aria-label="Model ranking">
        <thead>
          <tr className={MUTED}>
            <th className="py-1 pr-2">Rank</th>
            <th className="py-1 pr-2">Model</th>
            <th className="py-1 pr-2">Cases</th>
            <th className="py-1">Mean (SD)</th>
          </tr>
        </thead>
        <tbody>
          {lb.rows.map((r) => (
            <tr key={r.id} className="border-t border-slate-100 align-top dark:border-slate-800">
              <td className="py-1 pr-2 tabular-nums">{r.rank}</td>
              <td className="break-all py-1 pr-2 font-medium text-tamias-ink dark:text-slate-100">{r.id}</td>
              <td className="py-1 pr-2 tabular-nums">{r.n}</td>
              <td className="py-1 tabular-nums">
                {fmt(r.mean)} ({fmt(r.sd)})
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={MUTED}>
        Tied ranks: the difference from the higher-ranked model is not significant after {method} adjustment over all{' '}
        {lb.rankFamilySize} pairwise comparison(s) at α = {lb.alpha}. Ordering uses the {lb.commonCases} case(s) scored
        by every model.
        {vsBaseline &&
          ` Ranks use the all-pairs family because comparisons against the baseline alone cannot order two other models; the ${lb.comparisons.length} comparison(s) below are against the baseline and adjusted as their own family.`}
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

function DecisionSection({ records, alpha }: { records: BenchmarkRecord[]; alpha: number }) {
  const stored = useMemo(() => classificationRunModels(records), [records]);
  const [sourcePick, setSourcePick] = useState<'stored' | 'file' | null>(null);
  const source = sourcePick ?? (stored.length >= 2 ? 'stored' : 'file');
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

  async function onFile(file: { name: string; arrayBuffer(): Promise<ArrayBuffer> } | undefined) {
    setFileError(null);
    if (!file) return;
    try {
      const parsed = await parseClsResultsFile(file.name, new Uint8Array(await file.arrayBuffer()));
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
          clusters: ids.every((p) => p !== undefined) ? (ids as string[]) : undefined,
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
              ? `Left out ${p.onlyA.length} case(s) only in ${pickA} and ${p.onlyB.length} only in ${pickB}.`
              : undefined,
        },
        error: p.caseIds.length < 2 ? `Only ${p.caseIds.length} case(s) shared; need at least 2.` : null,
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
          ...result.da.map((p) => p.treatAll),
          ...result.da.map((p) => p.netBenefit),
          ...result.db.map((p) => p.netBenefit),
        )
      : 1;
  const d = data.data;

  return (
    <div className="space-y-2 border-t border-slate-100 pt-2 dark:border-slate-800">
      <div className="font-medium text-tamias-ink dark:text-slate-100">Decision-aware scoring</div>
      <div className={MUTED}>
        Scores two models on the decisions their probabilities would drive: lower S_ν is better; uniform weighting
        equals half the Brier score. Use two stored classification runs, or a CSV (
        <code>caseId,label,scoreA,scoreB</code>, optional <code>patientId</code>).
      </div>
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
      {source === 'stored' ? (
        stored.length < 2 ? (
          <div className="text-slate-400">
            Save at least two classification runs with per-case scores (Benchmark, classification) or use a CSV file.
          </div>
        ) : (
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
        )
      ) : (
        <label className={`block ${MUTED}`}>
          Probabilities file (.csv / .tsv / .xlsx)
          <button type="button" className="ml-2 underline" onClick={() => { const f = exampleResultsFile('classification'); void onFile({ name: f.name, arrayBuffer: async () => f.bytes.slice().buffer }); }}>
            Load example
          </button>
          <input
            type="file"
            accept=".csv,.tsv,.txt,.xlsx,text/csv"
            aria-label="Per-case probabilities file"
            className="mt-0.5 block w-full text-xs"
            onChange={(e) => void onFile(e.target.files?.[0])}
          />
        </label>
      )}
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
                className="mt-0.5 block w-24 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
              />
            </label>
            <label className={MUTED}>
              Width (SD)
              <input type="number" min={0.005} step={0.005} value={width} onChange={(e) => setWidth(Number(e.target.value))} className={NUM} />
            </label>
          </>
        )}
      </div>
      {source === 'file' && fileError && <div className="text-red-500">{fileError}</div>}
      {source === 'file' && !rows && !fileError && (
        <div className="text-slate-400">Load a probabilities file to see S_ν and the decision curve.</div>
      )}
      {data.error && <div className="text-red-500">{data.error}</div>}
      {d?.note && <div className="text-slate-400">{d.note}</div>}
      {result?.error && <div className="text-red-500">{result.error}</div>}
      {d && result?.cmp && (
        <div className="space-y-2">
          <div className="space-y-0.5 rounded border border-slate-200 bg-slate-50 px-2 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
            {source === 'stored' && (
              <div className={MUTED}>
                A = {d.nameA}, B = {d.nameB}
              </div>
            )}
            <div className="break-all">
              {d.label}: {result.cmp.n} cases · S_ν A {fmt(result.cmp.scoreA, 4)} · S_ν B {fmt(result.cmp.scoreB, 4)}
            </div>
            <div>
              A − B {fmt(result.cmp.meanDiff, 4)}, {ciLabel(alpha)} [{fmt(result.cmp.ciLow, 4)}, {fmt(result.cmp.ciHigh, 4)}]
              by {result.grouped ? `patient-level bootstrap over ${result.cmp.clusters} patients` : 'case bootstrap'}, p{' '}
              {fmtP(result.cmp.bootstrapP)} (paired t p {fmtP(result.cmp.t.pTwoSided)})
            </div>
            <div className="font-semibold">
              {result.cmp.ciHigh < 0
                ? 'Model A has the lower decision loss.'
                : result.cmp.ciLow > 0
                  ? 'Model B has the lower decision loss.'
                  : 'No clear difference in decision loss.'}
            </div>
            <div className="space-y-0.5 border-t border-slate-200 pt-0.5 text-[11px] dark:border-slate-700" aria-label="Calibration">
              <CalibrationLine name="A" cal={result.calA} alpha={alpha} />
              <CalibrationLine name="B" cal={result.calB} alpha={alpha} />
              <div className="text-slate-400">Ideal slope 1 (below 1: too extreme), ideal intercept 0 (above 0: risks underestimated).</div>
            </div>
          </div>
          <div>
            <div className={MUTED}>Decision curve (net benefit vs threshold probability)</div>
            <LineChart
              size={220}
              xLabel="threshold probability"
              yLabel="net benefit"
              xDomain={[0, 1]}
              yDomain={[-0.05, yMax]}
              series={[
                { label: 'Model A', color: '#2563eb', points: result.da.map((p) => ({ x: p.threshold, y: p.netBenefit })) },
                { label: 'Model B', color: '#d97706', points: result.db.map((p) => ({ x: p.threshold, y: p.netBenefit })) },
                { label: 'Treat all', color: '#64748b', dash: true, points: result.da.map((p) => ({ x: p.threshold, y: p.treatAll })) },
                { label: 'Treat none', color: '#94a3b8', points: [{ x: 0, y: 0 }, { x: 1, y: 0 }] },
              ]}
            />
            <div className="flex flex-wrap gap-x-3 text-[10px] text-slate-500 dark:text-slate-400">
              <span className="text-blue-600">Model A</span>
              <span className="text-amber-600">Model B</span>
              <span>Treat all (dashed)</span>
              <span>Treat none (0)</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ModelComparePanel({ records }: { records: BenchmarkRecord[] }) {
  const [picked, setMetric] = useState<CompareMetric | null>(null);
  const metricOptions = useMemo(() => compareMetricsFor(records), [records]);
  const metric = picked && metricOptions.some((m) => m.key === picked) ? picked : defaultCompareMetric(records, { perCase: true });
  const [mode, setMode] = useState<'all-pairs' | 'vs-baseline'>('all-pairs');
  const [baseline, setBaseline] = useState('');
  const [adjust, setAdjust] = useState<Adjustment>('holm');
  const [alpha, setAlpha] = useState(0.05);
  const [margin, setMargin] = useState(0);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  const meta = metricOptions.find((m) => m.key === metric)!;
  const maps = useMemo(() => metricMapsByModel(records, metric), [records, metric]);
  const clusterOf = useMemo(() => patientOfCase(records), [records]);
  const allModels = useMemo(() => [...maps.keys()].sort(), [maps]);
  const models = useMemo(() => allModels.filter((m) => !excluded.has(m)), [allModels, excluded]);
  const base = models.includes(baseline) ? baseline : (models[0] ?? '');
  const alphaOk = alphaValid(alpha);

  const { lb, error } = useMemo(() => {
    if (models.length < 2 || !alphaOk) return { lb: null, error: null };
    try {
      return {
        lb: pairedLeaderboard(
          models.map((id) => ({ id, values: maps.get(id)! })),
          {
            mode,
            baseline: base,
            higherIsBetter: meta.higherIsBetter,
            alpha,
            adjust,
            equivalenceMargin: margin,
            clusterOf,
            bootstrap: { seed: 20240501 },
          },
        ),
        error: null,
      };
    } catch (e) {
      return { lb: null, error: (e as Error).message };
    }
  }, [maps, models, mode, base, meta.higherIsBetter, alpha, alphaOk, adjust, margin, clusterOf]);

  function toggle(m: string) {
    const next = new Set(excluded);
    if (next.has(m)) next.delete(m);
    else next.add(m);
    setExcluded(next);
  }

  return (
    <section className="space-y-2 border-t border-slate-100 pt-3 text-xs dark:border-slate-800" aria-label="Paired model comparison">
      <div className="flex items-center gap-1 font-semibold text-tamias-ink dark:text-slate-100">
        <Scale className="h-3.5 w-3.5" /> Paired model comparison
      </div>
      <div className={MUTED}>
        Paired t-test on per-case differences, matched by case id. For cross-validation folds use the corrected
        tests above instead.
      </div>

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
      {!alphaOk && <div className="text-red-500">α must be greater than 0 and less than 0.5.</div>}

      {allModels.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {allModels.map((m) => (
            <label key={m} className="flex items-center gap-1 break-all text-slate-600 dark:text-slate-300">
              <input type="checkbox" checked={!excluded.has(m)} onChange={() => toggle(m)} />
              {m}
            </label>
          ))}
        </div>
      )}

      {models.length < 2 ? (
        <div className="text-slate-400">
          Score or import at least two models on the same cases to compare them on {meta.label}.
        </div>
      ) : error ? (
        <div className="text-red-500">{error}</div>
      ) : (
        lb && <LeaderboardView lb={lb} margin={margin} vsBaseline={mode === 'vs-baseline'} />
      )}

      <DecisionSection records={records} alpha={alpha} />
      <div className="flex items-center gap-1 text-[10px] text-slate-400">
        <FileUp className="h-3 w-3" /> Files are read on this device only.
      </div>
    </section>
  );
}
