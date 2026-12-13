/**
 * Statistical model comparison. Compares two models on a chosen metric — paired
 * by case — with a suite of significance tests appropriate for resampled/CV data
 * where a naïve paired t-test is invalid:
 *  - Corrected t-tests (Nadeau-Bengio: resampled / k-fold / repeated k-fold),
 *  - Wilcoxon signed-rank (non-parametric),
 *  - Permutation (sign-flip) test,
 *  - Bootstrap CI,
 *  - Bayesian correlated t-test with a ROPE (Benavoli 2017).
 * All local. See docs/benchmark/STATS.md.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Sigma } from 'lucide-react';
import { resampledTtest, kfoldTtest, repeatedKfoldTtest, pairedDifferences } from '../lib/stats/corrected-tests';
import { wilcoxonSignedRank, bootstrapDiffCI } from '../lib/stats/paired-tests';
import { runStats, StatsCancelled, type RunningStats } from '../lib/stats/stats-runner';
import { bayesianCorrelatedTtest, rhoFromSizes } from '../lib/stats/bayesian';
import type { BenchmarkRecord } from '../lib/benchmark/types';
import {
  compareClassificationRuns,
  compareMetricsFor,
  defaultCompareMetric,
  describeClassificationComparison,
  describePairs,
  pairedMetricValues,
  type CompareMetric,
} from '../lib/eval/compare-records';
import { Button } from './ui/Button';
import { Field, Input, Select } from './ui/Input';
import { formatP } from '../lib/ui/format';

type UITest = 'resampled' | 'kfold' | 'repeated-kfold' | 'wilcoxon' | 'permutation' | 'bootstrap' | 'bayesian';

const TESTS: { key: UITest; label: string }[] = [
  { key: 'resampled', label: 'Corrected t-test, resampled' },
  { key: 'kfold', label: 'Corrected t-test, k-fold cross-validation' },
  { key: 'repeated-kfold', label: 'Corrected t-test, repeated k-fold' },
  { key: 'wilcoxon', label: 'Wilcoxon signed-rank' },
  { key: 'permutation', label: 'Permutation (sign-flip)' },
  { key: 'bootstrap', label: 'Bootstrap CI' },
  { key: 'bayesian', label: 'Bayesian correlated t (ROPE)' },
];

function modelKey(r: BenchmarkRecord): string {
  return `${r.model.name}@${r.model.version}`;
}
function fmt(n: number, d = 4): string {
  return Number.isFinite(n) ? n.toFixed(d) : '—';
}

export function BenchmarkStatsPanel({ records }: { records: BenchmarkRecord[] }) {
  const models = useMemo(() => [...new Set(records.map(modelKey))].sort(), [records]);
  const [modelA, setModelA] = useState('');
  const [modelB, setModelB] = useState('');
  // Starts on the task's metric: Dice for segmentation, AUROC (DeLong) for classification runs.
  const metricOptions = useMemo(() => compareMetricsFor(records), [records]);
  const [picked, setMetric] = useState<CompareMetric | null>(null);
  const metric = picked && metricOptions.some((m) => m.key === picked) ? picked : defaultCompareMetric(records);
  const [test, setTest] = useState<UITest>('resampled');
  // No default resample sizes: they set the variance correction and must describe the user's own design.
  const [n1, setN1] = useState<number | ''>('');
  const [n2, setN2] = useState<number | ''>('');
  const [k, setK] = useState(10);
  const [r, setR] = useState(2);
  const [rope, setRope] = useState(0.01);
  const [lines, setLines] = useState<string[] | null>(null);
  const [sig, setSig] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The permutation test runs in the stats worker (issue #161); a new run or leaving the page stops it.
  const [running, setRunning] = useState<RunningStats<unknown> | null>(null);
  const current = useRef<RunningStats<unknown> | null>(null);
  useEffect(() => () => current.current?.cancel(), []);

  if (models.length < 2) {
    return (
      <section className="text-body-sm">
        <div className="text-subtle">Score at least two different models to run a significance test.</div>
      </section>
    );
  }

  const needsSizes = test === 'resampled' || test === 'repeated-kfold' || test === 'bayesian';
  const needsK = test === 'kfold' || test === 'repeated-kfold';

  function stop() {
    current.current?.cancel();
    current.current = null;
    setRunning(null);
  }

  function run() {
    stop();
    setError(null);
    setLines(null);
    setSig(null);
    const a = modelA || models[0]!;
    const b = modelB || models[1]!;
    if (a === b) {
      setError('Pick two different models.');
      return;
    }
    try {
      const pairs = pairedMetricValues(records, a, b, metric);
      if (pairs.unit === 'run') {
        // AUROC of stored classification runs is one value per run: compare the runs' cases with DeLong.
        setLines(describeClassificationComparison(compareClassificationRuns(records, a, b)));
        return;
      }
      const head = describePairs(pairs);
      const { diffs } = pairedDifferences(
        new Map(pairs.caseIds.map((id, i) => [id, pairs.a[i]!])),
        new Map(pairs.caseIds.map((id, i) => [id, pairs.b[i]!])),
      );
      if (needsSizes && (n1 === '' || n2 === '' || n1 < 1 || n2 < 1)) {
        setLines([head]);
        setError('Enter n₁ and n₂, the training and test set sizes of each resample: the correction depends on them.');
        return;
      }
      if (test === 'resampled') {
        const x = resampledTtest(diffs, Number(n1), Number(n2));
        setLines([head, `t ${fmt(x.t, 3)} · df ${x.df} · corrected p ${formatP(x.pValue)} · mean(A−B) ${fmt(x.meanDiff)}`]);
        setSig(x.significant);
      } else if (test === 'kfold') {
        const x = kfoldTtest(diffs, k);
        setLines([head, `t ${fmt(x.t, 3)} · df ${x.df} · corrected p ${formatP(x.pValue)} · mean(A−B) ${fmt(x.meanDiff)}`]);
        setSig(x.significant);
      } else if (test === 'repeated-kfold') {
        const x = repeatedKfoldTtest(diffs, k, r, Number(n1), Number(n2));
        setLines([head, `t ${fmt(x.t, 3)} · df ${x.df} · corrected p ${formatP(x.pValue)} · mean(A−B) ${fmt(x.meanDiff)}`]);
        setSig(x.significant);
      } else if (test === 'wilcoxon') {
        const x = wilcoxonSignedRank(diffs);
        setLines([head, `W ${fmt(x.statistic, 1)} · z ${fmt(x.z, 3)} · p ${formatP(x.pValue)} · n ${x.n}`]);
        setSig(x.significant);
      } else if (test === 'permutation') {
        const job = runStats({ kind: 'permutationTest', d: diffs });
        current.current = job;
        setRunning(job);
        const mine = () => current.current === job;
        job.result.then(
          (x) => {
            if (!mine()) return;
            current.current = null;
            setRunning(null);
            setLines([head, `mean(A−B) ${fmt(x.meanDiff)} · p ${formatP(x.pValue)} · ${x.method} (${x.iterations})`]);
            setSig(x.significant);
          },
          (e: unknown) => {
            if (!mine() || e instanceof StatsCancelled) return;
            current.current = null;
            setRunning(null);
            setError(e instanceof Error ? e.message : String(e));
          }
        );
      } else if (test === 'bootstrap') {
        const x = bootstrapDiffCI(diffs);
        setLines([head, `mean(A−B) ${fmt(x.meanDiff)} · 95% CI [${fmt(x.ciLow)}, ${fmt(x.ciHigh)}] · p ${formatP(x.pValue)}`]);
        setSig(x.significant);
      } else {
        const x = bayesianCorrelatedTtest(diffs, rhoFromSizes(Number(n1), Number(n2)), rope);
        setLines([
          head,
          `mean(A−B) ${fmt(x.meanDiff)} · ROPE ±${rope}`,
          `P(A worse) ${fmt(x.pLeft, 3)} · P(equivalent) ${fmt(x.pRope, 3)} · P(A better) ${fmt(x.pRight, 3)}`,
        ]);
        setSig(null); // Bayesian: no NHST significance flag
      }
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <section className="space-y-2 text-body-sm">
      <div className="text-muted">
        Corrected, non-parametric and Bayesian tests that stay valid on cross-validated or resampled data. Cases are paired by case ID.
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-2">
        <Field label="Model A">
          <Select value={modelA || models[0]} onChange={(e) => setModelA(e.target.value)}>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label="Model B">
          <Select value={modelB || models[1]} onChange={(e) => setModelB(e.target.value)}>
            {models.map((m) => <option key={m} value={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label="Metric">
          <Select value={metric} onChange={(e) => setMetric(e.target.value as CompareMetric)}>
            {metricOptions.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </Select>
        </Field>
        <Field label="Test">
          <Select value={test} onChange={(e) => setTest(e.target.value as UITest)}>
            {TESTS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </Select>
        </Field>
      </div>

      <div className="flex flex-wrap items-end gap-2">
        {needsSizes && (
          <>
            <Field label="n₁ (train)">
              <Input type="number" min={1} value={n1} placeholder="e.g. 90" onChange={(e) => setN1(e.target.value === '' ? '' : Number(e.target.value))} className="w-20 font-mono tabular-nums" />
            </Field>
            <Field label="n₂ (test)">
              <Input type="number" min={1} value={n2} placeholder="e.g. 10" onChange={(e) => setN2(e.target.value === '' ? '' : Number(e.target.value))} className="w-20 font-mono tabular-nums" />
            </Field>
          </>
        )}
        {needsK && (
          <Field label="k (folds)">
            <Input type="number" min={2} value={k} onChange={(e) => setK(Number(e.target.value))} className="w-16 font-mono tabular-nums" />
          </Field>
        )}
        {test === 'repeated-kfold' && (
          <Field label="r (repeats)">
            <Input type="number" min={1} value={r} onChange={(e) => setR(Number(e.target.value))} className="w-16 font-mono tabular-nums" />
          </Field>
        )}
        {test === 'bayesian' && (
          <Field label="ROPE ±">
            <Input type="number" step={0.005} min={0} value={rope} onChange={(e) => setRope(Number(e.target.value))} className="w-20 font-mono tabular-nums" />
          </Field>
        )}
        <Button onClick={run}><Sigma /> Run test</Button>
      </div>

      {running && (
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-muted" role="status">Running the permutation test…</span>
          <Button size="xs" variant="ghost" onClick={stop}>Cancel</Button>
        </div>
      )}

      {lines && (
        <div className={`space-y-0.5 rounded border px-2 py-1 ${sig === true ? 'border-line  text-success' : 'border-line bg-raised text-fg'}`}>
          {lines.map((l, i) => <div key={i}>{l}</div>)}
          {sig !== null && <div className="font-semibold">{sig ? 'Significant at α = 0.05' : 'Not significant at α = 0.05'}</div>}
        </div>
      )}
      {error && <div className="text-danger">{error}</div>}
    </section>
  );
}
