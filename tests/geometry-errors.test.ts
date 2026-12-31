/**
 * Decision 3's fifteen import errors (#258, slice G1, acceptance 4): each has
 * a fixture file in tests/fixtures/geometry/errors/ and a test asserting the
 * message names the file, the row (or annotation, feature) and the field,
 * and says how to fix it. No message holds a raw id or a file name.
 *
 * The fixtures are small files written for these tests on the two real
 * example images: slices of the shipped chest CT (256 × 196 pixels) and the
 * example colon slide (2560 × 1024 level-0 pixels at 4.0 µm per pixel).
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { pseudonym } from '../src/lib/benchmark/export-privacy';
import { readCoco } from '../src/lib/geometry/coco';
import { readGeoJson } from '../src/lib/geometry/geojson';
import { GeometryImportError, ISSUE_NUMBER, issueText, summarizeIssues, type GeometryIssue, type IssueCode } from '../src/lib/geometry/issues';
import type { ReaderOptions, SlideContext } from '../src/lib/geometry/reader';
import { readTamiasBoxes } from '../src/lib/geometry/tamias';
import { validateFindings, type ImportedFinding } from '../src/lib/geometry/validate';

const SALT = 'a'.repeat(64);
const DIR = 'tests/fixtures/geometry/errors';
const FILE = 'Reference boxes';
const bytes = (n: string) => readFileSync(`${DIR}/${n}`);
const text = (n: string) => bytes(n).toString('utf8');
const json = (n: string): unknown => JSON.parse(text(n));
const opts = (n: string, extra: Partial<ReaderOptions> = {}): ReaderOptions => ({
  file: FILE,
  pseudonymise: (kind, raw) => pseudonym(SALT, kind, raw),
  product: 'reference',
  version: '',
  fileSha256: createHash('sha256').update(bytes(n)).digest('hex'),
  reference: true,
  ...extra,
});
const EXAM = ['exam_id', 'slide_id'];
const COLON: SlideContext = { slideKey: 'slide-colon', dims: [2560, 1024], mppX: 4.0, mppY: 4.0, mppSource: 'sidecar', format: 'jpeg' };
const tamias = (n: string, extra: Partial<ReaderOptions> & { slide?: SlideContext } = {}) => readTamiasBoxes(text(n), n.endsWith('.json'), { ...opts(n, extra), examFields: EXAM, ...extra });

/** The one issue with this code, checked for decision 3's wording rules. */
function one(issues: readonly GeometryIssue[], code: IssueCode): GeometryIssue {
  const hits = issues.filter((i) => i.code === code);
  expect(hits, `${code} in ${JSON.stringify(issues.map((i) => i.code))}`).toHaveLength(1);
  return hits[0]!;
}

/** The message names the file and the place, and gives a fix; it holds no raw id or file name. */
function wellFormed(i: GeometryIssue, place: string | null, fieldName?: string) {
  const t = issueText(i);
  expect(t.startsWith(`${FILE}`)).toBe(true);
  if (place) expect(t).toContain(place);
  if (fieldName) expect(t).toContain(`field "${fieldName}"`);
  expect(i.fix.length).toBeGreaterThan(10);
  expect(t).toContain(i.fix);
  for (const raw of ['EX-01000', 'EX-01021', 'chest_ct_z018', 'SL-COLON', 'slice-18', '1.2.3.4']) expect(t).not.toContain(raw);
}

async function refused(p: Promise<unknown>): Promise<GeometryIssue> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(GeometryImportError);
  return (e as GeometryImportError).issue;
}

