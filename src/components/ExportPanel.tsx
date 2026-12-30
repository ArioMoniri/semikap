import { markWorkSaved, segmentationKey } from '../lib/state/unsaved-work';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Copy, Download, FileJson } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { selectVolume, useAppStoreLater } from '../lib/state/use-app-store-later';
import { gzipBytes, writeNifti1Uint8 } from '../lib/export/nifti';
import { useLabelSchemaStore } from '../lib/labels/store';
import { maskExportName } from '../lib/export/filenames';
import { buildReproducibilityBundle, bundleToBytes } from '../lib/export/repro';
import { runModelOf } from '../lib/inference/run-inputs';
import { saveBytesAs, savedLine, type SavedFile } from '../lib/fs/filesystem';
import { DICOM_SEG_TYPES, type DicomSegType } from '../lib/export/dicom-seg-type';
import { appendAudit } from '../lib/fs/audit';
import { ohifBridge } from '../lib/ohif/instance';
import { maskForExport } from '../lib/export/mask-grid';
import { affineSpacing } from '../lib/inference/orientation';
import { convertedSeriesFor, ensureStudyDisplayed, sourceVolumeFor } from '../lib/ohif/session';
import { ORIENTATION_UNKNOWN_WARNING } from '../lib/ohif/orientation-note';
import { zipStored } from '../lib/export/zip';
import {
  formatMl,
  gridOnSource,
  labelStatsChunked,
  labelTableTsv,
  measuredGrid,
  mlDecimals,
  originWord,
  sliceGapText,
  sliceRangeText,
  voxelVolumeMm3,
  type LabelGrid,
  type LabelRow,
  type LabelStat,
} from '../lib/export/stats';
import { buildLabelsSidecar, labelDetails, labelsFileName, labelsSidecarJson } from '../lib/export/labels-sidecar';
import type { SegmentLabelRef } from '../lib/labels/dicom';
import { dicomSeriesLabel } from '../lib/ohif/bridge-core';
import type { ReadSegmentationResult } from '../lib/ohif/bridge';
import type { SegmentOrigin } from '../lib/ohif/seg-provenance';
import { isExampleStudy } from '../lib/fs/bundled-examples';
import { EmptyState } from './ui/EmptyState';
import { Field, Select } from './ui/Input';
import { InlineMessage, Section } from './ui/Panel';
import { noValueWarning } from '../lib/inference/non-finite';
import { Term } from './ui/Term';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { Button } from './ui/Button';
import { providerLabel } from '../lib/inference/where-models-run';

const KNOWN_EXT = /\.(nii\.gz|nii|nrrd|dcm|dicom)$/i;

/** What the label table shows for one segmentation, as read from the viewer. */
interface LabelTable {
  id: string;
  /** The series the segmentation was made on (not necessarily the one on screen). */
  seriesInstanceUID: string;
  grid: LabelGrid;
  rows: LabelStat[];
  segments: { index: number; label: string }[];
  origins: Map<number, SegmentOrigin>;
  refs: Map<number, SegmentLabelRef>;
  /** The viewer bridge's warning when the series' slices are unevenly spaced. */
  spacingWarning: string | null;
}

/**
 * Measure the labels of a segmentation read from the viewer. The count is
 * chunked (it hands control back every few milliseconds); the read before it
 * (`readSegmentation`, one copy of the whole label map) and the origin check
 * (`segmentOrigins`, which reads the labels again and fingerprints them after
 * an edit) are viewer-bridge code and run in one go on the page's main thread.
 * `signal` stops the count when the answer is no longer wanted.
 */
async function tableOf(id: string, seg: ReadSegmentationResult, signal?: AbortSignal): Promise<LabelTable> {
  const ds = ohifBridge.findDisplaySetForSeries(seg.seriesInstanceUID);
  const spacingWarning = ds ? ohifBridge.spacingWarningOf(ds) : null;
  // A local NIfTI / NRRD file: the steps of the file itself, not of the converted series the viewer shows.
  const grid = gridOnSource(measuredGrid(seg, spacingWarning), sourceVolumeFor(seg.seriesInstanceUID));
  const rows = await labelStatsChunked(seg.labels, grid, seg.segments, signal ? { signal } : {});
  // Who made each label. A segmentation TAMIAS did not write has no record: "not recorded".
  const origins = await ohifBridge.segmentOrigins(id).catch(() => new Map<number, SegmentOrigin>());
  return { id, seriesInstanceUID: seg.seriesInstanceUID, grid, rows, segments: seg.segments, origins, refs: ohifBridge.segmentLabelRefs(id), spacingWarning };
}

