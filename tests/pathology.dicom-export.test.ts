/**
 * A4: DICOM SEG, Microscopy Bulk Simple Annotations and a TID 1500 SR made
 * on slides, written and read back with dcmjs: the same geometry, labels and
 * values. Two real slides: the example H&E section (CPTAC-COAD, CC BY 4.0;
 * not DICOM, so the objects refer to no image) and the GTEx DICOM WSI fixture
 * (CC BY 4.0, tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm; the
 * objects refer to its study, series and instance). The masks and points are
 * computed from the slides' own pixels (a brightness threshold), not drawn.
 * Set TAMIAS_DICOM_OUT to a folder to keep the files (for a check with
 * another reader).
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as dcmjsNs from 'dcmjs';
import { beforeAll, describe, expect, it } from 'vitest';
import { realSlide, type RealSlide } from '../e2e/fixtures/real-slide';
import {
  buildSlideAnnotations,
  buildSlideSeg,
  buildSlideSr,
  CODES,
  SOP_CLASSES,
  srgbToDicomLab,
  type SlideDicomContext,
} from '../src/lib/pathology/dicom-export';
import { createDicomWsiTileLoader } from '../src/lib/pathology/tilesources/dicom-wsi';
import { annotationFromMeasurement, annotationsFromResult, segFromBrush, segFromResult, srGroupsFrom } from '../src/lib/pathology/dicom-export-sources';
import { parsePathologyManifest } from '../src/lib/pathology/manifest';
import type { PathologyManifest, PathologyRunOutput } from '../src/types';

const dcmjs = ((dcmjsNs as unknown as { default?: typeof dcmjsNs }).default ?? dcmjsNs) as typeof dcmjsNs;
type Ds = Record<string, unknown>;

function read(bytes: Uint8Array): { meta: Ds; ds: Ds } {
  const msg = dcmjs.data.DicomMessage.readFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  return {
    meta: dcmjs.data.DicomMetaDictionary.naturalizeDataset(msg.meta) as Ds,
    ds: dcmjs.data.DicomMetaDictionary.naturalizeDataset(msg.dict) as Ds,
  };
}
/** OB/OF/OL values: dcmjs gives an ArrayBuffer, or a list of one. */
const buf = (v: unknown): ArrayBuffer => (Array.isArray(v) ? v[0] : v) as ArrayBuffer;
const arr = (v: unknown): Ds[] => (Array.isArray(v) ? (v as Ds[]) : v ? [v as Ds] : []);
const keep = (name: string, bytes: Uint8Array) => {
  const dir = process.env.TAMIAS_DICOM_OUT;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), bytes);
};

let real: RealSlide;
let gtex: SlideDicomContext;
let gtexPixels: { rgba: Uint8ClampedArray; width: number; height: number };
const example: SlideDicomContext = { width: 2560, height: 1024, mppX: 4, mppY: 4, sha256: 'ab'.repeat(32), version: '0.21.1' };

beforeAll(async () => {
  real = await realSlide();
  const b = new Uint8Array(readFileSync('tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm'));
  const loader = await createDicomWsiTileLoader(b, 'level-0.dcm', [], { decodePool: null });
  expect(loader.meta.dicomRef).toBeDefined();
  gtex = { width: loader.meta.width, height: loader.meta.height, mppX: loader.meta.mppX!, mppY: loader.meta.mppY!, sha256: null, dicom: loader.meta.dicomRef, version: '0.21.1' };
  const t = await loader.readRegion(0, 0, 1920, 1440, 480, 360);
  gtexPixels = { rgba: t.rgba, width: 480, height: 360 };
});

/** Tissue of a section by its brightness: 1 where the mean of R, G, B is under 215. */
function tissue(pixel: (x: number, y: number) => number[], w: number, h: number): Uint8Array {
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = pixel(x, y);
    m[y * w + x] = (p[0]! + p[1]! + p[2]!) / 3 < 215 ? 1 : 0;
  }
  return m;
}

