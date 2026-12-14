/**
 * Library › Datasets › a public dataset's Details › Run models (#192, S9;
 * ported from v0.16.2's CatalogBatchPanel): Library segmentation models,
 * S8's catalogue ensembles among them, over the dataset's cases in one
 * batch (lib/catalogue/batch.ts). Each case is downloaded from the IDC
 * open-data bucket when Run is pressed, checked against its pinned size and
 * checksums, read and scored on this device, and dropped before the next;
 * nothing is uploaded and nothing about the patient is kept.
 *
 * Choices: the models (one that has no liver label says why it cannot run),
 * how many cases (the first n, with the download size), surface distances.
 * While it runs: case n of N, its download, the model running, Stop (the
 * worker and its ONNX Runtime sessions end at once). A case or model that
 * fails is named by the case's number and the run goes on.
 *
 * Then: whole-liver and tumour Dice per case and model, the mask comparison
 * grid, the tables as a zip (Evaluate's report tables), and a link to
 * Evaluate › New comparison with this dataset: the results are saved to the
 * profile, so "Cases from a dataset" finds them. The grid's slices stay in
 * memory for this session only.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { Download, GitCompareArrows, Play, Square } from 'lucide-react';
import { saveRecords } from '../../lib/benchmark/batch-pair';
import { usable } from '../../lib/benchmark/many-models';
import { buildReportFiles, reportZip } from '../../lib/benchmark/report-tables';
import type { BenchmarkRecord } from '../../lib/benchmark/types';
import { catalogueModelProblem, runCatalogueBatch, type CatalogueCaseResult, type CatalogueFailure, type CatalogueProgress } from '../../lib/catalogue/batch';
import { caseBytes, type CatalogueDataset } from '../../lib/catalogue/datasets';
import { labelsByMaskName } from '../../lib/catalogue/mask-grid';
import type { DatasetEntry } from '../../lib/datasets/store';
import { loadTaskModel } from '../../lib/registry/library-actions';
import { useRegistry } from '../../lib/registry/useRegistry';
import { useAppStore } from '../../lib/state/store';
import { downloadBlob } from '../../lib/ui/download';
import { setupPath } from '../../lib/ui/evaluate-route';
import { count, formatBytes } from '../../lib/ui/format';
import { profileSalt } from '../../lib/workspace/profiles';
import { Button } from '../ui/Button';
import { Checkbox, Field, Input } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';
import { Sheet } from '../ui/Sheet';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { MaskCompareGrid } from './MaskCompareGrid';

interface RunOutcome {
  results: CatalogueCaseResult[];
  records: BenchmarkRecord[];
  failures: CatalogueFailure[];
  cancelled: boolean;
}

/** The last run of each Library dataset, for this session (slices are not stored). */
const lastRuns = new Map<string, RunOutcome>();

const fmt = (v: number | undefined) => (v === undefined || !Number.isFinite(v) ? '-' : v.toFixed(3));

function progressText(p: CatalogueProgress, cases: number, position: number): string {
  const head = `Case ${p.caseIndex} (${position} of ${cases})`;
  if (p.stage === 'download') return `${head}: downloading ${formatBytes(p.loaded ?? 0)} of ${formatBytes(p.bytes ?? 0)}`;
  return `${head}: running ${p.model ?? 'a model'}`;
}

