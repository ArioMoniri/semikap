/**
 * Readers: agreement between several readers' segmentations of the current
 * case, a consensus reference built from them, and agreement on case-level
 * reads from a table. Everything runs on this device; the heavy work runs in
 * the metrics worker, with an in-page fallback.
 */

import { useState } from 'react';
import * as Comlink from 'comlink';
import { Download, Play, Plus, Trash2, Users } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { useBenchmarkStore, type ReferenceSnapshot } from '../lib/state/benchmarkStore';
import { ohifBridge } from '../lib/ohif/instance';
import { resampleLabelsToGeometry } from '../lib/ohif/bridge-core';
import { ALGORITHM_FAMILY } from '../lib/ohif/seg-provenance';
import { readVolumeFile } from '../lib/ohif/volume-readers';
import { watchWorker } from '../lib/diagnostics/crash-log';
import type { ConsensusSummary, MetricsApi } from '../workers/metrics.worker';
import { pairMacro, segmentationAgreement, type SegmentationAgreement } from '../lib/agreement/segmentation';
import { readerBand } from '../lib/agreement/reader-band';
import { readerLabels } from '../lib/agreement/reader-names';
import { caseAgreement, caseReadsFromTable, type CaseAgreement, type ReadKind } from '../lib/agreement/case-reads';
import { buildConsensus, CONSENSUS_METHODS, type ConsensusMethod } from '../lib/consensus/fusion';
import { consensusRecord, shortFingerprint, type ConsensusRecord } from '../lib/consensus/record';
import { alignToLabelSchema, labelName, segmentNameMap, type LabelNames } from '../lib/benchmark/label-names';
import { useLabelSchemaStore } from '../lib/labels/store';
import { readTableFile, type Table as ReadTable } from '../lib/stats/table-import';
import { downloadText } from '../lib/ui/download';
import { count } from '../lib/ui/format';
import { ActionButton, Button } from './ui/Button';
import { FilePicker } from './ui/FilePicker';
import { Checkbox, Field, Input, Select } from './ui/Input';
import { InlineMessage } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';

