/**
 * Readers: agreement between several readers' segmentations of the current
 * case, a consensus reference built from them, and agreement on case-level
 * reads from a table. Everything runs on this device; the heavy work runs in
 * the metrics worker, with an in-page fallback.
 */

import { useState } from 'react';
import { NO_IDENTIFIERS_HINT } from '../lib/ui/identifiers';
import * as Comlink from 'comlink';
import { Download, Play, Plus, Trash2, Users, X } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore, type ReferenceSnapshot } from '../lib/state/benchmarkStore';
import { ohifBridge } from '../lib/ohif/instance';
import { resampleLabelsToGeometry } from '../lib/ohif/bridge-core';
import { ALGORITHM_FAMILY } from '../lib/ohif/seg-provenance';
import { readVolumeFile } from '../lib/ohif/volume-readers';
import { watchWorker } from '../lib/diagnostics/crash-log';
import type { MetricsApi } from '../workers/metrics.worker';
import { pairMacro, segmentationAgreement, type SegmentationAgreement } from '../lib/agreement/segmentation';
import {
  GRID_READERS,
  ONE_READER,
  pairGridTable,
  pairText,
  pairView,
  readerMeans,
  rowSummary,
  sliceAgreementAll,
  sliceOrientation,
  sliceTable,
  trackSummary,
  type SliceAgreementResult,
  type SliceTrack,
} from '../lib/agreement/slice-agreement';
import { readerBand } from '../lib/agreement/reader-band';
import { volumeCaseKey } from '../lib/agreement/case-key';
import { profileSalt } from '../lib/workspace/profiles';
import { readerLabels } from '../lib/agreement/reader-names';
import { caseAgreement, caseReadsFromTable, parseCategories, type CaseAgreement, type ReadKind } from '../lib/agreement/case-reads';
import { CONSENSUS_METHODS, type ConsensusMethod } from '../lib/consensus/fusion';
import { buildConsensusWithRecord, shortFingerprint, type ConsensusRecord, type ConsensusSummary } from '../lib/consensus/record';
import { labelName, segmentNameMap, type LabelNames } from '../lib/benchmark/label-names';
import { SchemaAligner } from '../lib/labels/schema';
import { useLabelSchemaStore } from '../lib/labels/store';
import { readTableFile, type Table as ReadTable } from '../lib/stats/table-import';
import { downloadText } from '../lib/ui/download';
import { count } from '../lib/ui/format';
import { ActionButton, Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Checkbox, Field, Input, Select } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { CollapsibleSection } from './ui/Collapsible';
import { useRememberedOpen } from './ui/useRememberedOpen';
import { ChartFrame } from './plots/ChartFrame';
import { HeatGrid } from './plots/HeatGrid';
import { SliceStrip } from './plots/SliceStrip';
import { formatValue, type SliceStripCell, type SliceStripRow } from '../lib/plots/kit';

interface ReaderInput {
  reader: string;
  mask: Uint8Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  names?: LabelNames;
  /** Row-major i, j, k directions of the grid, when known: names the slice axis. */
  direction?: number[];
}

interface Built {
  summary: ConsensusSummary;
  record: ConsensusRecord;
  names: Record<number, string>;
  dims: [number, number, number];
  spacing: [number, number, number];
}

const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const ci = (lo: number, hi: number) => (Number.isFinite(lo) && Number.isFinite(hi) ? `${f3(lo)} to ${f3(hi)}` : 'n/a');
/** Chance-corrected coefficients live in [-1, 1]; a normal-theory interval can run past either end. */
const clamp1 = (x: number) => Math.min(1, Math.max(-1, x));
const ciCoefficient = (lo: number, hi: number) => ci(clamp1(lo), clamp1(hi));

/** Thrown when the user cancels a run. */
class ReadersCancelled extends Error {}

const MAX_LABEL = 255;

/** The largest value in a mask (0 for an empty one). */
function maxValue(a: ArrayLike<number>): number {
  let m = 0;
  for (let i = 0; i < a.length; i++) if (a[i]! > m) m = a[i]!;
  return m;
}

function labelTooLarge(where: string, value: number): Error {
  return new Error(`${where} has label value ${value}. Labels must be whole numbers from 1 to ${MAX_LABEL}; relabel the mask first.`);
}

/**
 * Run in the metrics worker; run in the page when no worker can start. The
 * promise rejects when the worker reports an error (a crash, running out of
 * memory, data it cannot read), and aborting the signal terminates the worker
 * at once.
 */