/** Reassemble a SEG's TILED_SPARSE frames into one mask per segment over the total pixel matrix. */
function segMasks(ds: Ds): { columns: number; rows: number; masks: Uint8Array[] } {
  const columns = ds.TotalPixelMatrixColumns as number;
  const rows = ds.TotalPixelMatrixRows as number;
  const tile = ds.Columns as number;
  const bits = ds.BitsAllocated as number;
  const data = new Uint8Array((ds.PixelData as ArrayBuffer[])[0]!);
  const masks = arr(ds.SegmentSequence).map(() => new Uint8Array(columns * rows));
  arr(ds.PerFrameFunctionalGroupsSequence).forEach((f, k) => {
    const seg = arr(f.SegmentIdentificationSequence)[0]!.ReferencedSegmentNumber as number;
    const pos = arr(f.PlanePositionSlideSequence)[0]!;
    const c0 = (pos.ColumnPositionInTotalImagePixelMatrix as number) - 1;
    const r0 = (pos.RowPositionInTotalImagePixelMatrix as number) - 1;
    for (let y = 0; y < tile; y++) for (let x = 0; x < tile; x++) {
      const i = k * tile * tile + y * tile + x;
      const v = bits === 1 ? (data[i >> 3]! >> (i & 7)) & 1 : data[i]!;
      if (v && c0 + x < columns && r0 + y < rows) masks[seg - 1]![(r0 + y) * columns + c0 + x] = v;
    }
  });
  return { columns, rows, masks };
}

describe('DICOM SEG of a slide mask', () => {
  it('round-trips a binary mask of a part of the example section, placed on the whole slide', () => {
    // The tissue of a 640 x 512 px region at (800, 256), at 1/2 resolution (320 x 256 mask px).
    const w = 320;
    const h = 256;
    const mask = tissue((x, y) => real.pixel(800 + 2 * x, 256 + 2 * y), w, h);
    const ones = mask.reduce((a, b) => a + b, 0);
    expect(ones).toBeGreaterThan(1000);
    const bytes = buildSlideSeg({
      ctx: example,
      masks: [mask],
      width: w,
      height: h,
      scaleX: 2,
      scaleY: 2,
      x0: 800,
      y0: 256,
      segments: [{ label: 'Tissue', category: CODES.tissue, type: CODES.tissue, colour: [0, 200, 0] }],
      kind: 'BINARY',
      algorithm: { name: 'Tissue mask (example model)', version: '1', type: 'AUTOMATIC' },
    });
    keep('example-seg.dcm', bytes);
    const { meta, ds } = read(bytes);
    expect(meta.TransferSyntaxUID).toBe('1.2.840.10008.1.2.1');
    expect(ds.SOPClassUID).toBe(SOP_CLASSES.seg);
    expect([ds.Modality, ds.SegmentationType, ds.DimensionOrganizationType, ds.BitsAllocated]).toEqual(['SEG', 'BINARY', 'TILED_SPARSE', 1]);
    expect([ds.TotalPixelMatrixColumns, ds.TotalPixelMatrixRows]).toEqual([1280, 512]);
    expect(arr(arr(ds.SharedFunctionalGroupsSequence)[0]!.PixelMeasuresSequence)[0]!.PixelSpacing).toEqual([0.008, 0.008]);
    expect(String(ds.PatientName ?? '')).toBe('');
    expect(String(ds.ContentDescription)).toContain('ab'.repeat(32));
    expect(ds.ReferencedSeriesSequence).toBeUndefined();
    const back = segMasks(ds);
    // Every mask pixel at (400 + x, 128 + y) of the total matrix, nothing elsewhere.
    let same = 0;
    let outside = 0;
    for (let y = 0; y < back.rows; y++) for (let x = 0; x < back.columns; x++) {
      const v = back.masks[0]![y * back.columns + x]!;
      const mx = x - 400;
      const my = y - 128;
      const inside = mx >= 0 && my >= 0 && mx < w && my < h;
      if (inside) same += v === mask[my * w + mx] ? 1 : 0;
      else outside += v;
    }
    expect(same).toBe(w * h);
    expect(outside).toBe(0);
    // Only tiles with tissue are frames: 2 x 1 tiles of 256 hold the 320 x 256 region at column 400.
    expect(ds.NumberOfFrames).toBeLessThanOrEqual(4);
    expect(arr(ds.SegmentSequence)[0]!.RecommendedDisplayCIELabValue).toEqual(srgbToDicomLab([0, 200, 0]));
  });

  it('refers to the DICOM slide it was made on, with a fractional (probability) map', () => {
    const { rgba, width, height } = gtexPixels;
    const prob = new Uint8Array(width * height);
    for (let i = 0; i < width * height; i++) prob[i] = 255 - Math.round((rgba[i * 4]! + rgba[i * 4 + 1]! + rgba[i * 4 + 2]!) / 3);
    const bytes = buildSlideSeg({
      ctx: gtex,
      masks: [prob],
      width,
      height,
      scaleX: 4,
      scaleY: 4,
      x0: 0,
      y0: 0,
      segments: [{ label: 'Darkness', category: CODES.tissue, type: CODES.tissue }],
      kind: 'FRACTIONAL',
      algorithm: { name: 'Brightness', version: '1', type: 'AUTOMATIC' },
    });
    keep('gtex-seg.dcm', bytes);
    const { ds } = read(bytes);
    expect([ds.SegmentationType, ds.SegmentationFractionalType, ds.MaximumFractionalValue, ds.BitsAllocated]).toEqual(['FRACTIONAL', 'PROBABILITY', 255, 8]);
    expect(ds.StudyInstanceUID).toBe(gtex.dicom!.studyUid);
    expect(ds.FrameOfReferenceUID).toBe(gtex.dicom!.frameOfReferenceUid);
    const series = arr(ds.ReferencedSeriesSequence)[0]!;
    expect(series.SeriesInstanceUID).toBe(gtex.dicom!.seriesUid);
    expect(arr(series.ReferencedInstanceSequence)[0]!.ReferencedSOPInstanceUID).toBe(gtex.dicom!.sopInstanceUid);
    const back = segMasks(ds);
    expect([back.columns, back.rows]).toEqual([480, 360]);
    expect(Array.from(back.masks[0]!)).toEqual(Array.from(prob));
    // The patient module stays empty, whatever the slide's header holds.
    expect(JSON.stringify(ds)).not.toMatch(/SENTINEL/);
  });

  it('refuses an empty mask or mismatched sizes', () => {
    const seg = { label: 'x', category: CODES.tissue, type: CODES.tissue };
    const base = { ctx: example, width: 4, height: 4, scaleX: 1, scaleY: 1, x0: 0, y0: 0, segments: [seg], kind: 'BINARY' as const, algorithm: { name: 'a', version: '1', type: 'MANUAL' as const } };
    expect(() => buildSlideSeg({ ...base, masks: [new Uint8Array(16)] })).toThrow(/empty/);
    expect(() => buildSlideSeg({ ...base, masks: [new Uint8Array(3)] })).toThrow(/width × height/);
  });
});

