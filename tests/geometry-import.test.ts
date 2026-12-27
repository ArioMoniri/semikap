/**
 * Geometry importers on the two real example images (#258, decision 3,
 * slice G1; acceptance criteria 1 and 3).
 *
 * Fixtures (tests/fixtures/geometry/, written by make_fixtures.py from the
 * images' own pixels; no third-party annotation file):
 * - coco-chest-ct.json: lung outlines on axial slices 18, 21 and 24 of the
 *   shipped chest CT (examples/real/chest_ct.nii.gz, 256 × 196 pixels), as
 *   COCO boxes, compressed run-length masks, one polygon and a two-part
 *   polygon. Reference values: pycocotools (bbox, mask area) and Shapely
 *   (polygon area, pixel-centre rasterisation), in coco-chest-ct.ref.json.
 * - boxes-chest-ct-px.csv / -normalized.csv: the same lung boxes as TAMIAS
 *   v2 files in pixels (x, y, w, h) and normalised corners.
 * - geojson-colon.geojson: QuPath-style regions, a box and points on the
 *   example colon slide (examples/pathology/colon_he_cptac_coad.jpg,
 *   2560 × 1024 level-0 pixels at 4.0 µm per pixel). Shapely areas in
 *   geojson-colon.ref.json.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { readCoco } from '../src/lib/geometry/coco';
import { readGeoJson } from '../src/lib/geometry/geojson';
import type { ReaderOptions, SlideContext } from '../src/lib/geometry/reader';
import { decodeRleString, encodeRle, polygonArea, rleArea, rleToMask, shapeArea } from '../src/lib/geometry/shapes';
import { readTamiasBoxes } from '../src/lib/geometry/tamias';
import type { Box2D, Finding } from '../src/lib/geometry/types';

const SALT = 'b'.repeat(64);
const DIR = 'tests/fixtures/geometry';
const read = (n: string) => readFileSync(`${DIR}/${n}`);
const opts = (n: string, extra: Partial<ReaderOptions> = {}): ReaderOptions => ({
  file: 'Boxes of Product A',
  pseudonymise: (kind, raw) => pseudonym(SALT, kind, raw),
  product: 'Product A',
  version: '1.0',
  fileSha256: createHash('sha256').update(read(n)).digest('hex'),
  ...extra,
});
const sidecar = JSON.parse(readFileSync('examples/pathology/colon_he_cptac_coad.json', 'utf8')) as { mpp: number; width: number; height: number };
const COLON: SlideContext = { slideKey: 'slide-colon', dims: [sidecar.width, sidecar.height], mppX: sidecar.mpp, mppY: sidecar.mpp, mppSource: 'sidecar', format: 'jpeg' };

interface CocoRef {
  annotations: { id: number; kind: 'mask' | 'polygon'; bbox: number[]; area?: number; polygonArea?: number; pixelCentresInside?: number; pixelCentresCovered?: number }[];
}

describe('COCO on the chest CT', () => {
  const coco = JSON.parse(read('coco-chest-ct.json').toString()) as { annotations: { segmentation: unknown }[] };
  const ref = JSON.parse(read('coco-chest-ct.ref.json').toString()) as CocoRef;

  it('reads boxes, compressed run lengths, a polygon and a two-part polygon with no errors', async () => {
    const r = await readCoco(coco, opts('coco-chest-ct.json'));
    expect(r.issues).toEqual([]);
    expect(r.findings).toHaveLength(ref.annotations.length);
    expect(r.findings.map((f) => f.finding.shape.kind)).toEqual(ref.annotations.map((a) => a.kind));
  });

  it('decodes the run lengths to pycocotools’ bbox and area exactly', async () => {
    const r = await readCoco(coco, opts('coco-chest-ct.json'));
    for (const [k, a] of ref.annotations.entries()) {
      const s = r.findings[k]!.finding.shape;
      if (a.kind === 'mask' && a.area !== undefined) {
        expect(s.kind).toBe('mask');
        if (s.kind !== 'mask') continue;
        expect(rleArea(s.rle)).toBe(a.area);
        const [x, y, w, h] = a.bbox as [number, number, number, number];
        expect(s.bbox).toEqual({ kind: 'box2d', x0: x, y0: y, x1: x + w, y1: y + h });
        expect(s.rle.size).toEqual([h, w]);
      }
    }
  });

  it('round-trips the compressed string through the plain run lengths', () => {
    for (const a of coco.annotations) {
      const seg = a.segmentation as { size?: [number, number]; counts?: unknown };
      if (typeof seg.counts !== 'string') continue;
      const counts = decodeRleString(seg.counts);
      const [h, w] = seg.size!;
      expect(counts.reduce((s, c) => s + c, 0)).toBe(w * h);
      expect(encodeRle(rleToMask({ size: [h, w], counts }), w, h)).toEqual(counts);
    }
  });

  it('keeps a one-part polygon (Shapely area exactly) and rasterises a two-part one at pixel centres (between Shapely’s strict and covering counts)', async () => {
    const r = await readCoco(coco, opts('coco-chest-ct.json'));
    for (const [k, a] of ref.annotations.entries()) {
      const s = r.findings[k]!.finding.shape;
      if (a.polygonArea === undefined) continue;
      if (a.kind === 'polygon') expect(s.kind === 'polygon' && polygonArea(s)).toBe(a.polygonArea);
      else {
        // A centre exactly on an edge counts by the half-open even-odd rule: Shapely's contains_xy leaves all
        // of those out, intersects_xy takes all of them in.
        expect(shapeArea(s)).toBeGreaterThanOrEqual(a.pixelCentresInside!);
        expect(shapeArea(s)).toBeLessThanOrEqual(a.pixelCentresCovered!);
      }
    }
  });

  it('maps file names to exams and images by pseudonym, keeps no file name, and labels by category', async () => {
    const r = await readCoco(coco, opts('coco-chest-ct.json'));
    const first = r.findings[0]!;
    expect(first.caseKey).toBe(await pseudonym(SALT, 'case', 'EX-01000'));
    expect(first.finding.image).toEqual({ kind: 'image-file', imageKey: await pseudonym(SALT, 'image', 'chest_ct_z018.png'), dims: [256, 196] });
    expect(JSON.stringify(r.findings)).not.toMatch(/chest_ct|EX-0/);
    expect(new Set(r.findings.map((f) => f.finding.label))).toEqual(new Set(['lung', 'lung outline']));
    // The department's mapping wins over the image's exam_id.
    const mapped = await readCoco(coco, { ...opts('coco-chest-ct.json'), examOf: (n) => `MAP-${n.slice(10, 13)}` });
    expect(mapped.findings[0]!.caseKey).toBe(await pseudonym(SALT, 'case', 'MAP-018'));
  });

  it('warns when image file names look like they hold an identifier, without keeping them', async () => {
    const named = structuredClone(coco) as { images: { file_name: string }[] };
    named.images[0]!.file_name = 'MRN 12345678 chest.png';
    const r = await readCoco(named, opts('coco-chest-ct.json'));
    const w = r.issues.find((i) => i.field === 'file_name')!;
    expect(w).toMatchObject({ severity: 'warning', message: '1 image file names look like they hold an identifier.' });
    expect(JSON.stringify(r)).not.toContain('12345678');
  });
});

describe('acceptance 1: px, normalised and COCO xywh give identical corners', () => {
  const corners = (fs: readonly { finding: Finding }[]) => fs.map((f) => (f.finding.shape as Box2D)).map(({ x0, y0, x1, y1 }) => [x0, y0, x1, y1]);

  it('on the chest CT lung boxes', async () => {
    const examFields = ['exam_id'];
    const px = await readTamiasBoxes(read('boxes-chest-ct-px.csv').toString(), false, { ...opts('boxes-chest-ct-px.csv'), examFields });
    const norm = await readTamiasBoxes(read('boxes-chest-ct-normalized.csv').toString(), false, { ...opts('boxes-chest-ct-normalized.csv'), examFields });
    const coco = JSON.parse(read('coco-chest-ct.json').toString()) as { annotations: { category_id: number; segmentation?: unknown }[] };
    const boxesOnly = { ...coco, annotations: coco.annotations.filter((a) => a.category_id === 1).map(({ segmentation: _s, ...a }) => a) };
    const c = await readCoco(boxesOnly, opts('coco-chest-ct.json'));
    for (const r of [px, norm, c]) expect(r.issues).toEqual([]);
    expect(corners(norm.findings)).toEqual(corners(px.findings));
    expect(corners(c.findings)).toEqual(corners(px.findings));
    expect(norm.findings.map((f) => f.caseKey)).toEqual(px.findings.map((f) => f.caseKey));
    expect(c.findings.map((f) => f.caseKey)).toEqual(px.findings.map((f) => f.caseKey));
  });
});

describe('acceptance 3: QuPath GeoJSON on the example colon slide', () => {
  const geo = JSON.parse(read('geojson-colon.geojson').toString()) as unknown;
  const ref = JSON.parse(read('geojson-colon.ref.json').toString()) as {
    points: number;
    regions: { feature: number; kind: string; areaPx: number; areaMm2: number; bbox?: number[]; holes?: number }[];
  };
  const go = () => readGeoJson(geo, { ...opts('geojson-colon.geojson'), fileName: 'colon.geojson', slide: COLON, plan: { toleranceUnit: 'um' } });
  const mm2 = (px2: number) => (px2 * COLON.mppX * COLON.mppY) / 1e6;

  it('reads every feature with no issue, on the slide’s level-0 frame', async () => {
    const r = await go();
    expect(r.issues).toEqual([]);
    expect(r.findings[0]!.finding.image).toEqual({ kind: 'slide-level0', slideKey: 'slide-colon', dims: [2560, 1024], mppX: 4, mppY: 4, mppSource: 'sidecar', reader: 'tamias' });
  });

  it('keeps the point count exact: a MultiPoint becomes one point each', async () => {
    const r = await go();
    expect(r.findings.filter((f) => f.finding.shape.kind === 'point')).toHaveLength(ref.points);
  });

  it('reads a product’s scores from properties.score or measurements, as an object or QuPath’s list', async () => {
    const scored = structuredClone(geo) as { features: { properties: Record<string, unknown> }[] };
    scored.features.forEach((f, k) => {
      const v = Math.round((0.3 + k / 20) * 100) / 100;
      f.properties = { ...f.properties, ...(k % 3 === 0 ? { score: v } : k % 3 === 1 ? { measurements: { 'Detection probability': v } } : { measurements: [{ name: 'Area', value: 9 }, { name: 'Probability', value: v }] }) };
    });
    const r = await readGeoJson(scored, { ...opts('geojson-colon.geojson'), fileName: 'colon.geojson', slide: COLON });
    expect(r.issues).toEqual([]);
    expect([...new Set(r.findings.map((f) => `${f.row}:${f.finding.score}`))]).toEqual(scored.features.map((_, k) => `${k + 1}:${Math.round((0.3 + k / 20) * 100) / 100}`));
  });

  it('gives polygon areas in mm² within 0.5 % of Shapely, holes subtracted, and a rectangle as a box', async () => {
    const r = await go();
    for (const reg of ref.regions) {
      const parts = r.findings.filter((f) => f.row === reg.feature + 1);
      const area = mm2(parts.reduce((a, f) => a + shapeArea(f.finding.shape), 0));
      expect(Math.abs(area - reg.areaMm2) / reg.areaMm2).toBeLessThan(0.005);
      if (reg.kind === 'box2d') {
        const [x0, y0, x1, y1] = reg.bbox!;
        expect(parts[0]!.finding.shape).toEqual({ kind: 'box2d', x0, y0, x1, y1 });
      }
      if (reg.kind === 'polygon') expect(parts[0]!.finding.shape.kind === 'polygon' && parts[0]!.finding.shape.rings.length).toBe(1 + reg.holes!);
      if (reg.kind === 'multipolygon') expect(parts).toHaveLength(2);
    }
  });

  it('takes the class from classification.name', async () => {
    const r = await go();
    expect(new Set(r.findings.map((f) => f.finding.label))).toEqual(new Set(['Tissue', 'Tumor', 'Mitosis']));
  });
});
