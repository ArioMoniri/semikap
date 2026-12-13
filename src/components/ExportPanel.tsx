import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileJson } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { gzipBytes, writeNifti1Uint8 } from '../lib/export/nifti';
import { useLabelSchemaStore } from '../lib/labels/store';
import { maskExportName } from '../lib/export/filenames';
import { buildReproducibilityBundle, bundleToBytes } from '../lib/export/repro';
import { saveBytes } from '../lib/fs/filesystem';
import { appendAudit } from '../lib/fs/audit';
import { ohifBridge } from '../lib/ohif/instance';
import { maskForExport } from '../lib/export/mask-grid';
import { affineSpacing } from '../lib/inference/orientation';
import { convertedSeriesFor, ensureStudyDisplayed, sourceVolumeFor } from '../lib/ohif/session';
import { zipStored } from '../lib/export/zip';
import { labelStats, type LabelStat } from '../lib/export/stats';
import { isExampleStudy } from '../lib/fs/bundled-examples';
import { EmptyState } from './ui/EmptyState';
import { Field, Select } from './ui/Input';
import { Section } from './ui/Panel';
import { Table, THead, Td, Th, Tr } from './ui/Table';
import { Button } from './ui/Button';

const KNOWN_EXT = /\.(nii\.gz|nii|nrrd|dcm|dicom)$/i;

/**
 * Export the model result and any OHIF segmentation. Masks are read from
 * the viewer, so edits made with OHIF's segmentation tools are included.
 * DICOM-SEG is written by OHIF itself.
 */