describe('Microscopy Bulk Simple Annotations', () => {
  it('round-trips points with a value each and polygons, on the DICOM slide', () => {
    const { rgba, width, height } = gtexPixels;
    // Dark points of the GTEx section on a 16 px grid (level-0 centres), with their darkness.
    const points: Array<[number, number]> = [];
    const values: number[] = [];
    for (let y = 8; y < height; y += 16) for (let x = 8; x < width; x += 16) {
      const o = (y * width + x) * 4;
      const v = (rgba[o]! + rgba[o + 1]! + rgba[o + 2]!) / 3;
      if (v < 120) {
        points.push([x * 4 + 2, y * 4 + 2]);
        values.push(255 - v);
      }
    }
    expect(points.length).toBeGreaterThan(5);
    const polygon: Array<[number, number]> = [[100.5, 100.5], [400.5, 120.5], [380.5, 360.5], [90.5, 330.5]];
    const ring: Array<[number, number]> = [[600, 600], [700, 600], [650, 700]];
    const bytes = buildSlideAnnotations(gtex, [
      { label: 'Dark points', category: CODES.cell, type: CODES.nucleus, graphicType: 'POINT', annotations: points.map((p) => [p]), manual: false, algorithm: { name: 'Brightness', version: '1' }, measurement: { name: { value: '1', scheme: '99TAMIAS', meaning: 'Darkness' }, unit: CODES.one, values } },
      { label: 'Regions', category: CODES.tissue, type: CODES.morphologicallyAbnormal, graphicType: 'POLYGON', annotations: [polygon, ring], manual: true },
    ]);
    keep('gtex-ann.dcm', bytes);
    const { ds } = read(bytes);
    expect([ds.SOPClassUID, ds.Modality, ds.AnnotationCoordinateType]).toEqual([SOP_CLASSES.ann, 'ANN', '2D']);
    expect(arr(arr(ds.ReferencedSeriesSequence)[0]!.ReferencedInstanceSequence)[0]!.ReferencedSOPInstanceUID).toBe(gtex.dicom!.sopInstanceUid);
    const [g1, g2] = arr(ds.AnnotationGroupSequence);
    expect([g1!.GraphicType, g1!.NumberOfAnnotations, g1!.AnnotationGroupGenerationType]).toEqual(['POINT', points.length, 'AUTOMATIC']);
    expect(Array.from(new Float32Array(buf(g1!.PointCoordinatesData)))).toEqual(points.flat());
    const m = arr(g1!.MeasurementsSequence)[0]!;
    expect(Array.from(new Float32Array(buf(arr(m.MeasurementValuesSequence)[0]!.FloatingPointValues)))).toEqual(Array.from(new Float32Array(values)));
    expect([g2!.GraphicType, g2!.NumberOfAnnotations, g2!.AnnotationGroupGenerationType]).toEqual(['POLYGON', 2, 'MANUAL']);
    expect(Array.from(new Uint32Array(buf(g2!.LongPrimitivePointIndexList)))).toEqual([1, 9]);
    expect(Array.from(new Float32Array(buf(g2!.PointCoordinatesData)))).toEqual([...polygon.flat(), ...ring.flat()]);
  });

  it('refuses a shape with the wrong number of points', () => {
    expect(() => buildSlideAnnotations(example, [{ label: 'r', category: CODES.tissue, type: CODES.tissue, graphicType: 'RECTANGLE', annotations: [[[0, 0], [1, 1]]], manual: true }])).toThrow(/2 points/);
  });
});

