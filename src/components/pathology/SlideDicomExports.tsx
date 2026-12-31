import { useState } from 'react';
import { FileBox } from 'lucide-react';
import { Button } from '../ui/Button';
// Through the export panel's de-identification check, as every export (#378).
import { saveBytes } from '../../lib/pathology/deid/save';
import { asBytes } from '../../types';
import type { SlideMetadata } from '../../types';
import { buildSlideAnnotations, buildSlideSeg, buildSlideSr, type SlideDicomContext } from '../../lib/pathology/dicom-export';
import {
  annotationFromMeasurement,
  annotationsFromResult,
  segFromBrush,
  segFromResult,
  segFromSam,
  srGroupsFrom,
} from '../../lib/pathology/dicom-export-sources';
import type { DistanceMeasurement, OsdViewer } from '../../lib/pathology/osd-viewer';
import type { ModelResult, SlideCalibration } from './PathologyShell';
import type { SamMaskRecord } from './PathologyExportPanel';

interface Props {
  result: ModelResult | null;
  meta: SlideMetadata | null;
  mpp: SlideCalibration | null;
  measurement: DistanceMeasurement | null;
  samMask: SamMaskRecord | null;
  slideHash: Promise<string> | null;
  viewer(): OsdViewer | null;
  brushNames: readonly string[];
  /** File name stem for an export, neutral (never the slide's file name). */
  stemOf(what: string): Promise<string | null>;
}

type Source = 'result' | 'brush' | 'sam';

/** DICOM exports of the slide's work (A4): SEG, Bulk Simple Annotations, SR TID 1500. */
export function SlideDicomExports({ result, meta, mpp, measurement, samMask, slideHash, viewer, brushNames, stemOf }: Props) {
  const [note, setNote] = useState<string | null>(null);
  const [segSource, setSegSource] = useState<Source>('result');

  const context = async (): Promise<SlideDicomContext | null> => {
    if (!meta || !mpp) {
      setNote('Set the scan resolution first: DICOM objects record the size of a pixel.');
      return null;
    }
    const sha256 = slideHash ? await slideHash.catch(() => null) : null;
    return {
      width: meta.width,
      height: meta.height,
      mppX: mpp.x,
      mppY: mpp.y,
      sha256,
      version: __APP_VERSION__,
      ...(meta.dicomRef ? { dicom: meta.dicomRef } : {}),
    };
  };
  const save = async (what: string, build: (ctx: SlideDicomContext) => Uint8Array | null, empty: string) => {
    setNote(null);
    const ctx = await context();
    if (!ctx) return;
    let bytes: Uint8Array | null;
    try {
      bytes = build(ctx);
    } catch (e) {
      setNote((e as Error).message);
      return;
    }
    if (!bytes) {
      setNote(empty);
      return;
    }
    const stem = await stemOf(what);
    if (!stem) return;
    const saved = await saveBytes(asBytes(bytes), `${stem}.dcm`, 'DICOM file', '.dcm');
    if (saved) setNote(meta?.dicomRef ? 'Saved. It refers to the DICOM slide it was made on.' : 'Saved. The slide is not DICOM, so the file refers to no image; its description gives the slide’s SHA-256.');
  };

  const seg = () =>
    save(
      `seg-${segSource}`,
      (ctx) => {
        const v = viewer();
        const fields =
          segSource === 'result'
            ? result && mpp
              ? segFromResult(result.output, result.model.manifest, mpp)
              : null
            : segSource === 'brush'
              ? v && meta
                ? segFromBrush(v.getBrushBuffer(), meta, brushNames)
                : null
              : samMask
                ? segFromSam(samMask)
                : null;
        return fields ? buildSlideSeg({ ctx, ...fields }) : null;
      },
      segSource === 'result' ? 'No segmentation, classification or heatmap result to export.' : segSource === 'brush' ? 'Nothing is painted with the brush.' : 'No SAM mask is kept.'
    );
  const ann = () =>
    save(
      'annotations',
      (ctx) => {
        const groups = [
          ...(result ? annotationsFromResult(result.output, result.model.manifest) : []),
          ...(measurement ? [annotationFromMeasurement(measurement)] : []),
        ];
        return groups.length ? buildSlideAnnotations(ctx, groups) : null;
      },
      'No detections or ruler measurement to export.'
    );
  const sr = () =>
    save(
      'measurements',
      (ctx) => {
        const groups = srGroupsFrom({ measurement, result: result ? { out: result.output, manifest: result.model.manifest } : null, slideMpp: mpp });
        return groups.length ? buildSlideSr(ctx, groups, { device: `TAMIAS ${__APP_VERSION__}` }) : null;
      },
      'No measurement, class area or count to export.'
    );

  return (
    <div className="space-y-1.5" data-testid="dicom-exports">
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor="dicom-seg-source" className="text-caption">
          Segmentation from
        </label>
        <select
          id="dicom-seg-source"
          value={segSource}
          onChange={(e) => setSegSource(e.target.value as Source)}
          className="rounded border border-line bg-raised px-1.5 py-0.5 text-caption"
        >
          <option value="result">Model result</option>
          <option value="brush">Brush mask</option>
          <option value="sam">SAM mask</option>
        </select>
      </div>
      <Button size="sm" variant="outline" className="w-full justify-start gap-1.5" disabled={!meta} onClick={() => void seg()}>
        <FileBox className="h-3.5 w-3.5" /> DICOM SEG
      </Button>
      <Button size="sm" variant="outline" className="w-full justify-start gap-1.5" disabled={!meta} onClick={() => void ann()}>
        <FileBox className="h-3.5 w-3.5" /> DICOM annotations (detections, ruler)
      </Button>
      <Button size="sm" variant="outline" className="w-full justify-start gap-1.5" disabled={!meta} onClick={() => void sr()}>
        <FileBox className="h-3.5 w-3.5" /> DICOM SR measurement report
      </Button>
      {note ? (
        <p className="text-caption text-muted" role="status">
          {note}
        </p>
      ) : null}
    </div>
  );
}
