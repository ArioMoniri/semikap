/**
 * Paired model comparison on the same cases.
 *
 *  - Leaderboard: paired t-test for every pair of models (or every model against a
 *    baseline) on a per-case metric, Holm or Benjamini–Hochberg adjusted, with the
 *    mean difference, its 95% CI, d_z, g_av and an optional TOST equivalence test.
 *    Models whose difference is not significant share a rank.
 *  - Decision-aware scoring: from per-case probabilities, the threshold-weighted
 *    score S_ν (uniform ν = Brier/2, Beta, or kernels at clinical thresholds) with a
 *    paired bootstrap CI, and a decision curve (net benefit vs threshold).
 *
 * Everything is computed locally from records already on this device.
 * Methods: docs/EVALUATION.md.
 */

import { useMemo, useState } from 'react';
import { Scale, FileUp } from 'lucide-react';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import { COMPARE_METRICS, metricMapsByModel, type CompareMetric } from '../lib/eval/compare-records';
import { pairedLeaderboard, type Adjustment, type Leaderboard } from '../lib/stats/paired-t';
import { parseClsResultsCsv, type ClsResultRow } from '../lib/stats/results-import';
import {
  compareThresholdWeightedScores,
  decisionCurve,
  thresholdGrid,
  type ThresholdWeight,
} from '../lib/eval/decision';
import { LineChart } from './plots/Plots';

const SELECT =
  'mt-0.5 block w-full rounded border border-slate-300 px-1 py-0.5 dark:border-slate-600 dark:bg-slate-800';
const NUM = 'mt-0.5 block w-16 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800';

