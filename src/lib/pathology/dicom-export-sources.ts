// What the slide's work becomes in DICOM (A4): model results, brush and SAM
// masks become SEG segments; detections and the ruler become annotation
// groups; measurements and per-class areas and counts become TID 1500
// measurement groups. Pure: the export panel saves the bytes.

import type { PathologyManifest, PathologyRunOutput } from '../../types';
import {
  CODES,
  type AnnotationGroup,
  type Code,
  type SlideSegInput,
  type SrMeasurementGroup,
} from './dicom-export';

/** A class of a model or a brush label, as a code of its own (no standard code is claimed). */
const classCode = (index: number, name: string): Code => ({ value: `C${index}`, scheme: '99TAMIAS', meaning: name.slice(0, 64) || `Class ${index}` });

const hexRgb = (hex: string | undefined): [number, number, number] | undefined => {
  const m = hex ? /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex) : null;
  return m ? [parseInt(m[1]!, 16), parseInt(m[2]!, 16), parseInt(m[3]!, 16)] : undefined;
};

type SegFields = Omit<SlideSegInput, 'ctx'>;

/** Level-0 pixels per result pixel on each axis. */
function scaleOf(out: PathologyRunOutput, slideMpp: { x: number; y: number }) {
  return { scaleX: out.mpp / slideMpp.x, scaleY: out.mpp / slideMpp.y };
}

/**
 * A segmentation or classification result: one BINARY segment per class that
 * has pixels (the transparent label left out). A heatmap: one FRACTIONAL
 * segment. Null for detections (they are annotations).
 */
export function segFromResult(
  out: PathologyRunOutput,
  manifest: PathologyManifest,
  slideMpp: { x: number; y: number }
): SegFields | null {
  const o = manifest.output;
  const algorithm = { name: manifest.name, version: manifest.version, type: 'AUTOMATIC' as const };
  const base = { width: out.resultWidth, height: out.resultHeight, ...scaleOf(out, slideMpp), x0: out.roi.x, y0: out.roi.y, algorithm };
  if (o.type === 'heatmap') {
    return { ...base, masks: [out.buffer.slice()], segments: [{ label: o.label, category: CODES.tissue, type: classCode(1, o.label), colour: hexRgb(o.color) }], kind: 'FRACTIONAL' };
  }
  if (o.type !== 'segmentation' && o.type !== 'classification') return null;
  const labels = Object.keys(o.labels).map(Number).filter((l) => l !== out.transparentLabel).sort((a, b) => a - b);
  const masks: Uint8Array[] = [];
  const segments: SegFields['segments'] = [];
  for (const l of labels) {
    const m = new Uint8Array(out.buffer.length);
    let any = false;
    for (let i = 0; i < m.length; i++) if (out.buffer[i] === l) {
      m[i] = 1;
      any = true;
    }
    if (!any) continue;
    masks.push(m);
    segments.push({ label: o.labels[l]!, category: CODES.tissue, type: classCode(l, o.labels[l]!), colour: hexRgb(o.colors?.[l]) });
  }
  return masks.length ? { ...base, masks, segments, kind: 'BINARY' } : null;
}

/** The brush mask (whole slide at its own resolution): one segment per label painted. */
export function segFromBrush(
  brush: { buffer: Uint8Array; width: number; height: number },
  slide: { width: number; height: number },
  names: readonly string[]
): SegFields | null {
  const masks: Uint8Array[] = [];
  const segments: SegFields['segments'] = [];
  for (let l = 1; l <= 255; l++) {
    const m = new Uint8Array(brush.buffer.length);
    let any = false;
    for (let i = 0; i < m.length; i++) if (brush.buffer[i] === l) {
      m[i] = 1;
      any = true;
    }
    if (!any) continue;
    const name = names[l - 1] ?? `Label ${l}`;
    masks.push(m);
    segments.push({ label: name, category: CODES.tissue, type: classCode(l, name) });
  }
  if (!masks.length) return null;
  return {
    masks,
    segments,
    width: brush.width,
    height: brush.height,
    scaleX: slide.width / brush.width,
    scaleY: slide.height / brush.height,
    x0: 0,
    y0: 0,
    kind: 'BINARY',
    algorithm: { name: 'Brush', version: '1', type: 'MANUAL' },
  };
}

