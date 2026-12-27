/**
 * Classification benchmark sub-panel (doc §5 classification metrics + plots).
 * Import per-case labels + scores (CSV/JSON), pick a decision threshold, and see
 * AUROC/AUPRC/sens/spec/PPV/NPV/F1/Brier/ECE plus ROC, PR, calibration, and a
 * confusion matrix — all computed locally. "Save as benchmark run" stores the
 * per-case labels and scores under a model name, so paired comparisons
 * (decision-aware scoring, calibration) can use them later.
 */

import { useRef, useState } from 'react';
import { Upload, Save } from 'lucide-react';
import { parseLabelFile, ScoreColumnError, toLabelsAndScores, type CaseLabel } from '../lib/datasets/labels';
import { classificationMetrics, thresholdTable, youdenOptimal, type ClassificationMetrics, type ThresholdRow } from '../lib/metrics/classification';
import { rocCurve, prCurve, calibrationCurve, confusionCounts } from '../lib/plots/curves';
import { LineChart, ConfusionMatrix } from './plots/Plots';
import { Button } from './ui/Button';
import { EmptyState, EmptyStateActions } from './ui/EmptyState';
import { exampleResultsFile } from '../lib/benchmark/example-results';
import { LABELS_TEMPLATE } from '../lib/ui/templates';
import { FilePicker } from './ui/FilePicker';
import { Field, Input, Select } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { count } from '../lib/ui/format';
import { useBenchmarkStore } from '../lib/state/benchmarkStore';
import { appendRecord } from '../lib/benchmark/store';
import { classificationRunRecord } from '../lib/eval/compare-records';
import { Term } from './ui/Term';
import { CHOSEN_ON_THESE_CASES, countedRateText, operatingPoint, type OperatingPoint } from '../lib/metrics/operating-point';

function fmt(n: number, d = 3): string {
  return Number.isFinite(n) ? n.toFixed(d) : 'n/a';
}

/**
 * Operating points over a grid of thresholds, plus the one that maximises
 * Youden's J over the observed scores. "Use" moves the threshold slider there.
 * Every row is computed on the same cases it would be used on, so a threshold
 * picked here is labelled as chosen on these cases (optimistic).
 */
function ThresholdTable({ rows, youden, onUse }: { rows: ThresholdRow[]; youden: ThresholdRow; onUse(t: number): void }) {
  const row = (r: ThresholdRow, label: string, key: string) => (
    <Tr key={key}>
      <Td>{label}</Td>
      <Td numeric>{fmt(r.sensitivity)}</Td>
      <Td numeric>{fmt(r.specificity)}</Td>
      <Td numeric>{fmt(r.ppv)}</Td>
      <Td numeric>{fmt(r.npv)}</Td>
      <Td numeric>{fmt(r.f1)}</Td>
      <Td numeric>{fmt(r.youdenJ)}</Td>
      <Td numeric>
        <Button variant="ghost" size="xs" onClick={() => onUse(r.threshold)} aria-label={`Use threshold ${r.threshold}`}>
          Use
        </Button>
      </Td>
    </Tr>
  );
  return (
    <Table aria-label="Threshold table">
      <THead>
        <tr>
          <Th>Threshold</Th>
          <Th numeric>
            <Term id="sensitivity">Sensitivity</Term>
          </Th>
          <Th numeric>
            <Term id="specificity">Specificity</Term>
          </Th>
          <Th numeric>
            <Term id="ppv">PPV</Term>
          </Th>
          <Th numeric>
            <Term id="npv">NPV</Term>
          </Th>
          <Th numeric>
            <Term id="f1">F1</Term>
          </Th>
          <Th numeric>
            <Term id="youden-j">Youden J</Term>
          </Th>
          <Th>
            <span className="sr-only">Actions</span>
          </Th>
        </tr>
      </THead>
      <tbody>
        {rows.map((r) => row(r, r.threshold.toFixed(2), String(r.threshold)))}
        {row(youden, `${youden.threshold.toFixed(3)} (highest Youden J): ${CHOSEN_ON_THESE_CASES}`, 'youden')}
      </tbody>
    </Table>
  );
}

