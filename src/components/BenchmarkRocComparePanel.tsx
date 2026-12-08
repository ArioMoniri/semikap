/**
 * AUROC / paired-classifier comparison of two models from imported per-case
 * scores. Runs DeLong's test (the medical-imaging standard for comparing two
 * correlated ROC AUCs) and McNemar's test (paired correct/incorrect at a
 * threshold). Scores come from one file per model (caseId,label,score), or from
 * one file with a score column per model (caseId,label,scoreA,scoreB), such as
 * the bundled example. All local.
 */

import { useState } from 'react';
import { Download, GitCompare } from 'lucide-react';
import { pairScoresByCase, parseLabelCsv, parseLabelFile, scoreColumnCandidates } from '../lib/datasets/labels';
import { readTableFile, type Table } from '../lib/stats/table-import';
import { exampleResultsFile } from '../lib/benchmark/example-results';
import { deLongTest, type DeLongResult } from '../lib/stats/roc-compare';
import { mcNemarTest, type McNemarResult } from '../lib/stats/paired-tests';
import { Button } from './ui/Button';
import { OptionsSummary } from './ui/OptionsSummary';
import { aurocOptions } from '../lib/ui/options-summary';
import { LABELS_TEMPLATE, PROBABILITIES_TEMPLATE } from '../lib/ui/templates';
import { downloadText } from '../lib/ui/download';
import { FilePicker } from './ui/FilePicker';
import { Field, Input, Select } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { Segmented } from './ui/Tabs';
import { count } from '../lib/ui/format';

function fmt(n: number, d = 4): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

type Source = 'one-file' | 'two-files';

const SOURCES = [
  { id: 'one-file', label: 'One file, two score columns' },
  { id: 'two-files', label: 'One file per model' },
] as const;

async function bytesOf(f: File): Promise<Uint8Array> {
  return new Uint8Array(await f.arrayBuffer());
}