async function readLabelTable(id: string, signal?: AbortSignal): Promise<LabelTable> {
  return tableOf(id, await ohifBridge.readSegmentation(id), signal);
}

/** A label name that may wrap after an underscore, hyphen, slash or dot, as model outputs name their labels. */
function breakable(name: string): ReactNode[] {
  return name.split(/(?<=[_\-/.])/).flatMap((part, i) => (i === 0 ? [part] : [<wbr key={i} />, part]));
}

/** The note exports of a series carry when its NIfTI file does not say how it is oriented (#176). */
function orientationNoteFor(seriesInstanceUID: string | undefined): string | null {
  return seriesInstanceUID && sourceVolumeFor(seriesInstanceUID)?.orientationUnknown ? ORIENTATION_UNKNOWN_WARNING : null;
}

/** Put text on the clipboard; the older command is the fallback where the clipboard API is refused. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    area.remove();
    return ok;
  }
}

/** True while the element is laid out and on screen (false inside a hidden step). */
function useShown(ref: RefObject<HTMLElement | null>): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver === 'undefined') {
      setShown(true);
      return;
    }
    const io = new IntersectionObserver((entries) => setShown(entries[entries.length - 1]!.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  return shown;
}

/** The study's name without its extension or "(+N more)": the start of every file name saved here. */
function baseNameOf(v: { name: string } | null | undefined): string {
  return (v?.name ?? 'tamias').replace(/ \(\+\d+ more\)$/, '').replace(KNOWN_EXT, '');
}

/**
 * Export any OHIF segmentation, and show how large its labels are. Masks
 * are read from the viewer, so edits made with OHIF's segmentation tools are
 * included. DICOM-SEG is written by OHIF itself.
 */
export function ExportPanel({ onOpenAnotherExample }: { /** Shows Open › Examples (offered after an example's result). */ onOpenAnotherExample?(): void } = {}) {
  const result = useAppStore((s) => s.result);
  // The open study, in a render after the one that shows it (#240).
  const volume = useAppStoreLater(selectVolume);
  const model = useAppStore((s) => s.model);
  const runMeta = useAppStore((s) => s.runMeta);
  /** The identity the latest run is recorded under (an ensemble with or without its mirror TTA). */
  const ran = useMemo(() => runModelOf(model, runMeta?.model), [model, runMeta]);
  const segmentations = useAppStore((s) => s.segmentations);
  const pushError = useAppStore((s) => s.pushError);
  const labelSchema = useLabelSchemaStore((s) => s.schema);
  const labelLists = useLabelSchemaStore((s) => s.lists);

  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<string>('');
  const [copied, setCopied] = useState(false);
  const [segType, setSegType] = useState<DicomSegType>('binary');
  /** The last file saved from this step, for the "Saved …" line (screen only), and the segmentation selected then. */
  const [savedAs, setSavedAs] = useState<{ file: SavedFile; note?: string; of: string } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const shown = useShown(rootRef);

  // Default to the segmentation the latest model run wrote.
  const segmentationId = useMemo(() => {
    if (picked && segmentations.some((s) => s.segmentationId === picked)) return picked;
    if (result?.segmentationId && segmentations.some((s) => s.segmentationId === result.segmentationId)) {
      return result.segmentationId;
    }
    return segmentations[0]?.segmentationId ?? '';
  }, [picked, segmentations, result]);
  const segLabel = segmentations.find((s) => s.segmentationId === segmentationId)?.label ?? 'segmentation';
  // The line is about the segmentation it was saved from: another one selected clears it.
  const saved = savedAs?.of === segmentationId ? savedAs : null;
  const setSaved = useCallback((x: { file: SavedFile; note?: string }) => setSavedAs({ ...x, of: segmentationId }), [segmentationId]);

  // The labels of the selected segmentation, re-read from the viewer when
  // OHIF reports a change (brush / eraser edits), so they never go stale.
  // Only while this step is on screen: reading a large volume back on every
  // brush stroke would slow drawing down for a table nobody is looking at.
  const [table, setTable] = useState<LabelTable | null>(null);
  const [readError, setReadError] = useState<{ id: string; message: string } | null>(null);
  // From a change in the viewer until the re-read lands, the numbers shown are the old ones: say so.
  const [updating, setUpdating] = useState(false);
  const tableId = useRef('');
  useEffect(() => {
    if (!segmentationId || !shown) return;
    if (tableId.current === segmentationId) setUpdating(true);
    const stop = new AbortController();
    // The first read of a segmentation starts at once; later ones wait for the edits to settle.
    const t = setTimeout(
      () => {
        readLabelTable(segmentationId, stop.signal)
          .then((next) => {
            if (stop.signal.aborted) return;
            tableId.current = next.id;
            setTable(next);
            setReadError(null);
            setUpdating(false);
          })
          .catch((e: unknown) => {
            if (stop.signal.aborted) return;
            setReadError({ id: segmentationId, message: (e as Error).message });
            setUpdating(false);
          });
      },
      tableId.current === segmentationId ? 300 : 0
    );
    return () => {
      stop.abort();
      clearTimeout(t);
    };
  }, [segmentationId, segmentations, shown]);

  // `volume` follows the store a render later (#240); what is saved is named
  // after the study open now, read from the store when the file is written.
  // Masks are named after the series the segmentation was made on, which
  // need not be the one on screen: the name the study was opened under for
  // that series, as the Open step showed it.
  const seriesNameOf = useCallback((seriesUID: string | undefined): string => {
    const open = useAppStore.getState().volume;
    if (!seriesUID || seriesUID === open?.seriesInstanceUID) return open?.name ?? baseNameOf(open);
    const conv = convertedSeriesFor(seriesUID);
    if (conv) return conv.name;
    const ds = ohifBridge.findDisplaySetForSeries(seriesUID);
    return ds ? dicomSeriesLabel(ds) : 'series';
  }, []);
  // Export names carry the model when the mask is the latest model output.
  const modelOf = useCallback(
    (id: string) => (result?.segmentationId === id ? model?.manifest.name ?? null : null),
    [result, model]
  );
  const modelTag = useMemo(() => {
    return model?.manifest.name.replace(/[^A-Za-z0-9._-]+/g, '_') ?? 'model';
  }, [model]);

  const handleExportMask = useCallback(async () => {
    if (!segmentationId) return;
    setBusy('mask');
    try {
      await ensureStudyDisplayed();
      const seg = await ohifBridge.readSegmentation(segmentationId);
      // Local NIfTI / NRRD: write on the file's own grid (shape, voxel order,
      // affine); DICOM / IDC: on the displayed series grid.
      const out = maskForExport(seg, sourceVolumeFor(seg.seriesInstanceUID));
      if (out.labels instanceof Uint16Array) {
        throw new Error('Label values above 255 cannot be written as an 8-bit NIfTI mask.');
      }
      const [srowX, srowY, srowZ] = out.affineRas.map((r) => [r[0]!, r[1]!, r[2]!, r[3]!] as [number, number, number, number]);
      const meta = { dims: out.dims, spacing: affineSpacing(out.affineRas) };
      // A file with no orientation gets a mask with none either, read the same way by every tool (#176).
      const orientationUnknown = !!orientationNoteFor(seg.seriesInstanceUID);
      const bytes = await gzipBytes(
        writeNifti1Uint8({ mask: out.labels, dims: out.dims, spacing: meta.spacing, srowX: srowX!, srowY: srowY!, srowZ: srowZ!, orientationUnknown })
      );
      const suggested = maskExportName({ series: seriesNameOf(seg.seriesInstanceUID), model: modelOf(segmentationId), segmentation: segLabel, kind: 'nifti' });
      const file = await saveBytesAs(bytes, suggested, 'NIfTI label mask', '.gz');
      if (file) {
        setSaved({ file });
        markWorkSaved(segmentationKey(segmentationId));
        await appendAudit({
          kind: 'export',
          message: `Exported mask ${suggested} (${meta.dims.join('×')}, ${(bytes.byteLength / 1024).toFixed(1)} KB)`,
          details: {
            segmentation: segLabel,
            model: ran?.name,
            modelHash: ran?.sha256,
            dims: meta.dims,
            spacing: meta.spacing,
          },
        });
      }
    } catch (e) {
      pushError(`Export failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [segmentationId, segLabel, seriesNameOf, modelOf, ran, pushError, setSaved]);

  // Colours and codes of the labels: from the label list a segment was made
  // from, else by name in the active list, else the colours the model declares.
  const modelColors = result?.segmentationId === segmentationId ? model?.manifest.output.colors : undefined;
  const detailsOf = useCallback(
    (t: LabelTable) =>
      labelDetails(t.segments, { schema: labelSchema, lists: labelLists, refs: t.refs, ...(modelColors ? { colors: modelColors } : {}) }),
    [labelSchema, labelLists, modelColors]
  );

  // The labels file: what each value in the mask means. Read afresh, so it
  // describes the same voxels a mask saved now holds, and counted again on
  // that mask's own grid (the source file's voxel order for a NIfTI / NRRD
  // source), so its slices are where a script reading the NIfTI finds them.
  const handleExportLabels = useCallback(async () => {
    if (!segmentationId) return;
    setBusy('labels');
    try {
      await ensureStudyDisplayed();
      const seg = await ohifBridge.readSegmentation(segmentationId);
      const fresh = await tableOf(segmentationId, seg);
      tableId.current = fresh.id;
      setTable(fresh);
      setReadError(null);
      setUpdating(false);
      const out = maskForExport(seg, sourceVolumeFor(seg.seriesInstanceUID));
      const onMask = await labelStatsChunked(out.labels, { dims: out.dims, spacing: null }, seg.segments);
      const file = buildLabelsSidecar({
        appVersion: __APP_VERSION__,
        grid: fresh.grid,
        stats: fresh.rows,
        mask: { dims: out.dims, stats: onMask },
        origins: fresh.origins,
        details: detailsOf(fresh),
      });
      const mask = maskExportName({ series: seriesNameOf(seg.seriesInstanceUID), model: modelOf(segmentationId), segmentation: segLabel, kind: 'nifti' });
      const suggested = labelsFileName(mask);
      const out2 = await saveBytesAs(new TextEncoder().encode(labelsSidecarJson(file)), suggested, 'TAMIAS labels file', '.json');
      if (out2) {
        setSaved({ file: out2 });
        await appendAudit({
          kind: 'export',
          message: `Saved labels file ${suggested} (${file.labels.length} labels)`,
          details: { segmentation: segLabel, model: ran?.name, modelHash: ran?.sha256, labels: file.labels.length },
        });
      }
    } catch (e) {
      pushError(`Labels file export failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [segmentationId, segLabel, seriesNameOf, modelOf, ran, detailsOf, pushError, setSaved]);

  // A NIfTI / NRRD source is shown as a DICOM series TAMIAS converted (UIDs
  // derived from the file). DICOM-SEG references that series, so offer it
  // for export next to the SEG.
  const converted = volume ? convertedSeriesFor(volume.seriesInstanceUID) : null;
  const handleExportSeries = useCallback(async () => {
    const volume = useAppStore.getState().volume;
    if (!volume) return;
    const conv = convertedSeriesFor(volume.seriesInstanceUID);
    if (!conv) return;
    setBusy('series');
    try {
      const folder = conv.name.replace(KNOWN_EXT, '').replace(/[^A-Za-z0-9._-]+/g, '_') || 'series';
      const files = await Promise.all(
        conv.urls.map(async (u, i) => ({
          name: `${folder}/IM${String(i + 1).padStart(4, '0')}.dcm`,
          data: new Uint8Array(await (await fetch(u)).arrayBuffer()),
        }))
      );
      const bytes = zipStored(files);
      const suggested = `${baseNameOf(volume)}__dicom_series.zip`;
      const file = await saveBytesAs(bytes, suggested, 'DICOM series (ZIP)', '.zip');
      if (file) {
        setSaved({ file });
        await appendAudit({
          kind: 'export',
          message: `Exported converted DICOM series ${suggested} (${files.length} instances)`,
          details: { series: volume.seriesInstanceUID },
        });
      }
    } catch (e) {
      pushError(`DICOM series export failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [pushError, setSaved]);

  const handleExportDicomSeg = useCallback(async () => {
    if (!segmentationId) return;
    try {
      await ensureStudyDisplayed();
      const labels = useLabelSchemaStore.getState();
      const series = table?.id === segmentationId ? table.seriesInstanceUID : undefined;
      const note = orientationNoteFor(series ?? useAppStore.getState().volume?.seriesInstanceUID);
      const { bytes, type } = await ohifBridge.dicomSeg(segmentationId, {
        schema: labels.schema,
        lists: labels.lists,
        type: segType,
        ...(note ? { comments: note } : {}),
      });
      const suggested = maskExportName({ series: seriesNameOf(series), model: modelOf(segmentationId), segmentation: segLabel, kind: 'dicom-seg' });
      const file = await saveBytesAs(bytes, suggested, 'DICOM Segmentation', '.dcm');
      if (file) {
        // A label map cannot hold two segments on one voxel: the viewer wrote the classic binary type instead.
        setSaved({ file, note: type !== segType ? 'Some segments overlap, so it was saved as classic binary.' : `${type === 'binary' ? 'Classic binary' : 'Label map'} DICOM-SEG.` });
        markWorkSaved(segmentationKey(segmentationId));
        await appendAudit({
          kind: 'export',
          message: `Exported DICOM-SEG ${suggested} for "${segLabel}"`,
          details: { segmentation: segLabel, model: ran?.name, modelHash: ran?.sha256, segType: type },
        });
      }
    } catch (e) {
      pushError(`DICOM-SEG export failed: ${(e as Error).message}`);
    }
  }, [segmentationId, segLabel, seriesNameOf, table, modelOf, ran, pushError, segType, setSaved]);

  const handleExportRepro = useCallback(async () => {
    const volume = useAppStore.getState().volume;
    if (!result || !volume || !model) return;
    setBusy('repro');
    try {
      // IDC series have no local file: the bundle identifies them by UID.
      const idcRef = `idc:${volume.studyInstanceUID}/${volume.seriesInstanceUID}`;
      const bundle = await buildReproducibilityBundle({
        inputFileName: volume.source?.name ?? idcRef,
        inputBytes: volume.source?.bytes ?? new TextEncoder().encode(idcRef),
        modelManifest: model.manifest,
        modelBytes: model.bytes,
        // Ensembles: every member, and whether this run used mirror TTA.
        ...(model.members ? { members: model.members } : {}),
        ...(runMeta?.model?.modelHash === model.hash && runMeta.model.tta !== undefined ? { tta: runMeta.model.tta } : {}),
        result,
        provider: runMeta?.provider ?? 'unknown',
        attempted: runMeta?.attempted ?? [],
        startedAt: runMeta?.startedAt ?? new Date().toISOString(),
        appVersion: __APP_VERSION__,
      });
      const bytes = bundleToBytes(bundle);
      const suggested = `${baseNameOf(volume)}__${modelTag}__repro.json`;
      const file = await saveBytesAs(bytes, suggested, 'TAMIAS run details', '.json');
      if (file) {
        setSaved({ file });
        await appendAudit({
          kind: 'export',
          message: `Saved run details ${suggested}`,
          details: { model: ran?.name, modelHash: ran?.sha256 },
        });
      }
    } catch (e) {
      pushError(`Export failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [result, model, runMeta, ran, modelTag, pushError, setSaved]);

  useEffect(() => {
    if (result) {
      void appendAudit({
        kind: 'inference',
        message: `Inference complete in ${(result.elapsedMs / 1000).toFixed(2)}s`,
        details: {
          model: ran?.name,
          modelHash: ran?.sha256,
          provider: runMeta?.provider,
          attempted: runMeta?.attempted,
          dims: result.dims,
          labels: Object.keys(result.labelCounts).length,
        },
      });
    }
    // intentionally only on result change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);

  const segmentPicker =
    segmentations.length > 1 ? (
      <Field label="Segmentation">
        <Select value={segmentationId} onChange={(e) => setPicked(e.target.value)} aria-label="Segmentation to export">
          {segmentations.map((s) => (
            <option key={s.segmentationId} value={s.segmentationId}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
    ) : null;
  const segTypeField = segmentationId ? (
    <fieldset className="flex min-w-0 flex-col gap-1">
      <legend className="mb-1 text-body-sm text-muted">DICOM-SEG type</legend>
      {DICOM_SEG_TYPES.map((t) => (
        <label key={t.value} className="flex min-w-0 items-start gap-2 text-body-sm text-fg">
          <input
            type="radio"
            name="dicom-seg-type"
            value={t.value}
            checked={segType === t.value}
            onChange={() => setSegType(t.value)}
            className="mt-[3px] shrink-0"
          />
          <span className="min-w-0">
            {t.label}
            <span className="block text-caption text-subtle">{t.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  ) : null;
  const segButtons = (
    <div className="flex flex-wrap gap-2">
      <Button variant="primary" onClick={handleExportMask} disabled={busy !== null || !segmentationId}>
        <Download /> {busy === 'mask' ? 'Saving' : 'Save NIfTI (.nii.gz)'}
      </Button>
      <Button
        onClick={handleExportDicomSeg}
        disabled={busy !== null || !segmentationId}
        title="DICOM Segmentation written by the viewer, referencing the displayed series."
      >
        DICOM-SEG
      </Button>
      {converted && (
        <Button
          onClick={handleExportSeries}
          disabled={busy !== null}
          title="The DICOM series the viewer shows, converted from your file on this device. The DICOM-SEG refers to it."
        >
          {busy === 'series' ? 'Saving' : 'Converted DICOM series (.zip)'}
        </Button>
      )}
    </div>
  );

  if (!result && segmentations.length === 0) {
    return (
      <div ref={rootRef}>
        <Section title="Export">
          <EmptyState compact title="Nothing to export yet">
            Run a model in the Run step, or draw a segmentation in the viewer.
          </EmptyState>
        </Section>
      </div>
    );
  }

  const current = table?.id === segmentationId ? table : null;
  const failed = readError?.id === segmentationId ? readError.message : null;
  const details = current ? detailsOf(current) : null;
  const rows: LabelRow[] = current ? current.rows.map((r) => ({ ...r, origin: originWord(current.origins.get(r.index)) })) : [];
  // Without a trusted voxel size there are no volumes: the table shows voxels.
  const inMl = current ? voxelVolumeMm3(current.grid) !== null : true;
  // One number of decimals for the column, so the volumes line up on the point.
  const decimals = mlDecimals(rows.map((r) => r.ml));
  const anyColor = !!details && rows.some((r) => details.get(r.index)?.color);

  const copyTable = async () => {
    if (await copyText(labelTableTsv(rows))) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } else {
      pushError('The table could not be copied: this browser did not allow the clipboard.');
    }
  };

  return (
    <div ref={rootRef}>
      <Section title="Export">
        {segmentPicker}
        {segTypeField}
        {segButtons}
        <p role="status" aria-label="Last saved file" className="text-body-sm text-muted [overflow-wrap:anywhere]">
          {saved ? `${savedLine(saved.file)}.${saved.note ? ` ${saved.note}` : ''}` : ''}
        </p>
        <div className="flex flex-wrap gap-x-1 gap-y-0.5">
          {segmentationId && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleExportLabels}
              disabled={busy !== null}
              title="What each value in the mask means: name, colour, codes, volume, slices, origin. Named like the mask; nothing on the patient."
            >
              <FileJson /> {busy === 'labels' ? 'Saving' : 'Save labels file (JSON)'}
            </Button>
          )}
          {result && (
            <Button variant="ghost" size="sm" onClick={handleExportRepro} disabled={busy !== null} title="Input and model hashes, run settings and per-label counts">
              <FileJson /> {busy === 'repro' ? 'Saving' : 'Save run details (JSON)'}
            </Button>
          )}
        </div>
      </Section>
      {result && (
        <Section title="Result">
          {isExampleStudy(volume) && <p className="text-body-sm font-medium text-fg">Example result. Not a clinical model.</p>}
          <p className="text-body-sm text-muted">
            Finished in {(result.elapsedMs / 1000).toFixed(1)} s{runMeta ? ` on ${providerLabel(runMeta.provider)}` : ''}.
          </p>
          {result.noValueVoxels ? (
            <InlineMessage tone="warning" role="note">
              {noValueWarning(result.noValueVoxels)}
            </InlineMessage>
          ) : null}
          {isExampleStudy(volume) && onOpenAnotherExample && (
            <Button size="sm" onClick={onOpenAnotherExample}>
              Open another example
            </Button>
          )}
        </Section>
      )}
      {segmentationId && (
        <Section
          title="Label volumes"
          actions={
            rows.length > 0 && (
              <>
                <span role="status" className="text-caption text-muted">
                  {copied ? 'Copied' : ''}
                </span>
                <Button variant="ghost" size="xs" onClick={() => void copyTable()} title="Copy the table as tab-separated text, to paste into a spreadsheet">
                  <Copy /> Copy
                </Button>
              </>
            )
          }
        >
          {!current && !failed && (
            <p role="status" className="text-body-sm text-muted">
              Reading the labels from the viewer
            </p>
          )}
          {failed && (
            <InlineMessage tone="warning" role="status">
              The labels could not be read from the viewer: {failed}
            </InlineMessage>
          )}
          {current && rows.length === 0 && <p className="text-body-sm text-muted">This segmentation has no labels yet.</p>}
          {current && rows.length > 0 && (
            <>
              <Table
                aria-label="Label volumes"
                aria-busy={updating}
                aria-describedby="label-volumes-state"
                className={updating ? 'table-fixed opacity-60 transition-opacity' : 'table-fixed transition-opacity'}
              >
                <colgroup>
                  <col />
                  <col className="w-[62px]" />
                  <col className="w-[64px]" />
                  <col className="w-[64px]" />
                </colgroup>
                <THead>
                  <tr>
                    <Th className="px-1.5">Label</Th>
                    <Th numeric className="h-auto whitespace-normal px-1.5 py-1 leading-tight">
                      {inMl ? 'Volume (mL)' : 'Voxels'}
                    </Th>
                    <Th
                      numeric
                      className="px-1.5"
                      title="First and last slice the label is on: the position in the stack, the viewer's number in brackets (78/154)"
                    >
                      Slices
                    </Th>
                    <Th className="px-1.5">
                      <Term id="label-origin">Origin</Term>
                    </Th>
                  </tr>
                </THead>
                <tbody>
                  {rows.map((r) => {
                    const color = details?.get(r.index)?.color;
                    const slices = sliceRangeText(r);
                    const gap = sliceGapText(r);
                    return (
                      <Tr key={r.index}>
                        <Td className="px-1.5 py-1 leading-tight">
                          <span className="flex min-w-0 items-start gap-1.5">
                            {anyColor && (
                              <span
                                aria-hidden
                                className={
                                  color
                                    ? 'mt-[3px] inline-block h-2.5 w-2.5 shrink-0 rounded-sm'
                                    : 'mt-[3px] inline-block h-2.5 w-2.5 shrink-0 rounded-sm border border-line-strong'
                                }
                                style={color ? { background: color } : undefined}
                              />
                            )}
                            {/* A long name wraps instead of being cut: "Left lung, upper lobe" and "…, lower lobe" must stay apart. */}
                            <span className="min-w-0 [overflow-wrap:anywhere]" data-cell>
                              {breakable(r.label)}
                            </span>
                          </span>
                        </Td>
                        <Td numeric className="px-1.5" title={`${r.voxels.toLocaleString('en')} voxels`}>
                          <span data-cell>{inMl && r.ml !== null ? formatMl(r.ml, decimals) : r.voxels.toLocaleString('en')}</span>
                          {inMl && <span className="sr-only">, {r.voxels.toLocaleString('en')} voxels</span>}
                        </Td>
                        <Td numeric className="px-1.5 leading-tight" title={r.sliceCount ? `On ${r.sliceCount} ${r.sliceCount === 1 ? 'slice' : 'slices'}` : 'On no slice'}>
                          {/* A label with gaps shows its slice count: "1–154" alone would read as 154 slices. */}
                          <span data-cell aria-hidden={r.sliceCount > 0}>
                            {slices}
                            {gap && <span className="block whitespace-normal text-caption text-muted">{` ${gap}`}</span>}
                          </span>
                          {r.sliceCount > 0 && (
                            <span className="sr-only">
                              {r.firstSlice === r.lastSlice ? `slice ${slices}` : `slices ${r.firstSlice! + 1} to ${r.lastSlice! + 1}`}, on {r.sliceCount}{' '}
                              {r.sliceCount === 1 ? 'slice' : 'slices'}
                            </span>
                          )}
                        </Td>
                        <Td className="whitespace-normal px-1.5 py-0.5 leading-tight">{r.origin}</Td>
                      </Tr>
                    );
                  })}
                </tbody>
              </Table>
              {!inMl && (
                <InlineMessage tone="warning" role="note">
                  {current.spacingWarning
                    ? `${current.spacingWarning} Volumes are left out; the table counts voxels.`
                    : current.grid.dims[2] === 1
                      ? 'This series has one slice, so its slice spacing is not known. Volumes are left out; the table counts voxels.'
                      : 'This series does not give a usable voxel size. Volumes are left out; the table counts voxels.'}
                </InlineMessage>
              )}
              <p id="label-volumes-state" role="status" className="text-caption text-subtle">
                {updating
                  ? 'Updating: the viewer changed, so these numbers are being read again.'
                  : 'Read from the viewer, so your edits are included.'}{' '}
                Research use only; not for clinical decisions.
              </p>
            </>
          )}
        </Section>
      )}
    </div>
  );
}