export function ExportPanel({ onOpenAnotherExample }: { /** Shows Open › Examples (offered after an example's result). */ onOpenAnotherExample?(): void } = {}) {
  const result = useAppStore((s) => s.result);
  const volume = useAppStore((s) => s.volume);
  const model = useAppStore((s) => s.model);
  const runMeta = useAppStore((s) => s.runMeta);
  const segmentations = useAppStore((s) => s.segmentations);
  const pushError = useAppStore((s) => s.pushError);

  const [busy, setBusy] = useState<string | null>(null);
  const [picked, setPicked] = useState<string>('');

  // Default to the segmentation the latest model run wrote.
  const segmentationId = useMemo(() => {
    if (picked && segmentations.some((s) => s.segmentationId === picked)) return picked;
    if (result?.segmentationId && segmentations.some((s) => s.segmentationId === result.segmentationId)) {
      return result.segmentationId;
    }
    return segmentations[0]?.segmentationId ?? '';
  }, [picked, segmentations, result]);
  const segLabel = segmentations.find((s) => s.segmentationId === segmentationId)?.label ?? 'segmentation';

  // Label volumes of the selected segmentation, re-read from the viewer when
  // OHIF reports a change (brush / eraser edits), so they never go stale.
  const [stats, setStats] = useState<{ id: string; spacing: [number, number, number]; rows: LabelStat[] } | null>(null);
  useEffect(() => {
    if (!segmentationId) {
      setStats(null);
      return;
    }
    let cancelled = false;
    const t = setTimeout(() => {
      ohifBridge
        .readSegmentation(segmentationId)
        .then((seg) => {
          if (!cancelled) setStats({ id: segmentationId, spacing: seg.spacing, rows: labelStats(seg.labels, seg.spacing, seg.segments) });
        })
        .catch(() => {
          if (!cancelled) setStats(null);
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [segmentationId, segmentations]);

  const baseName = useMemo(() => {
    const v = volume?.name ?? 'tamias';
    return v.replace(/ \(\+\d+ more\)$/, '').replace(KNOWN_EXT, '');
  }, [volume]);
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
      const bytes = await gzipBytes(writeNifti1Uint8({ mask: out.labels, dims: out.dims, spacing: meta.spacing, srowX: srowX!, srowY: srowY!, srowZ: srowZ! }));
      const suggested = maskExportName({ series: volume?.name ?? baseName, model: modelOf(segmentationId), segmentation: segLabel, kind: 'nifti' });
      const ok = await saveBytes(bytes, suggested, 'NIfTI label mask', '.gz');
      if (ok) {
        await appendAudit({
          kind: 'export',
          message: `Exported mask ${suggested} (${meta.dims.join('×')}, ${(bytes.byteLength / 1024).toFixed(1)} KB)`,
          details: {
            segmentation: segLabel,
            model: model?.manifest.name,
            modelHash: model?.hash,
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
  }, [segmentationId, segLabel, baseName, volume, modelOf, model, pushError]);

  // A NIfTI / NRRD source is shown as a DICOM series TAMIAS converted (UIDs
  // derived from the file). DICOM-SEG references that series, so offer it
  // for export next to the SEG.
  const converted = volume ? convertedSeriesFor(volume.seriesInstanceUID) : null;
  const handleExportSeries = useCallback(async () => {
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
      const suggested = `${baseName}__dicom_series.zip`;
      const ok = await saveBytes(bytes, suggested, 'DICOM series (ZIP)', '.zip');
      if (ok) {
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
  }, [volume, baseName, pushError]);

  const handleExportDicomSeg = useCallback(async () => {
    if (!segmentationId) return;
    try {
      await ensureStudyDisplayed();
      const labels = useLabelSchemaStore.getState();
      const bytes = await ohifBridge.dicomSegBytes(segmentationId, { schema: labels.schema, lists: labels.lists });
      const suggested = maskExportName({ series: volume?.name ?? baseName, model: modelOf(segmentationId), segmentation: segLabel, kind: 'dicom-seg' });
      if (await saveBytes(bytes, suggested, 'DICOM Segmentation', '.dcm')) {
        await appendAudit({
          kind: 'export',
          message: `Exported DICOM-SEG ${suggested} for "${segLabel}"`,
          details: { segmentation: segLabel, model: model?.manifest.name, modelHash: model?.hash },
        });
      }
    } catch (e) {
      pushError(`DICOM-SEG export failed: ${(e as Error).message}`);
    }
  }, [segmentationId, segLabel, baseName, volume, modelOf, model, pushError]);

  const handleExportRepro = useCallback(async () => {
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
        result,
        provider: runMeta?.provider ?? 'unknown',
        attempted: runMeta?.attempted ?? [],
        startedAt: runMeta?.startedAt ?? new Date().toISOString(),
        appVersion: __APP_VERSION__,
      });
      const bytes = bundleToBytes(bundle);
      const suggested = `${baseName}__${modelTag}__repro.json`;
      const ok = await saveBytes(bytes, suggested, 'TAMIAS run details', '.json');
      if (ok) {
        await appendAudit({
          kind: 'export',
          message: `Saved run details ${suggested}`,
          details: { model: model.manifest.name, modelHash: model.hash },
        });
      }
    } catch (e) {
      pushError(`Export failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  }, [result, volume, model, runMeta, baseName, modelTag, pushError]);

  useEffect(() => {
    if (result) {
      void appendAudit({
        kind: 'inference',
        message: `Inference complete in ${(result.elapsedMs / 1000).toFixed(2)}s`,
        details: {
          model: model?.manifest.name,
          modelHash: model?.hash,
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

  if (!result) {
    return (
      <Section title="Export">
        {segmentations.length > 0 ? (
          <>
            {segmentPicker}
            {segButtons}
          </>
        ) : (
          <EmptyState compact title="Nothing to export yet">
            Run a model in the Run step, or draw a segmentation in the viewer.
          </EmptyState>
        )}
      </Section>
    );
  }

  const labels = model?.manifest.output.labels ?? {};
  const colors = model?.manifest.output.colors ?? {};
  const spacing = stats?.id === segmentationId ? stats.spacing : result.spacing;
  const voxToMl = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  const rows: { index: number; label: string; voxels: number; ml: number }[] =
    stats?.id === segmentationId
      ? stats.rows
      : Object.entries(result.labelCounts)
          .filter(([k]) => k !== '0')
          .map(([k, voxels]) => ({ index: Number(k), label: labels[Number(k)] ?? `class ${k}`, voxels, ml: voxels * voxToMl }));

  return (
    <>
      <Section title="Export">
        {segmentPicker}
        {segButtons}
        <Button variant="ghost" size="sm" onClick={handleExportRepro} disabled={busy !== null} title="Input and model hashes, run settings and per-label counts">
          <FileJson /> {busy === 'repro' ? 'Saving' : 'Save run details (JSON)'}
        </Button>
      </Section>
      <Section title="Result">
        {isExampleStudy(volume) && <p className="text-body-sm font-medium text-fg">Example result. Not a clinical model.</p>}
        <p className="text-body-sm text-muted">
          Finished in {(result.elapsedMs / 1000).toFixed(1)} s{runMeta ? ` on ${runMeta.provider.toUpperCase()}` : ''}.
        </p>
        <Table aria-label="Labels" className="table-fixed">
          <colgroup>
            <col />
            <col className="w-[72px]" />
            <col className="w-[84px]" />
          </colgroup>
          <THead>
            <tr>
              <Th>Label</Th>
              <Th numeric>Voxels</Th>
              <Th numeric>Volume (mL)</Th>
            </tr>
          </THead>
          <tbody>
            {rows.map(({ index: idx, label: name, voxels: count, ml }) => {
              const color = colors[idx];
              return (
                <Tr key={idx}>
                  <Td>
                    <span className="flex min-w-0 items-center gap-2" title={name}>
                      <span
                        aria-hidden
                        className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm bg-data-1"
                        style={color ? { background: color } : undefined}
                      />
                      <span className="truncate">{name}</span>
                    </span>
                  </Td>
                  <Td numeric>{count.toLocaleString('en')}</Td>
                  <Td numeric>{ml.toFixed(2)}</Td>
                </Tr>
              );
            })}
          </tbody>
        </Table>
        <p className="text-caption text-subtle">
          Read from the viewer, so your edits are included. Research use only; not for clinical decisions.
        </p>
        {isExampleStudy(volume) && onOpenAnotherExample && (
          <Button size="sm" onClick={onOpenAnotherExample}>
            Open another example
          </Button>
        )}
      </Section>
    </>
  );
}