export function BenchmarkRocComparePanel() {
  const [source, setSource] = useState<Source>('one-file');
  const [fileA, setFileA] = useState<File | null>(null);
  const [fileB, setFileB] = useState<File | null>(null);
  // One-file mode: the table, its name, its numeric columns and the two picked.
  const [table, setTable] = useState<{ name: string; table: Table; columns: string[] } | null>(null);
  const [colA, setColA] = useState('');
  const [colB, setColB] = useState('');
  const [threshold, setThreshold] = useState(0.5);
  const [delong, setDelong] = useState<DeLongResult | null>(null);
  const [mcnemar, setMcnemar] = useState<McNemarResult | null>(null);
  const [paired, setPaired] = useState<{ n: number; onlyA: number; onlyB: number; nameA: string; nameB: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  function clearResult() {
    setDelong(null);
    setMcnemar(null);
    setPaired(null);
    setError(null);
  }

  async function loadTable(file: { name: string; bytes: Uint8Array }) {
    clearResult();
    setTable(null);
    try {
      const t = await readTableFile(file.name, file.bytes);
      const columns = scoreColumnCandidates(t);
      if (columns.length < 2) {
        setError(
          `${file.name} has ${columns.length === 0 ? 'no numeric score columns' : `one numeric score column (${columns[0]})`}; one-file mode needs a score column for each model, such as scoreA and scoreB. Columns in this file: ${t.header.join(', ')}.`,
        );
        return;
      }
      setTable({ name: file.name, table: t, columns });
      setColA(columns[0]!);
      setColB(columns[1]!);
    } catch (e) {
      setError(`Could not read ${file.name}: ${(e as Error).message}`);
    }
  }

  async function run() {
    clearResult();
    try {
      let a;
      let b;
      let nameA: string;
      let nameB: string;
      if (source === 'one-file') {
        if (!table) return;
        if (colA === colB) {
          setError('Choose two different score columns.');
          return;
        }
        a = parseLabelCsv(table.table, { scoreColumn: colA });
        b = parseLabelCsv(table.table, { scoreColumn: colB });
        nameA = colA;
        nameB = colB;
      } else {
        if (!fileA || !fileB) return;
        a = await parseLabelFile(fileA.name, await bytesOf(fileA));
        b = await parseLabelFile(fileB.name, await bytesOf(fileB));
        nameA = fileA.name;
        nameB = fileB.name;
      }
      const p = pairScoresByCase(a, b);
      if (p.caseIds.length < 2) {
        setError(
          p.caseIds.length === 0
            ? 'No case ID appears for both models; at least 2 shared cases are needed.'
            : 'Only 1 case appears for both models; at least 2 shared cases are needed.',
        );
        return;
      }
      setPaired({ n: p.caseIds.length, onlyA: p.onlyA.length, onlyB: p.onlyB.length, nameA, nameB });
      setDelong(deLongTest(p.labels, p.scoresA, p.scoresB));
      const correctA = p.scoresA.map((s, i) => ((s >= threshold ? 1 : 0) === p.labels[i] ? 1 : 0));
      const correctB = p.scoresB.map((s, i) => ((s >= threshold ? 1 : 0) === p.labels[i] ? 1 : 0));
      setMcnemar(mcNemarTest(correctA, correctB));
    } catch (e) {
      setError(`Could not compare: ${(e as Error).message}`);
    }
  }

  const ready = source === 'one-file' ? table !== null : fileA !== null && fileB !== null;
  const reason =
    source === 'one-file'
      ? 'Choose a file with two score columns, or load the example.'
      : !fileA && !fileB
        ? 'Choose a scores file for each model.'
        : `Choose the scores file for model ${fileA ? 'B' : 'A'}.`;
  const template = source === 'one-file' ? PROBABILITIES_TEMPLATE : LABELS_TEMPLATE;

  return (
    <section className="space-y-2 text-body-sm">
      <div className="text-muted">
        Compare two classifiers&apos; ROC AUCs (DeLong) and their paired accuracy at a threshold (McNemar), case by case.
      </div>
      <Segmented
        label="Scores source"
        items={SOURCES}
        value={source}
        onChange={(s) => {
          setSource(s);
          clearResult();
        }}
      />
      {source === 'one-file' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-end gap-2">
            <FilePicker
              label="Scores file"
              inputLabel="Scores file with two score columns"
              help="caseId, label and one score column per model (for example scoreA, scoreB); patientId optional."
              accept=".csv,.tsv,.txt,.xlsx"
              chosen={table?.name ?? null}
              onFiles={(f) => {
                const file = f[0];
                if (file) void bytesOf(file).then((bytes) => loadTable({ name: file.name, bytes }));
              }}
            />
            <Button variant="ghost" size="sm" onClick={() => void loadTable(exampleResultsFile('classification'))}>
              Load example
            </Button>
          </div>
          {table && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label="Model A score column">
                <Select value={colA} onChange={(e) => setColA(e.target.value)}>
                  {table.columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Model B score column">
                <Select value={colB} onChange={(e) => setColB(e.target.value)}>
                  {table.columns.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
          )}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <FilePicker
            label="Model A scores"
            help="caseId, label, score."
            accept=".csv,.tsv,.txt,.xlsx,.json"
            onFiles={(f) => setFileA(f[0] ?? null)}
          />
          <FilePicker
            label="Model B scores"
            help="caseId, label, score."
            accept=".csv,.tsv,.txt,.xlsx,.json"
            onFiles={(f) => setFileB(f[0] ?? null)}
          />
        </div>
      )}
      {ready ? (
        <>
          <OptionsSummary
            id="leaderboard.auroc"
            settings={aurocOptions({ threshold })}
            onReset={() => setThreshold(0.5)}
          >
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
          </OptionsSummary>
          <Button variant="primary" onClick={() => void run()}>
            <GitCompare /> Compare
          </Button>
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted">{reason}</p>
          <Button variant="ghost" size="sm" onClick={() => downloadText(template.name, template.text, template.type)}>
            <Download /> Download a template
          </Button>
        </div>
      )}

      {delong && paired && (
        <div className="space-y-1 rounded-sm border border-line bg-raised px-3 py-2 tabular-nums text-fg" aria-label="AUROC comparison result">
          <div className="text-muted">
            A = {paired.nameA}, B = {paired.nameB}. {count(paired.n, 'paired case')}: {delong.nPos} positive,{' '}
            {delong.nNeg} negative
            {paired.onlyA + paired.onlyB > 0 &&
              `; left out ${count(paired.onlyA, 'case')} only in A and ${paired.onlyB} only in B`}
            .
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
