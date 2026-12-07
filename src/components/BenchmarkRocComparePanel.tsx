/**
 * AUROC / paired-classifier comparison of two models from imported per-case
 * scores. Runs DeLong's test (the medical-imaging standard for comparing two
 * correlated ROC AUCs) and McNemar's test (paired correct/incorrect at a
 * threshold). Import a CSV of caseId,label,score for each model. All local.
 */

import { useState } from 'react';
import { GitCompare } from 'lucide-react';
import { parseLabelFile, type CaseLabel } from '../lib/datasets/labels';
import { deLongTest, type DeLongResult } from '../lib/stats/roc-compare';
import { mcNemarTest, type McNemarResult } from '../lib/stats/paired-tests';
import { ActionButton } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Field, Input } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { count } from '../lib/ui/format';

function fmt(n: number, d = 4): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

async function readLabels(f: File | null): Promise<CaseLabel[] | null> {
  if (!f) return null;
  return parseLabelFile(f.name, new Uint8Array(await f.arrayBuffer()));
}

export function BenchmarkRocComparePanel() {
  const [fileA, setFileA] = useState<File | null>(null);
  const [fileB, setFileB] = useState<File | null>(null);
  const [threshold, setThreshold] = useState(0.5);
  const [delong, setDelong] = useState<DeLongResult | null>(null);
  const [mcnemar, setMcnemar] = useState<McNemarResult | null>(null);
  const [nPaired, setNPaired] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setError(null);
    setDelong(null);
    setMcnemar(null);
    try {
      const a = await readLabels(fileA);
      const b = await readLabels(fileB);
      if (!a || !b) {
        setError('Choose a scores file for both models.');
        return;
      }
      const bByCase = new Map(b.map((r) => [r.caseId, r]));
      const labels: number[] = [];
      const sA: number[] = [];
      const sB: number[] = [];
      for (const ra of a) {
        const rb = bByCase.get(ra.caseId);
        if (!rb || ra.score === undefined || rb.score === undefined) continue;
        labels.push(ra.label);
        sA.push(ra.score);
        sB.push(rb.score);
      }
      setNPaired(labels.length);
      if (labels.length < 2) {
        setError('Fewer than 2 cases share an ID and have a score in both files.');
        return;
      }
      setDelong(deLongTest(labels, sA, sB));
      const correctA = sA.map((s, i) => ((s >= threshold ? 1 : 0) === labels[i] ? 1 : 0));
      const correctB = sB.map((s, i) => ((s >= threshold ? 1 : 0) === labels[i] ? 1 : 0));
      setMcnemar(mcNemarTest(correctA, correctB));
    } catch (e) {
      setError(`Could not compare: ${(e as Error).message}`);
    }
  }

  return (
    <section className="space-y-2 text-body-sm">
      <div className="text-muted">
        Import <code>caseId,label,score</code> for two classifiers to compare their ROC AUCs (DeLong) and paired accuracy (McNemar).
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <FilePicker label="Model A scores" accept=".csv,.tsv,.txt,.xlsx,.json" onFiles={(f) => setFileA(f[0] ?? null)} />
        <FilePicker label="Model B scores" accept=".csv,.tsv,.txt,.xlsx,.json" onFiles={(f) => setFileB(f[0] ?? null)} />
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="McNemar threshold" className="w-36">
          <Input
            type="number"
            step={0.05}
            min={0}
            max={1}
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          />
        </Field>
        <ActionButton onClick={() => void run()} disabled={!fileA || !fileB} reason="Choose both scores files first.">
          <GitCompare /> Compare
        </ActionButton>
      </div>

      {delong && (
        <div className="space-y-1 rounded-sm border border-line bg-raised px-3 py-2 tabular-nums text-fg">
          <div className="text-muted">
            {count(nPaired ?? 0, 'paired case')}: {delong.nPos} positive, {delong.nNeg} negative
          </div>
          <div>
            AUC A {fmt(delong.auc1)} ({Math.round(delong.confLevel * 100)}% CI {fmt(delong.auc1Ci[0], 3)} to{' '}
            {fmt(delong.auc1Ci[1], 3)}), AUC B {fmt(delong.auc2)} ({fmt(delong.auc2Ci[0], 3)} to {fmt(delong.auc2Ci[1], 3)})
          </div>
          <div className="font-medium">
            ΔAUC (A − B) {fmt(delong.aucDiff)}, {Math.round(delong.confLevel * 100)}% CI {fmt(delong.ciLow)} to{' '}
            {fmt(delong.ciHigh)}
          </div>
          <div className="text-muted">
            {delong.test}: z = {fmt(delong.z, 3)}, p = {fmt(delong.pValue)}
          </div>
          {mcnemar && (
            <div>
              McNemar: {count(mcnemar.b, 'case')} right only for A, {mcnemar.c} right only for B, p = {fmt(mcnemar.pValue)}
            </div>
          )}
          <div className={delong.significant ? 'font-semibold text-success' : 'font-semibold'}>
            {delong.significant
              ? 'The AUROC difference is significant at α = 0.05.'
              : 'The AUROC difference is not significant at α = 0.05.'}
          </div>
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </section>
  );
}