describe('the 15 errors of decision 3', () => {
  it('numbers every code 1 to 15', () => {
    expect([...new Set(Object.values(ISSUE_NUMBER))].sort((a, b) => a - b)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
  });

  it('1. no coordinate frame declared: refuses a v1 CSV and a bare list, with the lines to add', async () => {
    const csv = await refused(tamias('e01-no-frame.csv'));
    expect(csv.code).toBe('no-frame');
    wellFormed(csv, null);
    expect(issueText(csv)).toContain('make the first line "# frame units=px order=xywh"');
    const list = await refused(tamias('e01-no-frame-list.json'));
    expect(issueText(list)).toBe(
      'Reference boxes: no coordinate frame declared. Add the frame around the list: {"frame": {"units": "px", "order": "xywh"}, "boxes": [ …the list as it is… ]}.',
    );
  });

  it('2. image not found: a COCO annotation whose image is not in the file, and an image outside the study', async () => {
    const r = await readCoco(json('e02-image-not-found.json'), opts('e02-image-not-found.json'));
    const i = one(r.issues, 'image-not-found');
    expect(i).toMatchObject({ row: 2, place: 'annotation', field: 'image_id' });
    wellFormed(i, 'annotation 2', 'image_id');
    expect(r.findings).toHaveLength(1);
    expect(r.refusedRows).toEqual([2]);
    // With the study's images known, an image that is not one of them is named by its pseudonym only.
    const study = new Map([['image-0000000000000000', { dims: [256, 196] as const }]]);
    const s = await readCoco(json('e02-image-not-found.json'), opts('e02-image-not-found.json', { images: study }));
    const k = s.issues.find((x) => x.code === 'image-not-found' && x.row === 1)!;
    expect(k.message).toMatch(/^image not found: image-[0-9a-f]{16} is not one of this study’s cases\.$/);
    wellFormed(k, 'annotation 1');
  });

  it('3. box has zero or negative size, and asks whether an xyxy file is really x, y, w, h', async () => {
    const r = await tamias('e03-box-size.csv');
    const sizes = r.issues.filter((i) => i.code === 'box-size');
    expect(sizes.map((i) => i.row)).toEqual([4, 5]);
    expect(sizes[0]!.message).toBe('box has zero or negative size: x1 < x0. Is this file x, y, w, h?');
    wellFormed(sizes[0]!, 'row 4', 'x1');
    wellFormed(sizes[1]!, 'row 5', 'x1');
    expect(r.findings.map((f) => f.row)).toEqual([3]);
  });

  it('4. box lies outside the image: more than 1 px is an error, up to 1 px is clipped and counted', async () => {
    const r = await tamias('e04-outside-image.csv');
    const out = r.issues.filter((i) => i.code === 'outside-image');
    expect(out.map((i) => [i.row, i.severity])).toEqual([
      [4, 'warning'],
      [5, 'error'],
    ]);
    wellFormed(out[1]!, 'row 5');
    expect(out[1]!.message).toContain('4 px beyond its 256 × 196 pixels');
    expect(r.findings.find((f) => f.row === 4)!.finding.shape).toEqual({ kind: 'box2d', x0: 200, y0: 100, x1: 256, y1: 150 });
  });

  it('5. normalised coordinates without image size', async () => {
    const r = await tamias('e05-normalized-no-size.csv');
    const i = one(r.issues, 'normalized-no-size');
    wellFormed(i, 'row 3', 'image_width');
    expect(r.findings).toHaveLength(0);
  });

  it('6. mixed 2D and 3D boxes, and mixed scored and unscored boxes, refuse the file', async () => {
    const dims = await refused(tamias('e06-mixed-dims.csv'));
    expect(dims.code).toBe('mixed-dims');
    expect(issueText(dims)).toBe('Reference boxes: mixed 2D and 3D boxes in one file (rows 5 differ from the rest). Put 2D and 3D boxes in separate files.');
    const scores = await refused(tamias('e06-mixed-scores.json'));
    expect(scores.code).toBe('mixed-scores');
    wellFormed(scores, 'boxes 2');
    expect(scores.message).toContain('1 of 3 have no score');
  });

  it('7. not a number: a coordinate and a score', async () => {
    const r = await tamias('e07-not-a-number.json');
    const nan = r.issues.filter((i) => i.code === 'not-a-number');
    expect(nan.map((i) => [i.row, i.field])).toEqual([
      [2, 'y'],
      [3, 'score'],
    ]);
    wellFormed(nan[0]!, 'box 2', 'y');
    wellFormed(nan[1]!, 'box 3', 'score');
  });

  it('8. slide resolution unknown or implausible: a 72 dpi placeholder is refused for a µm rule, a warning otherwise', async () => {
    const dpi72: SlideContext = { ...COLON, mppX: 25400 / 72, mppY: 25400 / 72, mppSource: 'file' };
    const strict = await tamias('e08-mpp-implausible.csv', { slide: dpi72, plan: { toleranceUnit: 'um' } });
    const i = one(strict.issues, 'mpp-implausible');
    expect(i.severity).toBe('error');
    expect(i.message).toContain('(a 72 or 96 dpi placeholder)');
    expect(i.message).toContain('A tolerance in µm cannot be used.');
    wellFormed(i, 'row 3', 'mpp');
    expect(strict.findings).toHaveLength(0);
    const loose = await tamias('e08-mpp-implausible.csv', { slide: dpi72 });
    expect(one(loose.issues, 'mpp-implausible').severity).toBe('warning');
    expect(loose.findings).toHaveLength(1);
  });

  it('9. mpp differs by more than 1 %: from the row against the slide, and from the slide against the plan', async () => {
    const r = await tamias('e09-mpp-differs.csv', { slide: COLON });
    const i = one(r.issues, 'mpp-differs');
    wellFormed(i, 'row 4', 'mpp');
    expect(r.findings.map((f) => f.row)).toEqual([3]);
    const plan = await tamias('e08-mpp-implausible.csv', { slide: { ...COLON, mppX: 4.1, mppY: 4.1 }, plan: { mpp: { x: 4.0, y: 4.0 } } });
    const p = plan.issues.find((x) => x.code === 'mpp-differs' && x.message.includes('plan’s'))!;
    expect(p.message).toBe('the slide’s mpp 4.1 × 4.1 differs from the plan’s 4 × 4 by more than 1 %.');
    wellFormed(p, 'row 3', 'mpp');
  });

  it('10. frame not verified for SCN and CZI slides: the file is refused; MRXS is verified', async () => {
    for (const format of ['scn', 'czi']) {
      const i = await refused(readGeoJson(json('e10-frame-not-verified.geojson'), { ...opts('e10-frame-not-verified.geojson'), fileName: 'x.geojson', slide: { ...COLON, format } }));
      expect(i.code).toBe('frame-not-verified');
      expect(i.message).toContain(`(${format.toUpperCase()})`);
      wellFormed(i, null);
    }
    for (const format of ['svs', 'mrxs']) {
      const ok = await readGeoJson(json('e10-frame-not-verified.geojson'), { ...opts('e10-frame-not-verified.geojson'), fileName: 'x.geojson', slide: { ...COLON, format } });
      expect(ok.findings).toHaveLength(1);
    }
  });

  it('11. a 3D box needs its series’ geometry, and the same Frame of Reference', async () => {
    const r = await tamias('e11-needs-series-geometry.csv');
    const i = one(r.issues, 'needs-series-geometry');
    wellFormed(i, 'row 3', 'series_instance_uid');
    // With the series loaded but a different Frame of Reference UID, the validator refuses it too.
    const key = await pseudonym(SALT, 'image', '1.2.3.4');
    const affine = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 5, 0, 0, 0, 0, 1] as const;
    const loaded = await tamias('e11-needs-series-geometry.csv', { series: new Map([[key, { affineIjkToLps: affine, dims: [256, 196, 41] as const, frameOfReferenceUid: '1.2.3.9' }]]) });
    expect(loaded.findings[0]!.finding.shape).toEqual({ kind: 'box3d', i0: 50, j0: 32, k0: 16, i1: 118, j1: 154, k1: 21 });
    const moved: ImportedFinding = { ...loaded.findings[0]!, finding: { ...loaded.findings[0]!.finding, image: { ...(loaded.findings[0]!.finding.image as never), frameOfReferenceUid: '1.2.3.8' } } };
    const v = validateFindings([moved], { file: FILE, series: new Map([[key, { affineIjkToLps: affine, dims: [256, 196, 41] as const, frameOfReferenceUid: '1.2.3.9' }]]) });
    wellFormed(one(v.issues, 'frame-of-reference-differs'), 'row 3');
  });

  it('12. polygon is invalid: crossing itself, fewer than 3 corners, unclosed; repaired by the plan’s rule or refused, never dropped silently', async () => {
    const o = { ...opts('e12-polygon-invalid.geojson'), fileName: 'x.geojson', slide: COLON };
    const r = await readGeoJson(json('e12-polygon-invalid.geojson'), o);
    const bad = r.issues.filter((i) => i.code === 'polygon-invalid');
    expect(bad.map((i) => [i.row, i.severity])).toEqual([
      [4, 'error'],
      [2, 'error'],
      [3, 'error'],
    ]);
    expect(bad.find((i) => i.row === 2)!.message).toBe('polygon is invalid: the outer ring crosses itself near corner 1.');
    expect(bad.find((i) => i.row === 3)!.message).toBe('polygon is invalid: the outer ring has fewer than 3 corners.');
    expect(bad.find((i) => i.row === 4)!.message).toBe('polygon is invalid: the outer ring is not closed.');
    for (const i of bad) wellFormed(i, `feature ${i.row}`);
    expect(r.findings.map((f) => f.row)).toEqual([1]);
    const repaired = await readGeoJson(json('e12-polygon-invalid.geojson'), { ...o, plan: { polygons: 'repair' } });
    expect(repaired.findings.map((f) => f.row)).toEqual([1, 4]);
    expect(repaired.issues.find((i) => i.row === 4)).toMatchObject({ severity: 'warning', fix: 'Counted; nothing was dropped.' });
  });

  it('13. class not in the plan’s class map', async () => {
    const r = await readCoco(json('e13-class-not-in-plan.json'), opts('e13-class-not-in-plan.json', { plan: { classes: ['lung'] } }));
    const i = one(r.issues, 'class-not-in-plan');
    wellFormed(i, 'annotation 2', 'label');
    expect(r.findings.map((f) => f.finding.label)).toEqual(['lung']);
  });

  it('14. duplicate finding id is an error; the same reference drawn twice (IoU > 0.9) keeps the first with a warning', async () => {
    const r = await readGeoJson(json('e14-duplicate.geojson'), { ...opts('e14-duplicate.geojson'), fileName: 'x.geojson', slide: COLON });
    const dup = one(r.issues, 'duplicate-id');
    expect(dup.message).toBe('duplicate finding id: feature 1 has the same id.');
    wellFormed(dup, 'feature 3', 'id');
    const twice = one(r.issues, 'drawn-twice');
    expect(twice.severity).toBe('warning');
    wellFormed(twice, 'feature 2');
    expect(r.findings.map((f) => f.row)).toEqual([1]);
    // A product's boxes are not de-duplicated: a second box is its own false alarm.
    const product = await readGeoJson(json('e14-duplicate.geojson'), { ...opts('e14-duplicate.geojson'), fileName: 'x.geojson', slide: COLON, reference: false });
    expect(product.findings.map((f) => f.row)).toEqual([1, 2]);
  });

  it('15. the file claims an image size other than the image’s', async () => {
    const key = await pseudonym(SALT, 'image', 'chest_ct_z018.png');
    const r = await readCoco(json('e15-size-mismatch.json'), opts('e15-size-mismatch.json', { images: new Map([[key, { dims: [256, 196] as const }]]) }));
    const i = one(r.issues, 'size-mismatch');
    expect(i.message).toBe('the file claims image size 512 × 512, but the image is 256 × 196.');
    wellFormed(i, 'annotation 1', 'image size');
  });

  it('joins issues of one kind into one line with their rows', async () => {
    const r = await tamias('e03-box-size.csv');
    expect(summarizeIssues(r.issues).map((s) => s.text)).toEqual([
      'Reference boxes, row 4, field "x1": box has zero or negative size: x1 < x0. Is this file x, y, w, h? If so, declare order=xywh in the frame.',
      'Reference boxes, row 5, field "x1": box has zero or negative size (x1 ≤ x0). Each box needs x1 > x0 and y1 > y0 (or w and h above 0).',
    ]);
    const many = summarizeIssues([3, 9, 4].map((row) => ({ code: 'box-size' as const, severity: 'error' as const, file: FILE, row, field: 'x1', message: 'm.', fix: 'f.' })));
    expect(many).toEqual([{ severity: 'error', code: 'box-size', text: 'Reference boxes, rows 3, 4, 9, field "x1": m. f.' }]);
  });
});