/** A committed SAM mask over its region. */
export function segFromSam(sam: { mask: Uint8Array; width: number; height: number; roi: { x: number; y: number; width: number; height: number }; modelName: string }): SegFields | null {
  const m = new Uint8Array(sam.mask.length);
  let any = false;
  for (let i = 0; i < m.length; i++) if (sam.mask[i]) {
    m[i] = 1;
    any = true;
  }
  if (!any) return null;
  return {
    masks: [m],
    segments: [{ label: 'SAM object', category: CODES.tissue, type: classCode(1, 'SAM object') }],
    width: sam.width,
    height: sam.height,
    scaleX: sam.roi.width / sam.width,
    scaleY: sam.roi.height / sam.height,
    x0: sam.roi.x,
    y0: sam.roi.y,
    kind: 'BINARY',
    algorithm: { name: sam.modelName, version: '1', type: 'SEMIAUTOMATIC' },
  };
}

/** Detections: per class, a rectangle per box with its score (or a point per patch hit). */
export function annotationsFromResult(out: PathologyRunOutput, manifest: PathologyManifest): AnnotationGroup[] {
  const o = manifest.output;
  if (!('labels' in o) || !out.patches?.length || (out.kind !== 'detection' && out.kind !== 'instance-segmentation')) return [];
  const byClass = new Map<number, typeof out.patches>();
  for (const p of out.patches) byClass.set(p.label, [...(byClass.get(p.label) ?? []), p]);
  return [...byClass.entries()].sort((a, b) => a[0] - b[0]).map(([label, list]) => {
    const name = (o.labels as Record<number, string>)[label] ?? `Class ${label}`;
    return {
      label: name,
      category: CODES.cell,
      type: classCode(label, name),
      graphicType: 'RECTANGLE' as const,
      annotations: list.map((p) => [
        [p.x, p.y],
        [p.x + p.width, p.y],
        [p.x + p.width, p.y + p.height],
        [p.x, p.y + p.height],
      ] as Array<[number, number]>),
      manual: false,
      algorithm: { name: manifest.name, version: manifest.version },
      measurement: { name: { value: '1', scheme: '99TAMIAS', meaning: 'Score' }, unit: CODES.one, values: list.map((p) => p.score) },
    };
  });
}

/** The ruler as a two-point polyline with its length. */
export function annotationFromMeasurement(m: { start: [number, number]; end: [number, number]; microns: number | null }): AnnotationGroup {
  return {
    label: 'Ruler',
    category: CODES.tissue,
    type: { value: 'RULER', scheme: '99TAMIAS', meaning: 'Ruler' },
    graphicType: 'POLYLINE',
    annotations: [[m.start, m.end]],
    manual: true,
    ...(m.microns !== null ? { measurement: { name: CODES.length, unit: CODES.um, values: [m.microns] } } : {}),
  };
}

/** Measurement groups: the ruler's length, and each class's area (segmentation) or count (detection). */
export function srGroupsFrom(i: {
  measurement: { start: [number, number]; end: [number, number]; microns: number | null } | null;
  result: { out: PathologyRunOutput; manifest: PathologyManifest } | null;
  slideMpp: { x: number; y: number } | null;
}): SrMeasurementGroup[] {
  const groups: SrMeasurementGroup[] = [];
  const m = i.measurement;
  if (m && m.microns !== null) {
    groups.push({ label: 'Ruler', finding: { value: 'RULER', scheme: '99TAMIAS', meaning: 'Ruler' }, region: { graphicType: 'POLYLINE', points: [m.start, m.end] }, measurements: [{ name: CODES.length, unit: CODES.um, value: m.microns }] });
  }
  const r = i.result;
  if (r && i.slideMpp) {
    const o = r.manifest.output;
    if (o.type === 'segmentation' || o.type === 'classification') {
      const px = r.out.mpp * r.out.mpp;
      const counts = new Map<number, number>();
      for (const v of r.out.buffer) counts.set(v, (counts.get(v) ?? 0) + 1);
      for (const [l, n] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
        if (l === r.out.transparentLabel || o.labels[l] === undefined) continue;
        groups.push({ label: o.labels[l]!, finding: classCode(l, o.labels[l]!), measurements: [{ name: CODES.area, unit: CODES.um2, value: n * px }] });
      }
    } else if (r.out.patches?.length && 'labels' in o) {
      const counts = new Map<number, number>();
      for (const p of r.out.patches) counts.set(p.label, (counts.get(p.label) ?? 0) + 1);
      for (const [l, n] of [...counts.entries()].sort((a, b) => a[0] - b[0])) {
        const name = (o.labels as Record<number, string>)[l] ?? `Class ${l}`;
        groups.push({ label: name, finding: classCode(l, name), measurements: [{ name: CODES.count, unit: CODES.one, value: n }] });
      }
    }
  }
  return groups;
}