/**
 * Sensitivity, specificity, PPV and NPV at the threshold, each with its Wilson
 * 95% CI and x of n, and the prevalence PPV and NPV depend on.
 */
function OperatingPointTable({ point, threshold, chosenHere }: { point: OperatingPoint; threshold: number; chosenHere: boolean }) {
  const rows = ['sensitivity', 'specificity', 'ppv', 'npv'] as const;
  const names = { sensitivity: 'Sensitivity', specificity: 'Specificity', ppv: 'PPV', npv: 'NPV' } as const;
  return (
    <div className="space-y-1">
      <Table aria-label="At this threshold">
        <THead>
          <tr>
            <Th>At threshold {threshold.toFixed(2)}</Th>
            <Th numeric>Estimate (95% CI), x of n</Th>
          </tr>
        </THead>
        <tbody>
          {rows.map((key) => (
            <Tr key={key}>
              <Td>
                <Term id={key}>{names[key]}</Term>
              </Td>
              <Td numeric>{countedRateText(point[key])}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      <p className="text-caption text-muted" data-testid="classify-prevalence">
        Prevalence in these cases {countedRateText(point.prevalence)}. PPV and NPV hold only at this prevalence.
        {chosenHere ? ` The threshold was ${CHOSEN_ON_THESE_CASES}: expect lower values on new cases.` : ''}
      </p>
    </div>
  );
}

/** Threshold table and Youden point; null when a score is not finite or a label is not 0/1. */
function thresholdViews(labels: number[], scores: number[]): { table: ThresholdRow[] | null; youden: ThresholdRow | null } {
  try {
    return { table: thresholdTable(labels, scores), youden: youdenOptimal(labels, scores) };
  } catch {
    return { table: null, youden: null };
  }
}

export function BenchmarkClassifyPanel() {
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<CaseLabel[]>([]);
  const [threshold, setThreshold] = useState(0.5);
  // Moved by the slider or a "Use" button: picked on the cases it is scored on.
  const [chosenHere, setChosenHere] = useState(false);
  const [metrics, setMetrics] = useState<ClassificationMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [sourceName, setSourceName] = useState<string>('');
  const [runName, setRunName] = useState('');
  const [saved, setSaved] = useState<string | null>(null);
  // Numeric columns to choose from when the file has no column named "score".
  const [scoreChoices, setScoreChoices] = useState<string[]>([]);
  const [scoreColumn, setScoreColumn] = useState('');
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);

  async function onSave() {
    setError(null);
    setSaved(null);
    const name = runName.trim();
    if (!profileId) return;
    if (!name) {
      setError('Enter a model name to save this run.');
      return;
    }
    try {
      const record = classificationRunRecord({
        profileId,
        appVersion: __APP_VERSION__,
        modelName: name,
        datasetName: sourceName,
        cases: rows.map((r) => ({ caseId: r.caseId, label: r.label, score: r.score, ...(r.patientId ? { patientId: r.patientId } : {}) })),
        threshold,
        id: crypto.randomUUID(),
        createdAt: new Date().toISOString(),
      });
      await appendRecord(profileId, record);
      setRecords([...records, record]);
      setSaved(`Saved ${count(rows.length, 'case')} as ${name}@run. It is now available under Decision-aware scoring.`);
    } catch (e) {
      setError(`Could not save run: ${(e as Error).message}`);
    }
  }

  async function onImport(column = scoreColumn, f = file) {
    setError(null);
    if (!f) {
      setError('Pick a CSV or JSON file of case labels and scores (caseId, label, score).');
      return;
    }
    try {
      const parsed = await parseLabelFile(f.name, new Uint8Array(await f.arrayBuffer()), column ? { scoreColumn: column } : {});
      setRows(parsed);
      setSourceName(column ? `${f.name} (${column})` : f.name);
      setSaved(null);
      if (column && !runName.trim()) setRunName(column);
      recompute(parsed, threshold);
    } catch (e) {
      setRows([]);
      setMetrics(null);
      if (e instanceof ScoreColumnError && e.candidates.length > 0) {
        // Never score the label: ask which column holds the model's score.
        setScoreChoices(e.candidates);
        setScoreColumn(e.candidates[0]!);
        return;
      }
      setError(`Could not parse labels: ${(e as Error).message}`);
    }
  }

  function onPickFile(f: File | null) {
    setFile(f);
    setScoreChoices([]);
    setScoreColumn('');
  }

  /** The bundled example has a score column per model, so it opens the column choice. */
  /** The score-column choice the example asks for: focus lands here after it loads. */
  const scoreGroup = useRef<HTMLDivElement>(null);
  async function onExample() {
    const ex = exampleResultsFile('classification');
    const f = new File([new TextDecoder().decode(ex.bytes)], ex.name, { type: 'text/csv' });
    onPickFile(f);
    await onImport('', f);
  }

  function recompute(data: CaseLabel[], t: number) {
    if (data.length === 0) {
      setMetrics(null);
      return;
    }
    try {
      const { labels, scores } = toLabelsAndScores(data);
      setMetrics(classificationMetrics(labels, scores, t));
    } catch (e) {
      setError((e as Error).message);
      setMetrics(null);
    }
  }

  function onThreshold(t: number) {
    setThreshold(t);
    setChosenHere(true);
    if (rows.length > 0) recompute(rows, t);
  }

  const derived =
    rows.length > 0
      ? (() => {
          const { labels, scores } = toLabelsAndScores(rows);
          return {
            roc: rocCurve(labels, scores),
            pr: prCurve(labels, scores),
            cal: calibrationCurve(labels, scores),
            cm: confusionCounts(labels, scores, threshold),
            point: operatingPoint(confusionCounts(labels, scores, threshold)),
            ...thresholdViews(labels, scores),
          };
        })()
      : null;

  const empty = !file && rows.length === 0;

  return (
    <section className="space-y-2">
      {/* The picker stays mounted (and keeps focus) while the copy around it changes. */}
      {empty && (
        <EmptyState compact title="Score a classifier">
          A label and a score per case give AUROC, calibration and a confusion matrix.
        </EmptyState>
      )}
      <FilePicker
        label="Labels and scores"
        help={
          empty
            ? undefined
            : 'Columns caseId, label (0 or 1) and a score; optional patientId. With several score columns you pick one.'
        }
        accept=".csv,.tsv,.txt,.xlsx,.json,text/csv,application/json"
        onFiles={(f) => onPickFile(f[0] ?? null)}
        chosen={file?.name ?? null}
      />
      {empty && <EmptyStateActions example={{ onLoad: onExample, focusTarget: () => scoreGroup.current }} template={{ file: LABELS_TEMPLATE }} />}
      {scoreChoices.length > 0 && (
        <div
          ref={scoreGroup}
          tabIndex={-1}
          className="space-y-2 rounded-sm border border-line bg-raised p-2"
          role="group"
          aria-label="Choose the score column"
        >
          <p className="text-body-sm text-muted">
            This file has no column named score. Choose the column that holds the model&apos;s score; the label is never
            used as a score.
          </p>
          <Field label="Score column" className="w-56">
            <Select value={scoreColumn} onChange={(e) => setScoreColumn(e.target.value)} aria-label="Score column">
              {scoreChoices.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          </Field>
        </div>
      )}
      {file && (
        <Button onClick={() => void onImport()}>
          <Upload /> {scoreChoices.length > 0 ? `Import with ${scoreColumn}` : 'Import labels'}
        </Button>
      )}

      {rows.length > 0 && (
        <>
          <div className="text-muted">
            {sourceName}: {count(rows.length, 'case')}, {rows.filter((r) => r.label === 1).length} positive
          </div>
          <label className="flex items-center gap-2 text-body-sm text-muted">
            <span className="w-28 shrink-0 tabular-nums">Threshold {threshold.toFixed(2)}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={threshold}
              onChange={(e) => onThreshold(Number(e.target.value))}
              className="flex-1"
            />
          </label>
          {chosenHere && (
            <p className="text-caption text-warning" data-testid="threshold-chosen-here">
              Threshold {CHOSEN_ON_THESE_CASES}. Fix it before scoring, or score it on other cases.
            </p>
          )}
          {profileId && (
            <div className="flex flex-wrap items-end gap-2">
              <Field label="Model name" className="w-44">
                <Input
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                  aria-label="Model name for saved run"
                />
              </Field>
              <Button onClick={() => void onSave()}>
                <Save /> Save as benchmark run
              </Button>
            </div>
          )}
          {saved && <InlineMessage tone="success" role="status">{saved}</InlineMessage>}
        </>
      )}

      {metrics && derived && (
        <>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-body-sm text-muted sm:grid-cols-5">
            <span>AUROC <b className="font-semibold tabular-nums text-fg">{fmt(metrics.auroc)}</b></span>
            <span>AUPRC <b className="font-semibold tabular-nums text-fg">{fmt(metrics.auprc)}</b></span>
            <span>F1 <span className="tabular-nums text-fg">{fmt(metrics.f1)}</span></span>
            <span>Accuracy <span className="tabular-nums text-fg">{fmt(metrics.accuracy)}</span></span>
            <span>Brier score <span className="tabular-nums text-fg">{fmt(metrics.brier)}</span></span>
            <span>ECE <span className="tabular-nums text-fg">{fmt(metrics.ece)}</span></span>
          </div>
          <OperatingPointTable point={derived.point} threshold={threshold} chosenHere={chosenHere} />
          <div className="grid gap-4 [grid-template-columns:repeat(auto-fill,minmax(260px,1fr))]">
            <figure className="min-w-0 space-y-1">
              <figcaption className="text-body-sm font-medium text-fg">ROC curve (AUC {fmt(derived.roc.auc, 2)})</figcaption>
              <LineChart
                series={[{ label: 'ROC', points: derived.roc.points, color: 1 }]}
                xLabel="False positive rate"
                yLabel="True positive rate"
                width={300}
                height={280}
                diagonal
              />
            </figure>
            <figure className="min-w-0 space-y-1">
              <figcaption className="text-body-sm font-medium text-fg">Precision-recall (AP {fmt(derived.pr.ap, 2)})</figcaption>
              <LineChart
                series={[{ label: 'Precision-recall', points: derived.pr.points, color: 3 }]}
                xLabel="Recall"
                yLabel="Precision"
                width={300}
                height={280}
              />
            </figure>
            <figure className="min-w-0 space-y-1">
              <figcaption className="text-body-sm font-medium text-fg">Calibration</figcaption>
              <LineChart
                series={[
                  { label: 'Perfect calibration', points: derived.cal.perfect, color: 'ref', dash: true },
                  { label: 'Observed', points: derived.cal.points, color: 2 },
                ]}
                xLabel="Predicted probability"
                yLabel="Observed frequency"
                width={300}
                height={280}
              />
            </figure>
            <figure className="min-w-0 space-y-1">
              <figcaption className="text-body-sm font-medium text-fg">Confusion at threshold {threshold.toFixed(2)}</figcaption>
              <ConfusionMatrix tp={derived.cm.tp} fp={derived.cm.fp} fn={derived.cm.fn} tn={derived.cm.tn} />
            </figure>
          </div>
          {derived.table && derived.youden && <ThresholdTable rows={derived.table} youden={derived.youden} onUse={onThreshold} />}
        </>
      )}

      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
    </section>
  );
}