describe('SR TID 1500 Measurement Report', () => {
  it('round-trips a length and an area with their regions on the DICOM slide', () => {
    const line: Array<[number, number]> = [[120.5, 300.5], [900.5, 780.5]];
    const length = Math.hypot((line[1]![0] - line[0]![0]) * gtex.mppX, (line[1]![1] - line[0]![1]) * gtex.mppY);
    const mask = tissue((x, y) => {
      const o = (y * gtexPixels.width + x) * 4;
      return [gtexPixels.rgba[o]!, gtexPixels.rgba[o + 1]!, gtexPixels.rgba[o + 2]!];
    }, gtexPixels.width, gtexPixels.height);
    const area = mask.reduce((a, b) => a + b, 0) * 16 * gtex.mppX * gtex.mppY;
    const bytes = buildSlideSr(gtex, [
      { label: 'Ruler 1', finding: CODES.tissue, region: { graphicType: 'POLYLINE', points: line }, measurements: [{ name: CODES.length, unit: CODES.um, value: length }] },
      { label: 'Tissue', finding: CODES.tissue, measurements: [{ name: CODES.area, unit: CODES.um2, value: area }] },
    ], { device: 'TAMIAS 0.21.1' });
    keep('gtex-sr.dcm', bytes);
    const { ds } = read(bytes);
    expect([ds.SOPClassUID, ds.Modality, ds.ValueType]).toEqual([SOP_CLASSES.sr, 'SR', 'CONTAINER']);
    expect(arr(ds.ConceptNameCodeSequence)[0]!.CodeValue).toBe('126000');
    expect(arr(ds.ContentTemplateSequence)[0]!.TemplateIdentifier).toBe('1500');
    const measurements = arr(ds.ContentSequence).find((c) => arr(c.ConceptNameCodeSequence)[0]!.CodeValue === '126010')!;
    const groups = arr(measurements.ContentSequence);
    expect(groups).toHaveLength(2);
    const num = (g: Ds) => arr(g.ContentSequence).find((c) => c.ValueType === 'NUM')!;
    const value = (g: Ds) => Number(arr(num(g).MeasuredValueSequence)[0]!.NumericValue);
    expect(value(groups[0]!)).toBeCloseTo(length, 6);
    expect(value(groups[1]!)).toBeCloseTo(area, 3);
    const scoord = arr(groups[0]!.ContentSequence).find((c) => c.ValueType === 'SCOORD')!;
    expect([scoord.GraphicType, scoord.GraphicData]).toEqual(['POLYLINE', line.flat()]);
    expect(arr(arr(scoord.ContentSequence)[0]!.ReferencedSOPSequence)[0]!.ReferencedSOPInstanceUID).toBe(gtex.dicom!.sopInstanceUid);
    expect(arr(groups[0]!.ContentSequence).find((c) => c.ValueType === 'TEXT')!.TextValue).toBe('Ruler 1');
  });

  it('leaves the region out when the slide is not DICOM (nothing to refer to)', () => {
    const bytes = buildSlideSr(example, [{ label: 'Ruler', finding: CODES.tissue, region: { graphicType: 'POLYLINE', points: [[0, 0], [10, 0]] }, measurements: [{ name: CODES.length, unit: CODES.um, value: 40 }] }], { device: 'TAMIAS' });
    keep('example-sr.dcm', bytes);
    const { ds } = read(bytes);
    expect(JSON.stringify(ds)).not.toContain('"SCOORD"');
  });
});