interface ReaderInput {
  reader: string;
  mask: Uint8Array;
  dims: [number, number, number];
  spacing: [number, number, number];
  names?: LabelNames;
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

/** Run in the metrics worker; run in the page when no worker can start. */
async function inWorker<T>(run: (api: Comlink.Remote<MetricsApi>) => Promise<T>, fallback: () => T): Promise<T> {
  let worker: Worker;
  try {
    worker = watchWorker(new Worker(new URL('../workers/metrics.worker.ts', import.meta.url), { type: 'module' }), 'metrics');
  } catch {
    return fallback();
  }
  try {
    return await run(Comlink.wrap<MetricsApi>(worker));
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
}

export function BenchmarkReadersPanel({ onUseAsReference }: { onUseAsReference(r: ReferenceSnapshot, message: string): void }) {
  const segmentations = useAppStore((s) => s.segmentations);
  const volume = useAppStore((s) => s.volume);
  const labelSchema = useLabelSchemaStore((s) => s.schema);
  const readerCases = useBenchmarkStore((s) => s.readerCases);
  const addReaderCase = useBenchmarkStore((s) => s.addReaderCase);
  const clearReaderCases = useBenchmarkStore((s) => s.clearReaderCases);

  const [picked, setPicked] = useState<string[]>([]);
  const [files, setFiles] = useState<ReaderFile[]>([]);
  // Names typed for chosen readers, by segmentation id or file key.
  const [typed, setTyped] = useState<Record<string, string>>({});
  const [agreement, setAgreement] = useState<{ result: SegmentationAgreement; names: Array<LabelNames | undefined> } | null>(null);
  const [method, setMethod] = useState<ConsensusMethod>('majority');
  const [built, setBuilt] = useState<Built | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [readsTable, setReadsTable] = useState<{ name: string; table: ReadTable } | null>(null);
  const [readKind, setReadKind] = useState<ReadKind>('categories');
  const [reads, setReads] = useState<CaseAgreement | null>(null);
  const [readsError, setReadsError] = useState<string | null>(null);

  const caseId = volume?.name ?? 'current-case';
  // Chosen readers in order: viewer segmentations, then files.
  const chosen = [
    ...picked.map((id) => ({ key: id, source: segmentations.find((x) => x.segmentationId === id)?.label ?? id, file: false })),
    ...files.map((f) => ({ key: f.key, source: f.fileName, file: true })),
  ];
  const labels = readerLabels(chosen.map((c) => typed[c.key]));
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
        for (let i = 0; i < labels.length; i++) labels[i] = Math.max(0, Math.round(src.voxels[i] as number));
        const res = resampleLabelsToGeometry({ labels, dims: src.dims, affineRas: src.affineRas }, grid);
        const mask = new Uint8Array(res.length);
        for (let i = 0; i < res.length; i++) mask[i] = Math.min(255, res[i]!);
        added.push({ key: crypto.randomUUID(), fileName: file.name, mask, dims: grid.dims, spacing: grid.spacing });
      }
      setFiles((f) => [...f, ...added]);
    } catch (e) {
      setError(`Could not read the reader mask: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  /** The chosen readers on one grid, mapped onto the label schema when one is active. */
  async function collectReaders(): Promise<ReaderInput[]> {
    const out: ReaderInput[] = [];
    for (const id of picked) {
      const seg = await ohifBridge.readSegmentation(id);
      const mask = new Uint8Array(seg.labels.length);
      for (let i = 0; i < mask.length; i++) mask[i] = Math.min(255, seg.labels[i]!);
      out.push({ reader: labels[out.length]!, mask, dims: seg.dims, spacing: seg.spacing, names: segmentNameMap(seg.segments) });
    }
    for (const f of files) out.push({ reader: labels[out.length]!, mask: f.mask, dims: f.dims, spacing: f.spacing });
    if (out.length < 2) throw new Error('Choose at least two readers.');
    const [d0, d1, d2] = out[0]!.dims;
    const off = out.find((r) => r.dims[0] !== d0 || r.dims[1] !== d1 || r.dims[2] !== d2);
    if (off) throw new Error(`"${off.reader}" is on a different grid (${off.dims.join('×')}, not ${out[0]!.dims.join('×')}). Use segmentations of the same series.`);
    if (!labelSchema) return out;
    const aligned = alignToLabelSchema(
      out.map((r) => ({ mask: r.mask, ...(r.names ? { names: r.names } : {}) })),
      labelSchema
    );
    return out.map((r, i) => ({ ...r, mask: aligned[i]!.mask, names: aligned[i]!.names }));
  }

  async function onAgreement() {
    setError(null);
    setNotice(null);
    setBusy('Comparing readers…');
    try {
      const readers = await collectReaders();
      const grid = { dims: readers[0]!.dims, spacing: readers[0]!.spacing };
      const result = await inWorker(
        (api) => api.computeReaderAgreement(readers.map(({ reader, mask }) => ({ reader, mask })), grid),
        () => segmentationAgreement(readers, grid)
      );
      setAgreement({ result, names: readers.map((r) => r.names) });
      const pairs = pairMacro(result);
      addReaderCase({ caseId, readers: result.readers, pairDice: pairs });
      const mean = pairs.reduce((s, p) => s + p.value, 0) / Math.max(1, pairs.length);
      setNotice(
        pairs.length
          ? `${count(result.readers.length, 'reader')}: mean pairwise Dice ${f3(mean)} over ${count(pairs.length, 'pair')}. Added to the reader range for "${caseId}".`
          : 'No reader drew any label.'
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function onBuild() {
    setError(null);
    setNotice(null);
    setBusy('Building the consensus…');
    try {
      const readers = await collectReaders();
      const inputs = readers.map(({ reader, mask }) => ({ reader, mask }));
      const summary = await inWorker(
        (api) => api.computeConsensus(inputs, method),
        () => {
          const { probability: _p, ...rest } = buildConsensus(inputs, method);
          return rest;
        }
      );
      const dims = readers[0]!.dims;
      const spacing = readers[0]!.spacing;
      const record = await consensusRecord(inputs, summary, { dims, spacing });
      const sources = readers.map((r) => r.names);
      const names: Record<number, string> = {};
      for (const l of summary.labels) names[l] = labelName(l, sources);
      setBuilt({ summary, record, names, dims, spacing });
      setNotice(`Built a ${method} consensus of ${count(readers.length, 'reader')}: fingerprint ${shortFingerprint(record.fingerprint)}.`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(null);
    }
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

  async function onReadsFile(file: File | undefined) {
    setReadsError(null);
    setReads(null);
    if (!file) return;
    try {
      const table = await readTableFile(file.name, new Uint8Array(await file.arrayBuffer()));
      setReadsTable({ name: file.name, table });
      setReads(caseAgreement(caseReadsFromTable(table, readKind), readKind));
    } catch (e) {
      setReadsError((e as Error).message);
    }
  }

  function onReadKind(kind: ReadKind) {
    setReadKind(kind);
    setReadsError(null);
    if (!readsTable) return;
    try {
      setReads(caseAgreement(caseReadsFromTable(readsTable.table, kind), kind));
    } catch (e) {
      setReads(null);
      setReadsError((e as Error).message);
    }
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
            Results and records name readers as shown in the boxes; file and segmentation names are not kept.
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
        {busy && <p className="text-body-sm text-muted" role="status">{busy}</p>}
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

      {band && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line bg-raised px-2 py-1 text-body-sm">
          <span>
            Reader range: {count(band.cases, 'case')}, {count(band.pairs, 'reader pair')}, pairwise Dice {f3(band.min)} to {f3(band.max)} (mean {f3(band.mean)}).
            The Leaderboard and the report set each model against it.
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
          ["Fleiss' kappa", f3(a.fleiss.coefficient), ci(a.fleiss.low, a.fleiss.high)],
          ["Gwet's AC1", f3(a.ac1.coefficient), ci(a.ac1.low, a.ac1.high)],
          ["Krippendorff's alpha (nominal)", f3(a.alpha.alpha), ''],
        ]
      : [
          ['ICC(2,1), absolute agreement', a.icc ? f3(a.icc.icc21.icc) : 'n/a', a.icc ? ci(a.icc.icc21.low, a.icc.icc21.high) : ''],
          ['ICC(3,1), consistency', a.icc ? f3(a.icc.icc31.icc) : 'n/a', a.icc ? ci(a.icc.icc31.low, a.icc.icc31.high) : ''],
          ["Krippendorff's alpha (interval)", f3(a.alpha.alpha), ''],
        ];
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
    </div>
  );
}
