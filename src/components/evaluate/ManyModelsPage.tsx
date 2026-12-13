/**
 * Evaluate › Many models: every model scored on the same cases, ranked and
 * tested dataset by dataset, then compared across datasets, with the
 * manuscript figures and report tables of the released line (v0.16.2,
 * BenchmarkComparePanel) on demand.
 *
 * What is on the page, from the top: adding result files (the records
 * another copy of TAMIAS exported, so results come along across the move to
 * the new address), the structure and measure, then one block per dataset
 * (the verdict, a table and the rank diagram; the per-case scores and the
 * other statistics open on request), the comparison across datasets and the
 * other figures, each closed until asked for.
 *
 * Every download is made from the pseudonymised records
 * (lib/benchmark/many-models exportView, report-tables buildReportFiles),
 * with the profile's salt: no file holds a case id, a dataset or file name,
 * or a patient id. Messages about imported files say "File 2", never a name.
 * Nothing leaves the device.
 */
import { useCallback, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download, Upload } from 'lucide-react';
import { useBenchmarkStore } from '../../lib/state/benchmarkStore';
import { appendRecords } from '../../lib/benchmark/store';
import { importSummary, planImport, readRecordFile, type FileRead } from '../../lib/benchmark/record-import';
import {
  datasetDetails,
  exportView,
  usable,
  manuscriptFigures,
  manyModelsView,
  metricLabel,
  type DatasetView,
  type ExportView,
  type FigureSpec,
  type ManyModelsQuery,
} from '../../lib/benchmark/many-models';
import type { SegMetricKey } from '../../lib/benchmark/compare';
import { buildReportFiles, reportZip } from '../../lib/benchmark/report-tables';
import { profileSalt } from '../../lib/workspace/profiles';
import { zipStored } from '../../lib/export/zip';
import { downloadBlob } from '../../lib/ui/download';
import { failureMessage } from '../../lib/ui/templates';
import { count } from '../../lib/ui/format';
import { Button } from '../ui/Button';
import { CollapsibleSection } from '../ui/Collapsible';
import { Dialog } from '../ui/Dialog';
import { EmptyState } from '../ui/EmptyState';
import { FilePicker } from '../ui/FilePicker';
import { Field, Select } from '../ui/Input';
import { InlineMessage } from '../ui/Panel';
import { Progress } from '../ui/Progress';
import { Table, THead, Td, Th, Tr } from '../ui/Table';
import { ManyModelsFigure } from './ManyModelsFigure';
import { FIGURE_TYPES, figureFiles } from './figure-files';

type Notice = { tone: 'success' | 'warning' | 'danger'; headline: string; details: string[] };
type Format = 'png' | 'svg' | 'csv';

const isFraction = (m: SegMetricKey) => m !== 'hd95Mm' && m !== 'assdMm';
const num = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '–');