describe('what the work becomes', () => {
  /** A run of the example tissue model as the worker returns it: here the tissue by brightness at 8 µm/px. */
  const run = (): { out: PathologyRunOutput; manifest: PathologyManifest } => {
    const w = 320;
    const h = 128;
    const buffer = tissue((x, y) => real.pixel(8 * x, 8 * y), w, h);
    return {
      out: { kind: 'segmentation', roi: { x: 0, y: 0, width: 2560, height: 1024 }, mpp: 32, resultWidth: w, resultHeight: h, buffer, transparentLabel: 0, provider: 'wasm', attempted: [], durationMs: 1 },
      manifest: parsePathologyManifest(JSON.parse(readFileSync('examples/pathology/tissue_mask.json', 'utf8'))),
    };
  };

  it('a segmentation result: one segment per class shown, at the result resolution, and its area', () => {
    const { out, manifest } = run();
    const f = segFromResult(out, manifest, { x: 4, y: 4 })!;
    expect(f.segments.map((s) => s.label)).toEqual(['tissue']);
    expect([f.scaleX, f.scaleY, f.width, f.height, f.kind]).toEqual([8, 8, 320, 128, 'BINARY']);
    const { ds } = read(buildSlideSeg({ ctx: example, ...f }));
    expect([ds.TotalPixelMatrixColumns, ds.TotalPixelMatrixRows]).toEqual([320, 128]);
    const back = segMasks(ds);
    expect(Array.from(back.masks[0]!)).toEqual(Array.from(out.buffer));
    const groups = srGroupsFrom({ measurement: null, result: { out, manifest }, slideMpp: { x: 4, y: 4 } });
    expect(groups.map((g) => [g.label, g.measurements[0]!.value])).toEqual([['tissue', out.buffer.reduce((a, b) => a + b, 0) * 32 * 32]]);
  });

  it('the brush and the ruler', () => {
    const buffer = new Uint8Array(64 * 32);
    const t = tissue((x, y) => real.pixel(40 * x, 32 * y), 64, 32);
    t.forEach((v, i) => (buffer[i] = v ? 2 : 0));
    const f = segFromBrush({ buffer, width: 64, height: 32 }, { width: 2560, height: 1024 }, ['Tumour', 'Stroma'])!;
    expect(f.segments.map((s) => s.label)).toEqual(['Stroma']);
    expect([f.scaleX, f.scaleY, f.algorithm.type]).toEqual([40, 32, 'MANUAL']);
    const ruler = annotationFromMeasurement({ start: [10, 20], end: [110, 20], microns: 400 });
    expect([ruler.graphicType, ruler.annotations, ruler.measurement?.values]).toEqual(['POLYLINE', [[[10, 20], [110, 20]]], [400]]);
    expect(annotationsFromResult(run().out, run().manifest)).toEqual([]);
  });
});