async function inWorker<T>(
  run: (api: Comlink.Remote<MetricsApi>) => Promise<T>,
  fallback: () => T | Promise<T>,
  signal: AbortSignal
): Promise<T> {
  if (signal.aborted) throw new ReadersCancelled('Cancelled.');
  let worker: Worker;
  try {
    worker = watchWorker(new Worker(new URL('../workers/metrics.worker.ts', import.meta.url), { type: 'module' }), 'metrics');
  } catch {
    return fallback();
  }
  try {
    return await new Promise<T>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(new ReadersCancelled('Cancelled.')), { once: true });
      worker.addEventListener('error', (ev) => {
        const why = (ev as ErrorEvent).message;
        reject(new Error(`The worker stopped${why ? ` (${why})` : ''}. It may have run out of memory: try fewer readers or a smaller series.`));
      });
      worker.addEventListener('messageerror', () => reject(new Error('The worker could not read the data sent to it.')));
      run(Comlink.wrap<MetricsApi>(worker)).then(resolve, reject);
    });
  } finally {
    worker.terminate();
  }
}

/** A reader mask loaded from a file. The file name is shown here only, never kept. */
interface ReaderFile {
  key: string;
  fileName: string;
  mask: Uint8Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  direction: number[];
}

export function BenchmarkReadersPanel({ onUseAsReference }: { onUseAsReference(r: ReferenceSnapshot, message: string): void }) {
  const segmentations = useAppStore((s) => s.segmentations);
  const volume = useAppStore((s) => s.volume);
  const labelSchema = useLabelSchemaStore((s) => s.schema);
  const profileId = useBenchmarkStore((s) => s.currentProfileId);
  const readerCases = useBenchmarkStore((s) => s.readerCases);
  const addReaderCase = useBenchmarkStore((s) => s.addReaderCase);
  const clearReaderCases = useBenchmarkStore((s) => s.clearReaderCases);

  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<ReaderFile[]>([]);
  // Names typed for chosen readers, by segmentation id or file key.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [agreementRaw, setAgreement] = useState<{
    /** The readers the results are for: chosen keys in order. */
    readerSet: string;
    result: SegmentationAgreement;
    names: Array<LabelNames | undefined>;
    slices: SliceAgreementResult;
    orientation: string | null;
  } | null>(null);
  const [method, setMethod] = useState<ConsensusMethod>('majority');
  const [built, setBuilt] = useState<Built | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [running, setRunning] = useState<AbortController | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [readsTable, setReadsTable] = useState<{ name: string; table: ReadTable } | null>(null);
  const [readKind, setReadKind] = useState<ReadKind>('categories');
  const [categoriesText, setCategoriesText] = useState('');
  const [reads, setReads] = useState<CaseAgreement | null>(null);
  const [readsError, setReadsError] = useState<string | null>(null);

  // Chosen readers in order: viewer segmentations, then files.
  const chosen = [
    ...picked.map((id) => ({ key: id, source: segmentations.find((x) => x.segmentationId === id)?.label ?? id, file: false })),
    ...files.map((f) => ({ key: f.key, source: f.fileName, file: true })),
  ];
  const labels = readerLabels(chosen.map((c) => typed[c.key]));
  const readerSet = chosen.map((c) => c.key).join('\u0000');
  // Results are shown only for the readers they were worked out for: adding or removing a reader hides them.
  const agreement = agreementRaw && agreementRaw.readerSet === readerSet ? agreementRaw : null;
  const readerCount = chosen.length;
  const band = readerBand(readerCases);

  function toggle(id: string, on: boolean) {
    setPicked((p) => (on ? [...p, id] : p.filter((x) => x !== id)));
  }

  async function onAddReaderFiles(list: File[]) {
    setError(null);
    const ds = ohifBridge.tryActiveDisplaySet();
    if (!ds) {
      setError('Open the series in Radiology first: reader masks are placed on its grid.');
      return;
    }
    setBusy('Loading reader masks…');
    try {
      const grid = await ohifBridge.geometryOf(ds);
      const added: ReaderFile[] = [];
      for (const file of list) {
        const src = await readVolumeFile(file.name, new Uint8Array(await file.arrayBuffer()));
        const labels = new Uint16Array(src.voxels.length);
        for (let i = 0; i < labels.length; i++) {
          const v = Math.round(src.voxels[i] as number);
          if (v < 0 || v > MAX_LABEL) throw labelTooLarge(`"${file.name}"`, v);
          labels[i] = v;
        }
        const mask = Uint8Array.from(resampleLabelsToGeometry({ labels, dims: src.dims, affineRas: src.affineRas }, grid));
        added.push({ key: crypto.randomUUID(), fileName: file.name, mask, dims: grid.dims, spacing: grid.spacing, direction: grid.direction });
      }
      setFiles((f) => [...f, ...added]);
    } catch (e) {
      setError(`Could not read the reader mask: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  /**
   * The chosen readers on one grid, mapped onto the label schema when one is
   * active. Every mask is a fresh copy the caller may transfer to the worker;
   * each reader is aligned as it is read, so only one copy per reader is held.
   */
  async function collectReaders(): Promise<ReaderInput[]> {
    const out: ReaderInput[] = [];
    const aligner = labelSchema ? new SchemaAligner(labelSchema) : null;
    const add = (r: Omit<ReaderInput, 'mask'>, mask: Uint8Array, owned: boolean) => {
      const dims = out[0]?.dims;
      if (dims && (r.dims[0] !== dims[0] || r.dims[1] !== dims[1] || r.dims[2] !== dims[2])) {
        throw new Error(`"${r.reader}" is on a different grid (${r.dims.join('×')}, not ${dims.join('×')}). Use segmentations of the same series.`);
      }
      if (aligner) {
        const a = aligner.align(mask, r.names ?? {});
        out.push({ ...r, mask: a.mask, names: a.names });
      } else out.push({ ...r, mask: owned ? mask : mask.slice() });
    };
    for (const id of picked) {
      const reader = labels[out.length]!;
      const seg = await ohifBridge.readSegmentation(id);
      const top = maxValue(seg.labels);
      if (top > MAX_LABEL) throw labelTooLarge(`"${reader}"`, top);
      // A copy: the viewer's own buffer must never be transferred away.
      add(
        { reader, dims: seg.dims, spacing: seg.spacing, names: segmentNameMap(seg.segments), direction: seg.direction },
        new Uint8Array(seg.labels),
        true
      );
    }
    for (const f of files) add({ reader: labels[out.length]!, dims: f.dims, spacing: f.spacing, direction: f.direction }, f.mask, false);
    if (out.length < 2) throw new Error('Choose at least two readers.');
    return out;
  }

  /** Start a run with a Cancel button; the run gets the signal. */
  async function withRun(label: string, work: (signal: AbortSignal) => Promise<void>) {
    setError(null);
    setNotice(null);
    const abort = new AbortController();
    setRunning(abort);
    setBusy(label);
    try {
      await work(abort.signal);
    } catch (e) {
      if (e instanceof ReadersCancelled) setNotice('Cancelled. Nothing was saved.');
      else setError((e as Error).message);
    } finally {
      setBusy(null);
      setRunning(null);
    }
  }

  function onAgreement() {
    // Earlier results go at once: after an error or a Cancel nothing old is left on screen.
    setAgreement(null);
    const forSet = readerSet;
    return withRun('Comparing readers…', async (signal) => {
      // The case is keyed on its series UID or file hash, pseudonymised under
      // the profile's salt; without an open case nothing is saved.
      const caseKey = profileId ? await volumeCaseKey(profileSalt(profileId), volume) : null;
      const readers = await collectReaders();
      const grid = { dims: readers[0]!.dims, spacing: readers[0]!.spacing };
      const names = readers.map((r) => r.names);
      const orientation = sliceOrientation(readers[0]!.direction);
      const masks = readers.map(({ reader, mask }) => ({ reader, mask }));
      // Slices are cut across the grid's third axis (k), the series' own slices; one read of the masks gives both results.
      const { agreement: result, slices } = await inWorker(
        (api) => api.computeReaderAgreementBySlice(Comlink.transfer(masks, masks.map((m) => m.mask.buffer)), grid, 2),
        () => ({ agreement: segmentationAgreement(masks, grid), slices: sliceAgreementAll(masks, grid.dims, 2) }),
        signal
      );
      setAgreement({ readerSet: forSet, result, names, slices, orientation });
      const pairs = pairMacro(result);
      const mean = pairs.reduce((s, p) => s + p.value, 0) / Math.max(1, pairs.length);
      if (!pairs.length) {
        setNotice('No reader drew any label.');
        return;
      }
      const head = `${count(result.readers.length, 'reader')}: mean pairwise Dice ${f3(mean)} over ${count(pairs.length, 'pair')}.`;
      if (caseKey) {
        addReaderCase({ caseId: caseKey, readers: result.readers, pairDice: pairs });
        setNotice(`${head} Added to the reader range for this case.`);
      } else {
        setNotice(`${head} Not added to the reader range: open the case in Radiology first, so the readers can be tied to it.`);
      }
    });
  }

  function onBuild() {
    return withRun('Building the consensus…', async (signal) => {
      const readers = await collectReaders();
      const dims = readers[0]!.dims;
      const spacing = readers[0]!.spacing;
      const grid = { dims, spacing };
      const sources = readers.map((r) => r.names);
      const inputs = readers.map(({ reader, mask }) => ({ reader, mask }));
      // The masks move to the worker (no copy); the consensus mask moves back.
      const { summary, record } = await inWorker(
        (api) => api.computeConsensus(Comlink.transfer(inputs, inputs.map((i) => i.mask.buffer)), method, grid),
        () => buildConsensusWithRecord(inputs, method, grid),
        signal
      );
      const names: Record<number, string> = {};
      for (const l of summary.labels) names[l] = labelName(l, sources);
      setBuilt({ summary, record, names, dims, spacing });
      setNotice(`Built a ${method} consensus of ${count(readers.length, 'reader')}: fingerprint ${shortFingerprint(record.fingerprint)}.`);
    });
  }

  function onUse() {
    if (!built) return;
    const { summary, record, names, dims, spacing } = built;
    const label = `Consensus (${summary.method}) ${shortFingerprint(record.fingerprint)}`;
    onUseAsReference(
      { source: 'volume', label, mask: summary.mask, dims, spacing, segmentNames: names, consensus: record },
      `Using the ${summary.method} consensus of ${count(record.readers.length, 'reader')} as the reference.`
    );
  }

  async function onAddToViewer() {
    if (!built) return;
    setError(null);
    try {
      const { summary, names } = built;
      const colors = new Map(labelSchema?.labels.map((l) => [l.value, l.color]) ?? []);
      const ds = segmentations.find((s) => picked.includes(s.segmentationId))?.displaySetInstanceUID;
      await ohifBridge.writeLabelmap({
        labels: summary.mask,
        dims: built.dims,
        name: `Consensus (${summary.method})`,
        segments: summary.labels.map((l) => ({ index: l, label: names[l] ?? `Label ${l}`, ...(colors.get(l) ? { color: colors.get(l) } : {}) })),
        algorithm: {
          name: `Consensus (${summary.method})`,
          version: __APP_VERSION__,
          type: 'SEMIAUTOMATIC',
          family: ALGORITHM_FAMILY.manualProcessing,
        },
        ...(ds ? { displaySetInstanceUID: ds } : {}),
      });
      setNotice('Added the consensus to the viewer. Export it as DICOM-SEG or NIfTI from Radiology, Export.');
    } catch (e) {
      setError(`Could not add the consensus to the viewer: ${(e as Error).message}`);
    }
  }

  function computeReads(table: ReadTable, kind: ReadKind, cats: string) {
    setReadsError(null);
    try {
      setReads(caseAgreement(caseReadsFromTable(table, kind), kind, { categories: parseCategories(cats) }));
    } catch (e) {
      setReads(null);
      setReadsError((e as Error).message);
    }
  }

  async function onReadsFile(file: File | undefined) {
    setReadsError(null);
    setReads(null);
    if (!file) return;
    try {
      const table = await readTableFile(file.name, new Uint8Array(await file.arrayBuffer()));
      setReadsTable({ name: file.name, table });
      computeReads(table, readKind, categoriesText);
    } catch (e) {
      setReadsError((e as Error).message);
    }
  }

  function onReadKind(kind: ReadKind) {
    setReadKind(kind);
    if (readsTable) computeReads(readsTable.table, kind, categoriesText);
  }

  function onCategories(text: string) {
    setCategoriesText(text);
    if (readsTable) computeReads(readsTable.table, readKind, text);
  }

  const dice = agreement?.result.metrics.find((m) => m.id === 'dice');

  return (
    <div className="space-y-4">
      <section className="space-y-2" aria-label="Readers of this case">
        <p className="text-body-sm text-muted">
          Choose two or more segmentations of the same series, one per reader.
          {labelSchema ? ` Labels are matched through "${labelSchema.name}".` : ' Labels are matched by value.'}
        </p>
        {segmentations.length === 0 ? (
          <p className="text-body-sm text-muted">No segmentations in the viewer yet. Load the readers' segmentations in Radiology, or add mask files below.</p>
        ) : (
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {segmentations.map((s) => (
              <Checkbox
                key={s.segmentationId}
                checked={picked.includes(s.segmentationId)}
                onChange={(e) => toggle(s.segmentationId, e.target.checked)}
                label={s.label}
              />
            ))}
          </div>
        )}
        <FilePicker
          label="Reader mask files"
          help="NIfTI or NRRD, one file per reader. Placed on the grid of the series in Radiology."
          accept=".nii,.nii.gz,.gz,.nrrd"
          multiple
          buttonLabel="Add files"
          onFiles={(f) => void onAddReaderFiles(f)}
        />
        {chosen.length > 0 && <p className="text-body-sm text-subtle">Reader names are kept with the results. {NO_IDENTIFIERS_HINT}</p>}
        {chosen.length > 0 && (
          <ul className="space-y-1" aria-label="Chosen readers">
            {chosen.map((c, i) => (
              <li key={c.key} className="flex items-center gap-2 rounded-sm border border-line bg-raised px-2 py-1">
                <Input
                  value={typed[c.key] ?? ''}
                  placeholder={`Reader ${i + 1}`}
                  aria-label={`Name of reader ${i + 1}`}
                  onChange={(e) => setTyped((t) => ({ ...t, [c.key]: e.target.value }))}
                  className="w-40"
                />
                <span className="min-w-0 flex-1 truncate text-body-sm text-muted" title={c.source}>
                  {c.source}
                </span>
                {c.file && (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Remove ${labels[i]}`}
                    onClick={() => setFiles((x) => x.filter((y) => y.key !== c.key))}
                  >
                    <Trash2 />
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {chosen.length > 0 && (
          <p className="text-body-sm text-muted">
            Use a role, e.g. Senior reader, not a person's name. Results and records name readers as shown in the boxes; file and
            segmentation names are not kept.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <ActionButton
            onClick={() => void onAgreement()}
            disabled={!!busy || readerCount < 2}
            reason={busy ? null : readerCount < 2 ? 'Choose at least two readers.' : null}
          >
            <Users /> Compare readers
          </ActionButton>
          <Select value={method} onChange={(e) => setMethod(e.target.value as ConsensusMethod)} aria-label="Consensus method" className="w-auto">
            {CONSENSUS_METHODS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </Select>
          <ActionButton
            onClick={() => void onBuild()}
            disabled={!!busy || readerCount < 2}
            reason={busy ? null : readerCount < 2 ? 'Choose at least two readers.' : null}
          >
            <Play /> Build consensus
          </ActionButton>
        </div>
        {method === 'staple' && readerCount > 0 && readerCount < 3 && (
          <InlineMessage tone="warning" role="note">
            STAPLE estimates each reader's sensitivity and specificity from the others; with {readerCount === 1 ? 'one reader' : 'two readers'} those
            estimates rest on very little. Use three or more readers, or majority vote.
          </InlineMessage>
        )}
        {busy && (
          <div className="flex items-center gap-2">
            <p className="text-body-sm text-muted" role="status">
              {busy}
            </p>
            {running && (
              <Button size="xs" variant="ghost" onClick={() => running.abort()}>
                <X /> Cancel
              </Button>
            )}
          </div>
        )}
        {notice && <InlineMessage tone="success" role="status">{notice}</InlineMessage>}
        {error && <InlineMessage tone="danger">{error}</InlineMessage>}
      </section>

      {agreement && dice && (
        <Table aria-label="Agreement between readers per label">
          <THead>
            <tr>
              <Th>Label</Th>
              <Th numeric>Pairs</Th>
              <Th numeric>Mean Dice</Th>
              <Th numeric>Range</Th>
              <Th>Volume per reader (mL)</Th>
            </tr>
          </THead>
          <tbody>
            {agreement.result.labels.map((l) => {
              const s = l.summary.dice!;
              return (
                <Tr key={l.label}>
                  <Td className="font-medium">{labelName(l.label, agreement.names)}</Td>
                  <Td numeric>{s.n}</Td>
                  <Td numeric>{f3(s.mean)}</Td>
                  <Td numeric>{s.n ? `${f3(s.min)}–${f3(s.max)}` : 'n/a'}</Td>
                  <Td className="text-body-sm text-muted">
                    {agreement.result.readers.map((r) => `${r} ${(l.volumesMl[r] ?? 0).toFixed(1)}`).join(', ')}
                  </Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
      )}

      <SliceAgreementSection
        data={agreement ? { slices: agreement.slices, pairs: pairMacro(agreement.result), names: agreement.names, orientation: agreement.orientation } : null}
        readerCount={readerCount}
        profileId={profileId}
      />

      {band && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-raised px-2 py-1 text-body-sm">
          <span>
            Reader range: {count(band.cases, 'case')}, {count(band.pairs, 'reader pair')}; each pair's mean Dice runs from {f3(band.min)} to{' '}
            {f3(band.max)} (mean {f3(band.mean)}). The Leaderboard and the report set each model against the pairs on the cases it shares with
            them.
          </span>
          <Button variant="ghost" size="xs" onClick={clearReaderCases}>
            Clear
          </Button>
        </div>
      )}

      {built && (
        <section className="space-y-2 rounded-sm border border-line p-2" aria-label="Consensus">
          <p className="text-body-sm">
            <span className="font-medium text-fg">
              {CONSENSUS_METHODS.find((m) => m.id === built.summary.method)?.label} of {count(built.record.readers.length, 'reader')}
            </span>
            <span className="ml-2 text-muted tabular-nums" title={built.record.fingerprint}>
              fingerprint {shortFingerprint(built.record.fingerprint)}
            </span>
          </p>
          {built.summary.dropped.length > 0 && (
            <p className="text-body-sm text-muted">
              Not kept anywhere:{' '}
              {built.summary.dropped
                .map((d) => `${built.names[d.label] ?? `Label ${d.label}`} (drawn by ${count(d.readersWhoDrew, 'reader')})`)
                .join(', ')}
              .
            </p>
          )}
          {built.summary.staple && (
            <Table aria-label="STAPLE estimates per reader">
              <THead>
                <tr>
                  <Th>Label</Th>
                  <Th>Reader</Th>
                  <Th numeric>Sensitivity</Th>
                  <Th numeric>Specificity</Th>
                </tr>
              </THead>
              <tbody>
                {built.summary.staple.flatMap((s) =>
                  s.readers.map((r) => (
                    <Tr key={`${s.label}-${r.reader}`}>
                      <Td>{built.names[s.label] ?? `Label ${s.label}`}</Td>
                      <Td>{r.reader}</Td>
                      <Td numeric>{f3(r.sensitivity)}</Td>
                      <Td numeric>{r.specificity.toFixed(4)}</Td>
                    </Tr>
                  ))
                )}
              </tbody>
            </Table>
          )}
          <div className="flex flex-wrap gap-2">
            <Button size="xs" onClick={onUse}>
              Use as reference
            </Button>
            <Button size="xs" variant="ghost" onClick={() => void onAddToViewer()}>
              <Plus /> Add to viewer
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={() =>
                downloadText(
                  `tamias-consensus-${shortFingerprint(built.record.fingerprint)}.json`,
                  JSON.stringify(built.record, null, 2),
                  'application/json'
                )
              }
            >
              <Download /> Record (JSON)
            </Button>
          </div>
        </section>
      )}

      <section className="space-y-2 border-t border-line pt-3" aria-label="Case-level reads">
        <h3 className="text-body font-medium text-fg">Case-level reads</h3>
        <p className="text-body-sm text-muted">A table with one row per case: the case id, then one column per reader.</p>
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Each read is">
            <Select value={readKind} onChange={(e) => onReadKind(e.target.value as ReadKind)} className="w-auto">
              <option value="categories">A category (grade, finding)</option>
              <option value="numbers">A number (measurement, score)</option>
            </Select>
          </Field>
          {readKind === 'categories' && (
            <Field label="Categories (optional)" help="Every answer allowed, e.g. yes, no. Needed for AC1 when all readers agree.">
              <Input value={categoriesText} placeholder="yes, no" onChange={(e) => onCategories(e.target.value)} className="w-48" />
            </Field>
          )}
          <FilePicker
            label="Reads file"
            help="CSV, TSV or Excel (.xlsx)."
            accept=".csv,.tsv,.txt,.xlsx"
            onFiles={(f) => void onReadsFile(f[0])}
          />
        </div>
        {readsError && <InlineMessage tone="danger">{readsError}</InlineMessage>}
        {reads && <CaseAgreementTable agreement={reads} />}
      </section>
    </div>
  );
}

function CaseAgreementTable({ agreement: a }: { agreement: CaseAgreement }) {
  const rows: Array<[string, string, string]> =
    a.kind === 'categories'
      ? [
          ['Percent agreement', f3(a.fleiss.pa), ''],
          ["Fleiss' kappa", f3(a.fleiss.coefficient), ciCoefficient(a.fleiss.low, a.fleiss.high)],
          ["Gwet's AC1", f3(a.ac1.coefficient), ciCoefficient(a.ac1.low, a.ac1.high)],
          ["Krippendorff's alpha (nominal)", f3(a.alpha.alpha), ''],
        ]
      : [
          ['ICC(2,1), absolute agreement', a.icc ? f3(a.icc.icc21.icc) : 'n/a', a.icc ? ci(a.icc.icc21.low, a.icc.icc21.high) : ''],
          ['ICC(3,1), consistency', a.icc ? f3(a.icc.icc31.icc) : 'n/a', a.icc ? ci(a.icc.icc31.low, a.icc.icc31.high) : ''],
          ["Krippendorff's alpha (interval)", f3(a.alpha.alpha), ''],
        ];
  const notes: Array<[string, string | undefined]> =
    a.kind === 'categories'
      ? [
          ["Fleiss' kappa", a.fleiss.undefinedReason],
          ["Gwet's AC1", a.ac1.undefinedReason],
          ["Krippendorff's alpha", a.alpha.undefinedReason],
        ]
      : [
          ['ICC(2,1)', a.icc?.icc21.note],
          ['ICC(3,1)', a.icc?.icc31.note],
          ["Krippendorff's alpha", a.alpha.undefinedReason],
        ];
  const shown = notes.filter((n): n is [string, string] => !!n[1]);
  return (
    <div className="space-y-1">
      <p className="text-body-sm text-muted">
        {count(a.reads.readers.length, 'reader')} on {count(a.reads.caseIds.length, 'case')}
        {a.kind === 'numbers' && a.icc ? `; ICC uses the ${count(a.icc.cases, 'case')} every reader read` : ''}.
      </p>
      <Table aria-label="Agreement on case-level reads">
        <THead>
          <tr>
            <Th>Statistic</Th>
            <Th numeric>Value</Th>
            <Th numeric>95% CI</Th>
          </tr>
        </THead>
        <tbody>
          {rows.map(([name, v, range]) => (
            <Tr key={name}>
              <Td>{name}</Td>
              <Td numeric>{v}</Td>
              <Td numeric>{range}</Td>
            </Tr>
          ))}
        </tbody>
      </Table>
      {shown.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5 text-body-sm text-muted" aria-label="Notes on the statistics">
          {shown.map(([name, why]) => (
            <li key={name}>
              {name}: {why}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** What the slice section is built from: the masks' slices, pairMacro's pairs and the label names. */
interface SliceData {
  slices: SliceAgreementResult;
  pairs: Array<{ a: string; b: string; value: number }>;
  names: Array<LabelNames | undefined>;
  /** What the grid's slice axis is closest to (axial, coronal, sagittal), when known. */
  orientation: string | null;
}

const NO_OVERLAP = 'No overlap (Dice 0)';
const SLICES_EMPTY = 'Add masks from at least two readers to see where they differ.';

/**
 * Agreement by slice (level 2): a collapsed row that names the slices with
 * the lowest agreement, opening to the strip and the reader-pair grid.
 */
function SliceAgreementSection({ data, readerCount, profileId }: { data: SliceData | null; readerCount: number; profileId: string | null }) {
  const open = useRememberedOpen('readers.slices', profileId);
  const [label, setLabel] = useState<number | null>(null);
  if (!data) {
    // Nothing to open yet: a line of text, not a control.
    return (
      <p className="flex min-h-8 flex-wrap items-center gap-x-1.5 rounded-sm border border-line px-3 text-body-sm" data-testid="slice-agreement-empty">
        <span className="font-medium text-fg">Agreement by slice:</span>{' '}
        <span className="text-muted">{readerCount < 2 ? SLICES_EMPTY : 'Compare readers to see it.'}</span>
      </p>
    );
  }
  const shown = label !== null && data.slices.byLabel[label] ? label : null;
  const track = shown === null ? data.slices.all : data.slices.byLabel[shown]!;
  return (
    <CollapsibleSection
      open={open.value}
      onOpenChange={open.set}
      title="Agreement by slice"
      trailing={rowSummary(track)}
      className="rounded-sm border"
      data-testid="slice-agreement"
    >
      <SliceAgreementView data={data} label={shown} onLabel={setLabel} />
    </CollapsibleSection>
  );
}

/** The open section: the strip of the lowest Dice per slice, and the reader-pair grid (or ranked pairs). */
export function SliceAgreementView({ data, label, onLabel }: { data: SliceData; label: number | null; onLabel(label: number | null): void }) {
  const { slices } = data;
  const readers = slices.readers.length;
  const track: SliceTrack = label === null ? slices.all : (slices.byLabel[label] ?? { rows: [], mean: NaN });
  const labelTitle = label === null ? 'All labels' : labelName(label, data.names);
  const cells: SliceStripCell[] = track.rows.map((r) => {
    if (r.oneReader) return { index: r.slice, mark: 'dot', note: `${ONE_READER} (${r.drew[0]})` };
    const who = `lowest: ${pairText(r.pair)}${r.drew.length < readers ? `; ${r.drew.length} of ${readers} drew` : ''}`;
    // A bar of 0 would be a sliver that reads as an empty slice: no overlap gets its own full-height mark.
    return r.lowest === 0
      ? { index: r.slice, mark: 'hatch', note: `no overlap (Dice 0), ${who}` }
      : { index: r.slice, value: r.lowest, note: who };
  });
  const rows: SliceStripRow[] = cells.length ? [{ id: 'lowest', label: labelTitle, cells }] : [];
  const range: [number, number] = track.rows.length ? [track.rows[0]!.slice, track.rows.at(-1)!.slice] : [0, Math.max(0, slices.slices - 1)];
  const sentence = trackSummary(track);
  const axis = `Slice numbers are the viewer's position (n of ${slices.slices})${data.orientation ? `, ${data.orientation}` : ''}.`;
  const overLabels = label === null && slices.labels.length > 1;
  const reference = Number.isFinite(track.mean) ? { value: track.mean, label: `mean ${formatValue(track.mean)}` } : undefined;

  const view = pairView(slices.readers, data.pairs);
  const means = readerMeans(slices.readers, data.pairs);
  const outlier = means.length > 2 && means[0]!.mean < means[1]!.mean - 1e-12 ? means[0]! : null;
  const lowestPair = [...data.pairs].sort((x, y) => x.value - y.value)[0];
  const pairCaption = `Mean Dice of each pair of readers over the labels either drew.${outlier ? ` ${outlier.reader} agrees least with the others (mean ${formatValue(outlier.mean)}).` : ''}`;

  return (
    <div className="space-y-4">
      <ChartFrame
        title="Lowest Dice by slice"
        level={4}
        caption={`Bars: the lowest Dice of any two readers on the slice${overLabels ? ', averaged over labels' : ''}; dashed line: the mean pairwise Dice of the whole volume${label === null ? ', as reported above' : ' for this label'}. ${axis}`}
        table={sliceTable(track)}
        fileName="reader-agreement-by-slice"
        actions={
          slices.labels.length > 1 ? (
            <Select
              aria-label="Label for agreement by slice"
              value={label === null ? 'all' : String(label)}
              onChange={(e) => onLabel(e.target.value === 'all' ? null : Number(e.target.value))}
              className="h-7 w-auto"
            >
              <option value="all">All labels</option>
              {slices.labels.map((l) => (
                <option key={l} value={l}>
                  {labelName(l, data.names)}
                </option>
              ))}
            </Select>
          ) : undefined
        }
      >
        <SliceStrip
          rows={rows}
          range={range}
          summary={`Lowest Dice between two readers on each drawn slice, ${labelTitle.toLowerCase()}: ${sentence}.`}
          rowTitle="Label"
          valueTitle="Lowest Dice"
          reference={reference}
          markTitles={{ solid: 'Lowest Dice', hatch: NO_OVERLAP, dot: 'One reader only', outline: 'Nobody drew' }}
          empty="No reader drew this label."
        />
      </ChartFrame>
      {view.kind === 'grid' ? (
        <ChartFrame title="Agreement between readers" level={4} caption={pairCaption} table={pairGridTable(view.data)} fileName="reader-pair-agreement">
          <HeatGrid
            {...view.data}
            summary={`Mean Dice of each pair of readers${lowestPair ? `; lowest ${formatValue(lowestPair.value)}, ${pairText([lowestPair.a, lowestPair.b])}` : ''}.`}
            empty="No reader drew any label."
          />
        </ChartFrame>
      ) : (
        <section className="space-y-2" aria-label="Reader pairs">
          <h4 className="text-title font-semibold text-fg">Agreement between readers</h4>
          <p className="text-body-sm text-muted">
            More than {GRID_READERS} readers: pairs ranked from the lowest mean Dice. {outlier ? `${outlier.reader} agrees least with the others.` : ''}
          </p>
          <Table aria-label="Reader pairs ranked by mean Dice">
            <THead>
              <tr>
                <Th numeric>Rank</Th>
                <Th>Pair</Th>
                <Th numeric>Mean Dice</Th>
              </tr>
            </THead>
            <tbody>
              {view.pairs.map((p, i) => (
                <Tr key={`${p.a}\u0000${p.b}`}>
                  <Td numeric>{i + 1}</Td>
                  <Td>{pairText([p.a, p.b])}</Td>
                  <Td numeric>{f3(p.value)}</Td>
                </Tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}
    </div>
  );
}