export function CatalogueRunSheet({
  profileId,
  entry,
  dataset,
  onClose,
}: {
  profileId: string;
  entry: DatasetEntry;
  dataset: CatalogueDataset;
  onClose(): void;
}) {
  const registry = useRegistry();
  const backend = useAppStore((s) => s.backend);
  const models = useMemo(() => registry.filter((e) => e.task === 'segmentation'), [registry]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [caseCount, setCaseCount] = useState(String(Math.min(5, dataset.cases.length)));
  const [surface, setSurface] = useState(false);
  const [progress, setProgress] = useState<CatalogueProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<RunOutcome | null>(() => lastRuns.get(entry.id) ?? null);
  const [live, setLive] = useState<CatalogueCaseResult[]>([]);
  const abort = useRef<AbortController | null>(null);
  const running = progress !== null || abort.current !== null;

  // The sheet going away stops the run.
  useEffect(() => () => abort.current?.abort(), []);

  const n = Math.max(0, Math.min(dataset.cases.length, Math.floor(Number(caseCount)) || 0));
  const cases = useMemo(() => Array.from({ length: n }, (_, i) => i + 1), [n]);
  const bytes = cases.reduce((s, i) => s + caseBytes(dataset.cases[i - 1]!), 0);
  const problems = useMemo(() => new Map(models.map((m) => [m.hash, m.manifest ? catalogueModelProblem(m.manifest.output.labels) : null])), [models]);
  const reason =
    chosen.length === 0 ? 'Choose at least one model.' : n === 0 ? `Choose between 1 and ${dataset.cases.length} cases.` : null;

  async function start() {
    if (reason || running) return;
    const controller = new AbortController();
    abort.current = controller;
    setError(null);
    setOutcome(null);
    setLive([]);
    const results: CatalogueCaseResult[] = [];
    setProgress({ done: 0, total: n * chosen.length, caseIndex: 1, stage: 'download' });
    try {
      const out = await runCatalogueBatch({
        profileId,
        backend,
        dataset,
        datasetName: entry.name,
        cases,
        models: chosen,
        surface,
        loadModel: (hash) => loadTaskModel(profileId, hash),
        signal: controller.signal,
        onProgress: setProgress,
        onCase: (r) => {
          results.push(r);
          setLive([...results]);
        },
      });
      await saveRecords(profileId, out.records);
      const done: RunOutcome = { results, records: out.records, failures: out.failures, cancelled: out.cancelled };
      lastRuns.set(entry.id, done);
      setOutcome(done);
    } catch (e) {
      setError(`The run stopped: ${(e as Error).message}`);
    } finally {
      abort.current = null;
      setProgress(null);
    }
  }

  async function exportTables(records: readonly BenchmarkRecord[]) {
    try {
      const files = await buildReportFiles(usable(records), { salt: profileSalt(profileId) });
      downloadBlob(`${dataset.id}-tables.zip`, new Blob([reportZip(files)], { type: 'application/zip' }));
    } catch (e) {
      setError(`Could not export the tables: ${(e as Error).message}`);
    }
  }

  const shown = outcome?.results ?? live;
  const records = outcome?.records ?? live.flatMap((r) => r.records);
  const modelLabels = labelsByMaskName(
    models.flatMap((m) => (m.manifest ? [{ hash: m.hash, name: m.name, version: m.version, labels: m.manifest.output.labels }] : [])),
    shown.flatMap((r) => r.tiles)
  );
  const position = progress ? cases.indexOf(progress.caseIndex) + 1 : 0;

  return (
    <Sheet
      wide
      title={`Run models on ${entry.name}`}
      description="Cases download when you press Run, are checked against their pinned checksums and scored here. Nothing is uploaded."
      onClose={onClose}
      keepOnOutsideClick={running}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          {running ? (
            <Button variant="danger" onClick={() => abort.current?.abort()} data-testid="catalogue-stop">
              <Square /> Stop
            </Button>
          ) : (
            <Button variant="primary" disabled={reason !== null} title={reason ?? undefined} onClick={() => void start()} data-testid="catalogue-run">
              <Play /> Run
            </Button>
          )}
        </>
      }
    >
      <fieldset className="space-y-2" disabled={running}>
        <legend className="text-caption font-medium text-muted">Models</legend>
        {models.length === 0 ? (
          <p className="text-body-sm text-muted">No segmentation model in Library. Add one in Library › Models first.</p>
        ) : (
          <ul className="space-y-1" aria-label="Models">
            {models.map((m) => {
              const problem = problems.get(m.hash) ?? null;
              return (
                <li key={m.hash}>
                  <Checkbox
                    label={`${m.name} ${m.version}`}
                    checked={chosen.includes(m.hash)}
                    disabled={problem !== null}
                    onChange={(e) => setChosen((c) => (e.target.checked ? [...c, m.hash] : c.filter((h) => h !== m.hash)))}
                  />
                  {problem && <p className="ml-6 text-caption text-subtle">{problem}</p>}
                </li>
              );
            })}
          </ul>
        )}
      </fieldset>
      <div className="flex flex-wrap items-end gap-4">
        <Field label={`Cases (the first, of ${dataset.cases.length})`} help={`About ${formatBytes(bytes)} to download.`} className="w-56">
          <Input
            type="number"
            min={1}
            max={dataset.cases.length}
            value={caseCount}
            disabled={running}
            onChange={(e) => setCaseCount(e.target.value)}
            data-testid="catalogue-cases"
          />
        </Field>
        <Checkbox
          label="Distances between the outlines (95% Hausdorff distance, HD95; average surface distance, ASSD; surface Dice, NSD): slower"
          checked={surface} disabled={running} onChange={(e) => setSurface(e.target.checked)} />
      </div>
      {reason && !running && <p className="text-caption text-subtle">{reason}</p>}

      {progress && (
        <div className="space-y-1" role="status" aria-live="polite">
          <p className="text-body-sm text-fg">{progressText(progress, n, position)}</p>
          <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} aria-label="Run progress" />
          <p className="text-caption text-subtle">
            {progress.done} of {count(progress.total, 'model run')} done.
          </p>
        </div>
      )}
      {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      {outcome?.cancelled && (
        <InlineMessage role="status">
          Stopped. {outcome.records.length ? `The ${count(outcome.results.length, 'case')} finished before are saved.` : 'Nothing was saved.'}
        </InlineMessage>
      )}
      {outcome && outcome.failures.length > 0 && (
        <InlineMessage tone="warning">
          <span className="block">{count(outcome.failures.length, 'problem')}; the run went on:</span>
          <ul className="list-disc pl-4" aria-label="Problems">
            {outcome.failures.map((f, i) => (
              <li key={i}>{f.message}</li>
            ))}
          </ul>
        </InlineMessage>
      )}

      {records.length > 0 && (
        <section aria-label="Results" className="space-y-2 border-t border-line pt-3" data-testid="catalogue-results">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-caption font-medium text-muted">Results</h3>
            {outcome && (
              <div className="flex gap-2">
                <Button size="xs" onClick={() => void exportTables(outcome.records)} data-testid="catalogue-export">
                  <Download /> Export tables (.zip)
                </Button>
                <Button
                  size="xs"
                  variant="primary"
                  onClick={() => {
                    location.hash = `#/evaluate/new/${setupPath('cases', { source: 'dataset', dataset: entry.id })}`;
                  }}
                >
                  <GitCompareArrows /> Compare in Evaluate
                </Button>
              </div>
            )}
          </div>
          <Table aria-label="Dice per case">
            <THead>
              <tr>
                <Th>Case</Th>
                <Th>Model</Th>
                <Th numeric>Liver Dice</Th>
                <Th numeric>Tumour Dice</Th>
              </tr>
            </THead>
            <tbody className="bg-panel">
              {records.map((r) => (
                <Tr key={r.id}>
                  <Td className="font-mono text-caption">{r.case.caseId}</Td>
                  <Td>
                    {r.model.name} {r.model.version}
                  </Td>
                  <Td numeric>{fmt(r.segmentation?.find((m) => m.label === 1)?.dice)}</Td>
                  <Td numeric>{fmt(r.segmentation?.find((m) => m.label === 2)?.dice)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          <p className="text-caption text-subtle">
            Liver is the whole organ (liver and tumour together). Saved to this profile as {entry.name}.
          </p>
        </section>
      )}
      {shown.length > 0 && <MaskCompareGrid results={shown} modelLabels={modelLabels} />}
    </Sheet>
  );
}