function fmt(n: number | undefined, d = 3): string {
  return n !== undefined && Number.isFinite(n) ? n.toFixed(d) : '—';
}
function fmtP(p: number | undefined): string {
  if (p === undefined || !Number.isFinite(p)) return '—';
  return p < 0.001 ? '<0.001' : p.toFixed(3);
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

function LeaderboardTables({ lb, margin }: { lb: Leaderboard; margin: number }) {
  return (
    <div className="space-y-2">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]" aria-label="Model ranking">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400">
              <th className="py-1 pr-2">Rank</th>
              <th className="py-1 pr-2">Model</th>
              <th className="py-1 pr-2">Cases</th>
              <th className="py-1 pr-2">Mean (SD)</th>
            </tr>
          </thead>
          <tbody>
            {lb.rows.map((r) => (
              <tr key={r.id} className="border-t border-slate-100 dark:border-slate-800">
                <td className="py-1 pr-2 tabular-nums">{r.rank}</td>
                <td className="py-1 pr-2 font-medium text-tamias-ink dark:text-slate-100">{r.id}</td>
                <td className="py-1 pr-2 tabular-nums">{r.n}</td>
                <td className="py-1 pr-2 tabular-nums">
                  {fmt(r.mean)} ({fmt(r.sd)})
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="text-slate-500 dark:text-slate-400">
        Tied ranks: the difference from the higher-ranked model is not significant after{' '}
        {lb.adjust === 'holm' ? 'Holm' : lb.adjust === 'bh' ? 'Benjamini–Hochberg' : 'no'} adjustment at α ={' '}
        {lb.alpha}. Ordering uses the {lb.commonCases} case(s) scored by every model.
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-[11px]" aria-label="Paired comparisons">
          <thead>
            <tr className="text-slate-500 dark:text-slate-400">
              <th className="py-1 pr-2">A − B</th>
              <th className="py-1 pr-2">Pairs</th>
              <th className="py-1 pr-2">Mean diff [95% CI]</th>
              <th className="py-1 pr-2">t (df)</th>
              <th className="py-1 pr-2">p</th>
              <th className="py-1 pr-2">Adj. p</th>
              <th className="py-1 pr-2">d_z</th>
              <th className="py-1 pr-2">g_av</th>
              {margin > 0 && <th className="py-1 pr-2">TOST p (±{margin})</th>}
            </tr>
          </thead>
          <tbody>
            {lb.comparisons.map((c) => {
              const dropped = c.alignment.onlyA.length + c.alignment.onlyB.length + c.alignment.nonFinite.length;
              return (
                <tr key={`${c.a}|${c.b}`} className="border-t border-slate-100 align-top dark:border-slate-800">
                  <td className="py-1 pr-2">
                    <div className="font-medium text-tamias-ink dark:text-slate-100">
                      {c.a} − {c.b}
                    </div>
                    {dropped > 0 && (
                      <div className="text-slate-400">
                        Unpaired, dropped: {c.alignment.onlyA.length} only {c.a}, {c.alignment.onlyB.length} only {c.b}
                        {c.alignment.nonFinite.length > 0 ? `, ${c.alignment.nonFinite.length} missing value` : ''}
                      </div>
                    )}
                    {c.error && <div className="text-amber-600 dark:text-amber-400">{c.error}</div>}
                  </td>
                  <td className="py-1 pr-2 tabular-nums">{c.alignment.n}</td>
                  <td className="py-1 pr-2 tabular-nums">
                    {c.test ? `${fmt(c.test.meanDiff, 4)} [${fmt(c.test.ciLow, 4)}, ${fmt(c.test.ciHigh, 4)}]` : '—'}
                  </td>
                  <td className="py-1 pr-2 tabular-nums">{c.test ? `${fmt(c.test.t, 2)} (${c.test.df})` : '—'}</td>
                  <td className="py-1 pr-2 tabular-nums">{fmtP(c.test?.pTwoSided)}</td>
                  <td
                    className={`py-1 pr-2 tabular-nums ${c.significant ? 'font-semibold text-emerald-700 dark:text-emerald-400' : ''}`}
                  >
                    {fmtP(c.pAdjusted)}
                  </td>
                  <td className="py-1 pr-2 tabular-nums">{fmt(c.test?.dz, 2)}</td>
                  <td className="py-1 pr-2 tabular-nums">{fmt(c.test?.gav, 2)}</td>
                  {margin > 0 && (
                    <td className="py-1 pr-2 tabular-nums">
                      {c.tost ? `${fmtP(c.tost.pValue)}${c.tost.equivalent ? ' equivalent' : ''}` : '—'}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function DecisionSection() {
  const [rows, setRows] = useState<ClsResultRow[] | null>(null);
  const [fileName, setFileName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [nuKind, setNuKind] = useState<NuKind>('kernels');
  const [betaA, setBetaA] = useState(2);
  const [betaB, setBetaB] = useState(5);
  const [centers, setCenters] = useState('0.1, 0.3');
  const [width, setWidth] = useState(0.03);

  async function onFile(file: File | undefined) {
    setError(null);
    if (!file) return;
    try {
      const parsed = parseClsResultsCsv(await file.text());
      const bad = parsed.find((r) => r.scoreA < 0 || r.scoreA > 1 || r.scoreB < 0 || r.scoreB > 1);
      if (bad) throw new Error(`case ${bad.caseId}: scores must be probabilities in [0, 1].`);
      if (parsed.length < 2) throw new Error('need at least 2 cases.');
      setRows(parsed);
      setFileName(file.name);
    } catch (e) {
      setRows(null);
      setError(`Could not read probabilities: ${(e as Error).message}`);
    }
  }

  const result = useMemo(() => {
    if (!rows) return null;
    try {
      const nu = buildNu(nuKind, betaA, betaB, centers, width);
      const y = rows.map((r) => r.label);
      const a = rows.map((r) => r.scoreA);
      const b = rows.map((r) => r.scoreB);
      const cmp = compareThresholdWeightedScores(a, b, y, nu, { seed: 20240501 });
      const grid = thresholdGrid(0.01, 0.99, 0.01);
      const da = decisionCurve(a, y, grid);
      const db = decisionCurve(b, y, grid);
      return { cmp, da, db, error: null as string | null };
    } catch (e) {
      return { cmp: null, da: [], db: [], error: (e as Error).message };
    }
  }, [rows, nuKind, betaA, betaB, centers, width]);

  const yMax = result && result.da.length ? Math.max(0.05, ...result.da.map((p) => p.treatAll), ...result.da.map((p) => p.netBenefit)) : 1;

  return (
    <div className="space-y-2 border-t border-slate-100 pt-2 dark:border-slate-800">
      <div className="font-medium text-tamias-ink dark:text-slate-100">Decision-aware scoring</div>
      <div className="text-slate-500 dark:text-slate-400">
        Per-case probabilities for two models (CSV: <code>caseId,label,scoreA,scoreB</code>). Scores each model on
        the decisions it would drive: lower S_ν is better; uniform weighting equals half the Brier score.
      </div>
      <label className="block text-slate-500 dark:text-slate-400">
        Probabilities file (.csv / .tsv)
        <input
          type="file"
          accept=".csv,.tsv,.txt,text/csv"
          aria-label="Per-case probabilities file"
          className="mt-0.5 block w-full text-xs"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />
      </label>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-slate-500 dark:text-slate-400">
          Threshold weighting
          <select value={nuKind} onChange={(e) => setNuKind(e.target.value as NuKind)} className={SELECT}>
            <option value="kernels">Around clinical thresholds</option>
            <option value="beta">Beta(a, b)</option>
            <option value="uniform">Uniform (Brier / 2)</option>
          </select>
        </label>
        {nuKind === 'beta' && (
          <>
            <label className="text-slate-500 dark:text-slate-400">
              a
              <input type="number" min={0.1} step={0.5} value={betaA} onChange={(e) => setBetaA(Number(e.target.value))} className={NUM} />
            </label>
            <label className="text-slate-500 dark:text-slate-400">
              b
              <input type="number" min={0.1} step={0.5} value={betaB} onChange={(e) => setBetaB(Number(e.target.value))} className={NUM} />
            </label>
          </>
        )}
        {nuKind === 'kernels' && (
          <>
            <label className="text-slate-500 dark:text-slate-400">
              Thresholds
              <input
                type="text"
                value={centers}
                onChange={(e) => setCenters(e.target.value)}
                className="mt-0.5 block w-24 rounded border border-slate-300 px-1 dark:border-slate-600 dark:bg-slate-800"
              />
            </label>
            <label className="text-slate-500 dark:text-slate-400">
              Width (SD)
              <input type="number" min={0.005} step={0.005} value={width} onChange={(e) => setWidth(Number(e.target.value))} className={NUM} />
            </label>
          </>
        )}
      </div>
      {error && <div className="text-red-500">{error}</div>}
      {!rows && !error && <div className="text-slate-400">Load a probabilities file to see S_ν and the decision curve.</div>}
      {result?.error && <div className="text-red-500">{result.error}</div>}
      {rows && result?.cmp && (
        <div className="space-y-2">
          <div className="rounded border border-slate-200 bg-slate-50 px-2 py-1 text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300">
            <div>
              {fileName}: {result.cmp.n} cases · S_ν A {fmt(result.cmp.scoreA, 4)} · S_ν B {fmt(result.cmp.scoreB, 4)}
            </div>
            <div>
              A − B {fmt(result.cmp.meanDiff, 4)}, 95% bootstrap CI [{fmt(result.cmp.ciLow, 4)}, {fmt(result.cmp.ciHigh, 4)}],
              p {fmtP(result.cmp.bootstrapP)} (paired t p {fmtP(result.cmp.t.pTwoSided)})
            </div>
            <div className="font-semibold">
              {result.cmp.ciHigh < 0
                ? 'Model A has the lower decision loss.'
                : result.cmp.ciLow > 0
                  ? 'Model B has the lower decision loss.'
                  : 'No clear difference in decision loss.'}
            </div>
          </div>
          <div>
            <div className="text-slate-500 dark:text-slate-400">Decision curve (net benefit vs threshold probability)</div>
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
            <div className="flex gap-3 text-[10px] text-slate-500 dark:text-slate-400">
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
  const [metric, setMetric] = useState<CompareMetric>('dice');
  const [mode, setMode] = useState<'all-pairs' | 'vs-baseline'>('all-pairs');
  const [baseline, setBaseline] = useState('');
  const [adjust, setAdjust] = useState<Adjustment>('holm');
  const [alpha, setAlpha] = useState(0.05);
  const [margin, setMargin] = useState(0);
  const [excluded, setExcluded] = useState<Set<string>>(new Set());

  const meta = COMPARE_METRICS.find((m) => m.key === metric)!;
  const maps = useMemo(() => metricMapsByModel(records, metric), [records, metric]);
  const allModels = useMemo(() => [...maps.keys()].sort(), [maps]);
  const models = useMemo(() => allModels.filter((m) => !excluded.has(m)), [allModels, excluded]);
  const base = models.includes(baseline) ? baseline : (models[0] ?? '');

  const { lb, error } = useMemo(() => {
    if (models.length < 2) return { lb: null, error: null };
    try {
      return {
        lb: pairedLeaderboard(
          models.map((id) => ({ id, values: maps.get(id)! })),
          { mode, baseline: base, higherIsBetter: meta.higherIsBetter, alpha, adjust, equivalenceMargin: margin },
        ),
        error: null,
      };
    } catch (e) {
      return { lb: null, error: (e as Error).message };
    }
  }, [maps, models, mode, base, meta.higherIsBetter, alpha, adjust, margin]);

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
      <div className="text-slate-500 dark:text-slate-400">
        Paired t-test on per-case differences, matched by case id. For cross-validation folds use the corrected
        tests above instead.
      </div>

      <div className="grid grid-cols-2 gap-1">
        <label className="text-slate-500 dark:text-slate-400">
          Metric
          <select value={metric} onChange={(e) => setMetric(e.target.value as CompareMetric)} className={SELECT}>
            {COMPARE_METRICS.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label} ({m.higherIsBetter ? 'higher' : 'lower'} is better)
              </option>
            ))}
          </select>
        </label>
        <label className="text-slate-500 dark:text-slate-400">
          Comparisons
          <select value={mode} onChange={(e) => setMode(e.target.value as 'all-pairs' | 'vs-baseline')} className={SELECT}>
            <option value="all-pairs">All pairs</option>
            <option value="vs-baseline">Each model vs baseline</option>
          </select>
        </label>
        {mode === 'vs-baseline' && (
          <label className="text-slate-500 dark:text-slate-400">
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
        <label className="text-slate-500 dark:text-slate-400">
          Multiplicity
          <select value={adjust} onChange={(e) => setAdjust(e.target.value as Adjustment)} className={SELECT}>
            <option value="holm">Holm (family-wise)</option>
            <option value="bh">Benjamini–Hochberg (FDR)</option>
            <option value="none">None</option>
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="text-slate-500 dark:text-slate-400">
          α
          <input type="number" min={0.001} max={0.2} step={0.01} value={alpha} onChange={(e) => setAlpha(Number(e.target.value))} className={NUM} />
        </label>
        <label className="text-slate-500 dark:text-slate-400">
          Equivalence margin ± (0 = off)
          <input type="number" min={0} step={0.01} value={margin} onChange={(e) => setMargin(Math.max(0, Number(e.target.value)))} className={NUM} />
        </label>
      </div>

      {allModels.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {allModels.map((m) => (
            <label key={m} className="flex items-center gap-1 text-slate-600 dark:text-slate-300">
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
        lb && <LeaderboardTables lb={lb} margin={margin} />
      )}

      <DecisionSection />
      <div className="flex items-center gap-1 text-[10px] text-slate-400">
        <FileUp className="h-3 w-3" /> Files are read on this device only.
      </div>
    </section>
  );
}
