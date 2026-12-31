// Pathology exports: file naming, the JSON sidecar and a greyscale label-mask
// PNG encoder. Kept free of DOM APIs so it can be unit tested.

import type { PathologyManifest, PathologyRunOutput } from '../../types';
import type { DistanceMeasurement } from './osd-viewer';
import { resolveLabelColors } from './overlay';
import { activationFor } from './tile-inference';

export const RUO_STATEMENT =
  'Research use only. Not for diagnostic use. Generated on this device by TAMIAS; nothing was sent anywhere.';

/** `<slide>__<model>__<UTC timestamp>` with only [A-Za-z0-9._-] characters.
 *  The slide part is its neutral name (neutral-name.ts), not its file name. */
export function exportStem(parts: string[], date = new Date()): string {
  const clean = parts.map((p, i) => {
    const base = i === 0 ? p.replace(/(\.ome)?\.[a-z0-9]+$/i, '') : p;
    return base
      .replace(/[^A-Za-z0-9._-]+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '');
  });
  const stamp = date.toISOString().slice(0, 19).replace(/:/g, '-');
  return [...clean.filter(Boolean), stamp].join('__');
}

export interface SidecarInputs {
  appVersion: string;
  slide: {
    /** Neutral name (`slide-<sha>`, neutral-name.ts), never the file name. */
    name: string;
    bytes: number;
    /** SHA-256 of the slide file; null while it is still being computed. */
    sha256?: string | null;
    width: number;
    height: number;
    mppX: number | null;
    mppY: number | null;
    mppSource: 'file' | 'sidecar' | 'manual' | null;
  };
  model: { manifest: PathologyManifest; sha256: string; fileName: string };
  result: PathologyRunOutput;
  /** Names of the image files written alongside this sidecar. */
  files: Record<string, string>;
  measurement?: DistanceMeasurement | null;
  /** Where the slide is from and its credit: given for the example slide (CC BY 4.0), not for the user's own. */
  slideSource?: SlideSource;
}

/** Source and credit of a public slide, as its licence asks to keep with derived work. */
export interface SlideSource {
  title: string | null;
  creators: string | null;
  year: number | null;
  doi: string;
  license: string;
  licenseUrl: string;
  changes: string | null;
  attribution: string;
}

function slideRecord(
  slide: SidecarInputs['slide'],
  calibration?: PathologyRunOutput['calibration']
) {
  return {
    name: slide.name,
    bytes: slide.bytes,
    sha256: slide.sha256 ?? null,
    width: slide.width,
    height: slide.height,
    mpp: calibration
      ? { x: calibration.x, y: calibration.y, source: calibration.source }
      : slide.mppX === null
        ? null
        : { x: slide.mppX, y: slide.mppY, source: slide.mppSource },
  };
}

export function buildResultSidecar(i: SidecarInputs) {
  const { manifest } = i.model;
  const counts: Record<number, number> = {};
  if (i.result.kind !== 'heatmap') {
    for (const v of i.result.buffer) counts[v] = (counts[v] ?? 0) + 1;
  }
  return {
    format: 'tamias-pathology-result',
    formatVersion: 1,
    researchUseOnly: true as const,
    statement: RUO_STATEMENT,
    createdAt: new Date().toISOString(),
    tamiasVersion: i.appVersion,
    /** `mpp` is the calibration the run used, which may differ from the one
     *  on screen at export time. */
    slide: { ...slideRecord(i.slide, i.result.calibration), ...(i.slideSource ? { source: i.slideSource } : {}) },
    model: {
      name: manifest.name,
      version: manifest.version,
      license: manifest.license,
      file: i.model.fileName,
      sha256: i.model.sha256,
      mpp: manifest.mpp,
      patch: manifest.patch,
      stride: manifest.stride,
      outputType: manifest.output.type,
      ...(manifest.output.type === 'heatmap'
        ? { label: manifest.output.label }
        : { labels: manifest.output.labels }),
      colors: resolveLabelColors(manifest.output),
      activation: activationFor(manifest),
      padColor: manifest.padColor ?? '#ffffff',
      ...(manifest.stainNormalization ? { stainNormalization: manifest.stainNormalization } : {}),
    },
    result: {
      kind: i.result.kind,
      /** Level-0 rectangle the result covers. */
      roi: i.result.roi,
      /** The result grid is sampled at this MPP, on both axes. */
      mpp: i.result.mpp,
      /** The slide's level-0 resolution the run resampled each axis by (#282). */
      slideMpp: i.result.slideMpp ?? null,
      width: i.result.resultWidth,
      height: i.result.resultHeight,
      /** Label-mask value drawn transparent on the overlay (null: none). */
      transparentLabel: i.result.transparentLabel,
      provider: i.result.provider,
      attempted: i.result.attempted,
      durationMs: Math.round(i.result.durationMs),
      ...(i.result.kind !== 'heatmap' && i.result.kind !== 'detection' && i.result.kind !== 'instance-segmentation'
        ? { labelCounts: counts }
        : {}),
      ...(i.result.patches ? { patches: i.result.patches } : {}),
      // Instance masks: at the result's µm/px, cropped to their box, COCO run lengths.
      ...(i.result.instances ? { instances: i.result.instances } : {}),
      // The stain normalisation the run applied: method, target and the region's own fit (#391).
      ...(i.result.stainNormalization ? { stainNormalization: i.result.stainNormalization } : {}),
    },
    files: i.files,
    ...(i.measurement ? { measurement: i.measurement } : {}),
  };
}

export interface MaskSidecarInputs {
  appVersion: string;
  kind: 'annotation' | 'sam';
  slide: SidecarInputs['slide'];
  /** Level-0 rectangle the mask covers. */
  level0: { x: number; y: number; width: number; height: number };
  /** Mask image size; level-0 px per mask px = level0.width / width. */
  width: number;
  height: number;
  /** Pixel value → meaning. */
  values: Record<number, string>;
  files: Record<string, string>;
  measurement?: DistanceMeasurement | null;
  extra?: Record<string, unknown>;
}

/** Sidecar for a hand-drawn or SAM mask: where on the slide the mask sits and
 *  what its pixel values mean, stamped research-use-only. */
export function buildMaskSidecar(i: MaskSidecarInputs) {
  return {
    format: i.kind === 'sam' ? 'tamias-pathology-sam-mask' : 'tamias-pathology-annotation',
    formatVersion: 1,
    researchUseOnly: true as const,
    statement: RUO_STATEMENT,
    createdAt: new Date().toISOString(),
    tamiasVersion: i.appVersion,
    slide: slideRecord(i.slide),
    mask: {
      level0: i.level0,
      width: i.width,
      height: i.height,
      level0PerPixel: [i.level0.width / i.width, i.level0.height / i.height],
      values: i.values,
    },
    files: i.files,
    ...(i.measurement ? { measurement: i.measurement } : {}),
    ...(i.extra ?? {}),
  };
}

// ── PNG (8-bit greyscale) ──────────────────────────────────────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = (CRC_TABLE[(c ^ b) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, data.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(data, 8);
  dv.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)));
  return out;
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Encode one byte per pixel as an 8-bit greyscale PNG. Pixel values are
 *  stored as-is, so a label map reads back as class indices. */
export async function encodeGrayPng(
  pixels: Uint8Array,
  width: number,
  height: number
): Promise<Uint8Array> {
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', await zlibDeflate(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
