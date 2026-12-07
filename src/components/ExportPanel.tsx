import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, FileJson, ShieldAlert, Image as ImageIcon, FileBox } from 'lucide-react';
import { useAppStore } from '../lib/state/store';
import { gzipBytes, writeNifti1Uint8 } from '../lib/export/nifti';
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './ui/Card';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';

const KNOWN_EXT = /\.(nii\.gz|nii|nrrd|dcm|dicom)$/i;

/**
 * Export the model result and any OHIF segmentation. Masks are read from
 * the viewer, so edits made with OHIF's segmentation tools are included.
 * DICOM-SEG is written by OHIF itself.
 */
export function ExportPanel() {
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
      const bytes = await ohifBridge.dicomSegBytes(segmentationId);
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
      const ok = await saveBytes(bytes, suggested, 'TAMIAS reproducibility bundle', '.json');
      if (ok) {
        await appendAudit({
          kind: 'export',
          message: `Exported reproducibility bundle ${suggested}`,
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
    segmentations.length > 0 ? (
      <label className="flex items-center gap-2 text-xs">
        <span className="shrink-0 text-slate-500">Segmentation</span>
        <select
          value={segmentationId}
          onChange={(e) => setPicked(e.target.value)}
          className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-900"
          aria-label="Segmentation to export"
        >
          {segmentations.map((s) => (
            <option key={s.segmentationId} value={s.segmentationId}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
    ) : null;
  const segButtons = (
    <div className="flex flex-wrap gap-1.5">
      <Button size="sm" onClick={handleExportMask} disabled={busy !== null || !segmentationId} className="gap-1.5">
        <Download className="h-3.5 w-3.5" /> {busy === 'mask' ? 'Saving…' : 'Save .nii'}
      </Button>
      <Button
        size="sm"
        variant="outline"
        onClick={handleExportDicomSeg}
        disabled={busy !== null || !segmentationId}
        className="gap-1.5"
        title="DICOM Segmentation written by the viewer, referencing the displayed series."
      >
        <FileBox className="h-3.5 w-3.5" /> DICOM-SEG
      </Button>
      {converted && (
        <Button
          size="sm"
          variant="outline"
          onClick={handleExportSeries}
          disabled={busy !== null}
          className="gap-1.5"
          title="The DICOM series the viewer shows, converted from your file on this device. The DICOM-SEG refers to it."
        >
          <FileBox className="h-3.5 w-3.5" /> {busy === 'series' ? 'Saving…' : 'Converted DICOM series (.zip)'}
        </Button>
      )}
    </div>
  );

  if (!result) {
    return (
      <Card>
        <CardContent className="space-y-2 pt-4 text-xs text-slate-500">
          {segmentPicker ? (
            <>
              {segmentPicker}
              {segButtons}
            </>
          ) : (
            'Run inference or create a segmentation in the viewer to enable export.'
          )}
        </CardContent>
      </Card>
    );
  }

  const labels = model?.manifest.output.labels ?? {};
  const colors = model?.manifest.output.colors ?? {};
  const spacing = stats?.id === segmentationId ? stats.spacing : result.spacing;
  const voxToMl = (spacing[0] * spacing[1] * spacing[2]) / 1000;
  const voxToMm2Surface = (spacing[0] + spacing[1] + spacing[2]) / 3;
  const rows: { index: number; label: string; voxels: number; ml: number }[] =
    stats?.id === segmentationId
      ? stats.rows
      : Object.entries(result.labelCounts)
          .filter(([k]) => k !== '0')
          .map(([k, voxels]) => ({ index: Number(k), label: labels[Number(k)] ?? `class ${k}`, voxels, ml: voxels * voxToMl }));

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
        <div className="space-y-1">
          <CardTitle>Result</CardTitle>
          <CardDescription>
            Inference completed in {(result.elapsedMs / 1000).toFixed(1)}s
            {runMeta ? ` · ${runMeta.provider.toUpperCase()}` : ''}
          </CardDescription>
        </div>
        <Button
          size="sm"
          variant="outline"
          onClick={handleExportRepro}
          disabled={busy !== null}
          className="gap-1.5"
          title="Input and model hashes, run settings and per-label counts"
        >
          <FileJson className="h-3.5 w-3.5" /> {busy === 'repro' ? 'Saving…' : 'Repro JSON'}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {segmentPicker}
        {segButtons}
        <table className="w-full text-xs">
          <thead className="text-slate-500">
            <tr>
              <th className="py-0.5 text-left font-normal">Label</th>
              <th className="py-0.5 text-right font-normal">Voxels</th>
              <th className="py-0.5 text-right font-normal">Volume</th>
              <th className="py-0.5 text-right font-normal" title="Voxel-perimeter approximation; for indicative comparisons only.">
                Surface≈
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ index: idx, label: name, voxels: count, ml }) => {
              const k = String(idx);
              const color = colors[idx] ?? '#22c55e';
              // Crude surface approximation: cube-root proxy of the voxel
              // count multiplied by mean spacing; explicitly indicative.
              const surfaceMm2 = Math.pow(count, 2 / 3) * 6 * voxToMm2Surface * voxToMm2Surface;
              return (
                <tr key={k} className="border-t border-slate-100">
                  <td className="flex items-center gap-2 py-0.5">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-sm"
                      style={{ background: color }}
                    />
                    {name}
                  </td>
                  <td className="py-0.5 text-right tabular-nums">{count.toLocaleString()}</td>
                  <td className="py-0.5 text-right tabular-nums">{ml.toFixed(2)} mL</td>
                  <td className="py-0.5 text-right tabular-nums">
                    {surfaceMm2.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex items-center gap-2 text-[11px] text-slate-500">
          <ImageIcon className="h-3 w-3" />
          Read from the viewer, so edits are included. Surface area is a marching-cubes-free voxel
          approximation, not a true mesh measurement.
        </div>
        <Badge variant="warn" className="gap-1">
          <ShieldAlert className="h-3 w-3" /> Research Use Only — not for clinical decision-making.
        </Badge>
      </CardContent>
    </Card>
  );
}