export function ManyModelsPage() {
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const records = useBenchmarkStore((s) => s.records);
  const setRecords = useBenchmarkStore((s) => s.setRecords);
  const [structure, setStructure] = useState<string | undefined>(undefined);
  const [metric, setMetric] = useState<SegMetricKey>('dice');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [exportOpen, setExportOpen] = useState(false);

  const query: ManyModelsQuery = useMemo(() => ({ structure, metric }), [structure, metric]);
  const view = useMemo(() => manyModelsView(records, query), [records, query]);
  // A structure without the chosen measure: show its first measure, not an option the list lacks.
  if (view.metrics.length > 0 && !view.metrics.includes(metric)) setMetric(view.metrics[0]!);
  const effective: ManyModelsQuery = useMemo(() => ({ structure: view.structure ?? undefined, metric }), [view.structure, metric]);

  // The export view is worked out once per set of records and choice, when a download first asks for it.
  const exportCache = useRef<{ records: unknown; query: ManyModelsQuery; salt: string; view: Promise<ExportView> } | null>(null);
  const getExport = useCallback((): Promise<ExportView> => {
    const salt = profileSalt(profileId ?? 'default');
    const c = exportCache.current;
    if (c && c.records === records && c.query === effective && c.salt === salt) return c.view;
    const next = exportView(records, salt, effective);
    exportCache.current = { records, query: effective, salt, view: next };
    return next;
  }, [records, effective, profileId]);

  const downloadOne = useCallback(
    async (spec: FigureSpec, format: Format) => {
      const twin = (await getExport()).find(spec);
      if (!twin) throw new Error('this figure has no copy to export. Choose the structure and measure again.');
      const [file] = await figureFiles([twin], [format]);
      downloadBlob(file!.name, new Blob([new Uint8Array(file!.data)], { type: FIGURE_TYPES[format] }));
    },
    [getExport]
  );

  async function onFiles(files: File[]) {
    if (!profileId || files.length === 0) return;
    setBusy(true);
    setNotice(null);
    try {
      const reads: FileRead[] = await Promise.all(
        files.map(async (f) => {
          try {
            return readRecordFile(await f.text());
          } catch {
            return { records: [], malformed: [], newerSchema: 0, notRecords: 0, unreadable: 'not-json' as const };
          }
        })
      );
      // Read the list after the files: results added meanwhile (another tab, another import) count as already here.
      const plan = planImport(useBenchmarkStore.getState().records, reads, {
        profileId,
        newImportId: () => `import-${crypto.randomUUID()}`,
      });
      await appendRecords(profileId, plan.added);
      if (plan.added.length) {
        const byId = new Map(useBenchmarkStore.getState().records.map((r) => [r.id, r]));
        for (const r of plan.added) byId.set(r.id, r);
        setRecords([...byId.values()]);
      }
      const s = importSummary(plan);
      const problems = plan.files.some((f) => f.malformed.length || f.newerSchema || f.notRecords || f.unreadable);
      setNotice({ tone: plan.added.length === 0 || problems ? 'warning' : 'success', ...s });
    } catch (e) {
      setNotice({ tone: 'danger', headline: failureMessage('add the results', e), details: [] });
    } finally {
      setBusy(false);
    }
  }

  const seg = view.structures.length > 0;
  return (
    <div className="space-y-4" data-testid="many-models">
      <section className="space-y-2 rounded-sm border border-line bg-panel p-3" aria-label="Add results files">
        <FilePicker
          label="Add results files (.ndjson or .json, exported by TAMIAS 0.16 or later)"
          accept=".ndjson,.jsonl,.json,application/json,application/x-ndjson"
          multiple
          disabled={busy || !profileId}
          testId="many-models-files"
          onFiles={(f) => void onFiles(f)}
          help="Pick several files at once if you like. Results that are already here are skipped. The files are read on this device."
        />
        {busy && (
          <InlineMessage role="status">
            <Upload aria-hidden className="mr-1 inline h-3.5 w-3.5" />
            Reading the files…
          </InlineMessage>
        )}
        {notice && (
          <div role={notice.tone === 'danger' ? 'alert' : 'status'} data-testid="many-models-notice" className="space-y-1">
            <InlineMessage tone={notice.tone}>{notice.headline}</InlineMessage>
            {notice.details.length > 0 && (
              <ul className="list-disc pl-5 text-body-sm text-muted">
                {notice.details.map((d, i) => (
                  <li key={i}>{d}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {!seg ? (
        <EmptyState title="No segmentation results yet">
          Score cases with two or more models, or add results files above. Each dataset then gets a ranking, the tests and the
          figures.
        </EmptyState>
      ) : (
        <>
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Structure" className="w-56">
              <Select value={view.structure ?? ''} onChange={(e) => setStructure(e.target.value)}>
                {view.structures.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Measure" className="w-56">
              <Select value={metric} onChange={(e) => setMetric(e.target.value as SegMetricKey)}>
                {(view.metrics.length ? view.metrics : ['dice' as const]).map((m) => (
                  <option key={m} value={m}>
                    {metricLabel(m)}
                  </option>
                ))}
              </Select>
            </Field>
            <Button className="ml-auto" onClick={() => setExportOpen(true)}>
              <Download aria-hidden />
              Export…
            </Button>
          </div>

          {view.unreadable > 0 && (
            <InlineMessage tone="warning">
              {`${count(view.unreadable, 'stored result')} could not be read and ${view.unreadable === 1 ? 'is' : 'are'} left out (a field is missing or of the wrong type).`}
            </InlineMessage>
          )}
          {view.datasets.map((d) => (
            <DatasetBlock key={d.dataset} d={d} records={records} query={effective} metric={metric} onDownload={downloadOne} />
          ))}

          <HeadedSection title="Across datasets">
            <CollapsibleSection
              className="border-b-0"
              title="Across datasets"
              trailing={view.across.length ? count(view.across.length, 'comparison') : undefined}
              contentClassName="space-y-6 border-t border-line p-3"
            >
              {view.across.length === 0 ? (
                <p className="text-body-sm text-muted">{view.acrossNote ?? 'Needs the same model scored on two datasets.'}</p>
              ) : (
                view.across.map((f) => <ManyModelsFigure key={f.id} spec={f} onDownload={downloadOne} />)
              )}
            </CollapsibleSection>
          </HeadedSection>

          <HeadedSection title="More figures">
            <CollapsibleSection
              className="border-b-0"
              title="More figures"
              trailing="Volume agreement, run time, lesions, case features, post-processing"
              contentClassName="space-y-6 border-t border-line p-3"
            >
              <MoreFigures records={records} query={effective} onDownload={downloadOne} />
            </CollapsibleSection>
          </HeadedSection>
        </>
      )}

      {exportOpen && (
        <ExportDialog
          onClose={() => setExportOpen(false)}
          getExport={getExport}
          records={records}
          salt={() => profileSalt(profileId ?? 'default')}
        />
      )}
    </div>
  );
}

/** A page section with a real heading (for screen readers' heading list) around a collapsible group that shows the same name. */
function HeadedSection({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="rounded-sm border border-line bg-panel">
      <h2 id={id} className="sr-only">
        {title}
      </h2>
      {children}
    </section>
  );
}

function DatasetBlock({
  d,
  records,
  query,
  metric,
  onDownload,
}: {
  d: DatasetView;
  records: ReturnType<typeof useBenchmarkStore.getState>['records'];
  query: ManyModelsQuery;
  metric: SegMetricKey;
  onDownload: (spec: FigureSpec, format: Format) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const details = useMemo(() => (open && d.ok ? datasetDetails(records, query, d.dataset) : []), [open, d.ok, records, query, d.dataset]);
  const digits = isFraction(metric) ? 3 : 1;
  const [ranks, perCase] = d.figures;
  return (
    <section className="rounded-sm border border-line bg-panel" aria-label={`Dataset ${d.dataset}`} data-testid="many-models-dataset">
      <div className="border-b border-line px-3 py-2">
        <h2 className="text-title font-semibold text-fg">{d.dataset}</h2>
        <p className="text-body-sm text-muted">
          {d.ok
            ? `${count(d.models.length, 'model')} on ${count(d.cases, 'case')}${d.dropped ? ` (${count(d.dropped, 'case')} left out: not every model has a value)` : ''}. ${d.verdict}${d.note ? ` ${d.note}` : ''}`
            : d.note}
        </p>
      </div>
      {d.ok && (
        <div className="space-y-4 p-3">
          <Table>
            <THead>
              <tr>
                <Th>Model</Th>
                <Th numeric>Cases</Th>
                <Th numeric>Mean (SD)</Th>
                <Th numeric>Median (25th to 75th percentile)</Th>
                <Th numeric>Mean rank</Th>
              </tr>
            </THead>
            <tbody>
              {d.rows.map((r) => (
                <Tr key={r.model}>
                  <Td>{r.label}</Td>
                  <Td numeric>{r.n}</Td>
                  <Td numeric>{`${num(r.mean, digits)} (${num(r.sd, digits)})`}</Td>
                  <Td numeric>{`${num(r.median, digits)} (${num(r.q1, digits)} to ${num(r.q3, digits)})`}</Td>
                  <Td numeric>{num(r.meanRank, 2)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
          {ranks && <ManyModelsFigure spec={ranks} onDownload={onDownload} />}
          <CollapsibleSection
            open={open}
            onOpenChange={setOpen}
            title="Scores per case and more statistics"
            trailing="Rank uncertainty, pairwise tests, power"
            contentClassName="space-y-6 pt-3"
          >
            {perCase && <ManyModelsFigure spec={perCase} onDownload={onDownload} />}
            {details.map((f) => (
              <ManyModelsFigure key={f.id} spec={f} onDownload={onDownload} />
            ))}
          </CollapsibleSection>
        </div>
      )}
    </section>
  );
}

function MoreFigures({
  records,
  query,
  onDownload,
}: {
  records: ReturnType<typeof useBenchmarkStore.getState>['records'];
  query: ManyModelsQuery;
  onDownload: (spec: FigureSpec, format: Format) => Promise<void>;
}) {
  // Mounted only while the section is open (CollapsibleSection), so this is worked out on request.
  const figs = useMemo(() => manuscriptFigures(records, query), [records, query]);
  if (figs.length === 0) return <p className="text-body-sm text-muted">The results hold nothing these figures need yet.</p>;
  return (
    <>
      {figs.map((f) => (
        <ManyModelsFigure key={f.id} spec={f} onDownload={onDownload} />
      ))}
    </>
  );
}

function ExportDialog({
  onClose,
  getExport,
  records,
  salt,
}: {
  onClose(): void;
  getExport(): Promise<ExportView>;
  records: ReturnType<typeof useBenchmarkStore.getState>['records'];
  salt(): string;
}) {
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const working = progress !== null;

  async function tables() {
    setMessage(null);
    setProgress({ done: 0, total: 1 });
    try {
      const files = await buildReportFiles(usable(records), { salt: salt() });
      downloadBlob('many-models-tables.zip', new Blob([reportZip(files)], { type: 'application/zip' }));
      setMessage({ tone: 'success', text: `Saved ${count(Object.keys(files).length, 'table file')}.` });
    } catch (e) {
      setMessage({ tone: 'danger', text: failureMessage('make the tables', e) });
    } finally {
      setProgress(null);
    }
  }

  async function figures() {
    setMessage(null);
    try {
      const ex = await getExport();
      setProgress({ done: 0, total: ex.figures.length });
      const files = await figureFiles(ex.figures, ['png', 'svg', 'csv'], (done) => setProgress({ done, total: ex.figures.length }));
      downloadBlob('many-models-figures.zip', new Blob([zipStored(files)], { type: 'application/zip' }));
      setMessage({ tone: 'success', text: `Saved ${count(ex.figures.length, 'figure')}, each as PNG (300 dpi), SVG and CSV.` });
    } catch (e) {
      setMessage({ tone: 'danger', text: failureMessage('make the figures', e) });
    } finally {
      setProgress(null);
    }
  }

  return (
    <Dialog
      title="Export"
      description="Made on this device. Dataset, case and file names are replaced by codes, and patient ids are left out."
      onClose={onClose}
      footer={
        <Button variant="ghost" onClick={onClose}>
          Close
        </Button>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap gap-2">
          <Button disabled={working} onClick={() => void tables()}>
            <Download aria-hidden />
            Tables (.zip)
          </Button>
          <Button disabled={working} onClick={() => void figures()}>
            <Download aria-hidden />
            Figures (.zip)
          </Button>
        </div>
        <p className="text-body-sm text-muted">
          Tables: summaries, tests and the methods text, as CSV. Figures: every figure for the chosen structure and measure, the
          per-dataset statistics included.
        </p>
        {progress && (
          <div role="status" className="space-y-1">
            <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} />
            <span className="text-body-sm text-muted">
              {progress.total > 1 ? `${progress.done} of ${progress.total}` : 'Working…'}
            </span>
          </div>
        )}
        {message && <InlineMessage tone={message.tone}>{message.text}</InlineMessage>}
      </div>
    </Dialog>
  );
}
