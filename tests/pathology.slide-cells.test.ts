/**
 * The slide import of an immunostain cell study (#288 E5): the reference's
 * and a product's cell points (GeoJSON), each cell's class read from the
 * properties key the plan names and mapped by the plan's values, joined onto
 * the slide units and fingerprinted with the study's other files.
 *
 * Fixtures: tests/fixtures/pathology-ki67-cells (made-up slide list over the
 * real public images that ship with TAMIAS, a made-up reference and made-up
 * cell points; see its README; `python3 -I scripts/make_fixture_e5.py`). The
 * last test builds the e2e study and the page model the e2e test reads back
 * from the screen (regenerate with UPDATE_E2E_FIXTURE=1).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseCellPoints } from '../src/lib/pathology/eval/cell-points';
import { parseSlideManifest } from '../src/lib/pathology/eval/slide-manifest';
import { parseSlideReference, parseSlideScores } from '../src/lib/pathology/eval/slide-scores';
import { joinSlideStudy } from '../src/lib/pathology/eval/slide-study';
import { SlideImportError, type PickedTable } from '../src/lib/pathology/eval/table';
import type { CellClassPlan } from '../src/lib/plan/cell-classes';
import { resultsView } from '../src/lib/plan/gate';
import { draftPlan, validatePlan, type AnalysisPlan } from '../src/lib/plan/plan';
import { createStudy, lockStudy, openResults, type StudyContext } from '../src/lib/plan/study';
import { computeResults } from '../src/lib/results/engine';
import { pageVersion } from '../src/lib/results/page';
import { expectedFiles, joinLockedFiles, readLockedFile } from '../src/lib/results/reload';
import { STATS_MODULE_VERSION } from '../src/lib/stats/version';

const DIR = 'tests/fixtures/pathology-ki67-cells';
const SALT = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const pkg = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
const ctx: StudyContext = { actor: 'e2e', now: '2026-12-28T10:00:00.000Z', appVersion: pkg.version, statsVersion: STATS_MODULE_VERSION };

const text = (name: string) => readFileSync(`${DIR}/${name}`, 'utf8');
const picked = (name: string, body?: string): PickedTable => ({ name, bytes: new TextEncoder().encode(body ?? text(name)) });
const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const RAW_IDS = [...text('slides.csv').matchAll(/\b(?:SL-\d{4}|P-\d{2}|C-\d{2})\b/g)].map((m) => m[0]);

const CLASSES: CellClassPlan = {
  property: 'classification.name',
  values: { positive: ['Tumor: Positive', 'Positive'], negative: ['Tumor: Negative'], excluded: ['Stroma', 'Immune cells'] },
  matching: 'class-blind',
  index: 'positive-of-positive-and-negative',
  primary: 'index-agreement',
};

function plan(classes: CellClassPlan = CLASSES): AnalysisPlan {
  const p = draftPlan({
    title: 'Ki-67 nuclei in breast biopsies, made-up check',
    domain: 'pathology',
    intendedUse: 'Mark Ki-67 positive and negative tumour nuclei, and call a slide high at an index of 20% or more.',
    population: { description: 'Made-up biopsies', sites: ['site-1', 'site-2'] },
    products: [{ id: 'A', name: 'Product A', version: '2.0' }],
    productUnderTest: 'A',
  });
  return {
    ...p,
    endpoints: { primary: { id: 'primary', metric: 'sensitivity', productId: 'A', target: null }, secondary: [{ id: 'specificity', metric: 'specificity', productId: 'A', target: null }] },
    thresholds: [{ productId: 'A', threshold: 0.2, positiveWhen: 'score>=threshold' }],
    matching: {
      criterion: 'centre-distance',
      threshold: 8,
      unit: 'um',
      assignment: 'greedy-score',
      tieBreak: 'score-desc-then-iou-desc-then-id',
      duplicates: 'ignore',
      mpp: { x: 4, y: 4, source: 'file' },
      ignoreLabels: [],
      region: 'whole-image',
      unitFromFindings: null,
    },
    detection: { tissue: { source: 'none', modelSha256: null, modelThreshold: null }, areaMm2: 1, froc: null, counts: null, cellClasses: classes },
  };
}

async function refusal(p: Promise<unknown>): Promise<string> {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(SlideImportError);
  return (e as Error).message;
}

async function study(salt = SALT, p = plan()) {
  return joinSlideStudy(
    {
      manifest: await parseSlideManifest(picked('slides.csv'), salt, p.slideIds!),
      reference: await parseSlideReference(picked('reference.csv'), salt),
      outputs: [await parseSlideScores(picked('product-a.csv'), salt, 'A')],
      cells: [await parseCellPoints(picked('reference-cells.geojson'), salt, null, CLASSES), await parseCellPoints(picked('product-a-cells.geojson'), salt, 'A', CLASSES)],
    },
    p,
  );
}

const fc = (features: unknown[]) => JSON.stringify({ type: 'FeatureCollection', features });
const pt = (props: Record<string, unknown>, coordinates: unknown = [1, 2], type = 'Point') => ({ type: 'Feature', geometry: { type, coordinates }, properties: props });

describe('cell points of an immunostain study (#288 E5)', () => {
  it('the slide list names real public images that ship with TAMIAS', () => {
    const shas = [...text('slides.csv').matchAll(/,([0-9a-f]{64})$/gm)].map((m) => m[1]);
    const real = [...Array.from({ length: 8 }, (_, i) => `examples/foundation/images/colon_0${i}.png`), 'examples/pathology/colon_he_cptac_coad.jpg'].map(sha);
    expect(shas).toEqual(real);
  });

  it('reads each cell’s class from the plan’s key, its position and its score, by slide pseudonym; no raw id is kept', async () => {
    const ref = await parseCellPoints(picked('reference-cells.geojson'), SALT, null, CLASSES);
    const prod = await parseCellPoints(picked('product-a-cells.geojson'), SALT, 'A', CLASSES);
    expect(ref.file.role).toBe('reference-cells');
    expect(prod.file.role).toBe('output-cells');
    expect(prod.file.productId).toBe('A');
    expect([...ref.cells.values()].reduce((s, c) => s + c.length, 0)).toBe(353);
    expect(ref.cells.size).toBe(9);
    expect(prod.cells.size).toBe(8);
    const first = [...prod.cells.values()][0]![0]!;
    expect(first).toEqual({ id: '1.1', x: 3, y: 2, label: 'Tumor: Positive', score: 0.9 });
    const keys = JSON.stringify([...ref.cells.keys(), ...prod.cells.keys()]);
    for (const id of new Set(RAW_IDS)) expect(keys, id).not.toContain(id);
  });

  it('a MultiPoint is several cells of one class, and an outline is a cell at the centre of its box', async () => {
    const body = fc([
      pt({ slide_id: 'SL-0501', classification: { name: 'Tumor: Negative' } }, [
        [1, 1],
        [5, 5],
      ], 'MultiPoint'),
      pt({ slide_id: 'SL-0501', classification: { name: 'Stroma' } }, [
        [
          [10, 10],
          [14, 10],
          [14, 16],
          [10, 10],
        ],
      ], 'Polygon'),
    ]);
    const r = await parseCellPoints(picked('c.geojson', body), SALT, null, CLASSES);
    expect([...r.cells.values()][0]).toEqual([
      { id: '1.1', x: 1, y: 1, label: 'Tumor: Negative' },
      { id: '1.2', x: 5, y: 5, label: 'Tumor: Negative' },
      { id: '2.1', x: 12, y: 13, label: 'Stroma' },
    ]);
  });

  it('refuses a cell with no class or a class the plan does not list, by feature and without the value; and a slide id that looks like an accession', async () => {
    const body = fc([
      pt({ slide_id: 'SL-0501', classification: { name: 'Tumor: Positive' } }),
      pt({ slide_id: 'SL-0501' }),
      pt({ slide_id: 'SL-0501', classification: { name: 'Mitosis 7731' } }),
      pt({ slide_id: 'SL-0501', classification: { name: 'Nucleus' } }),
    ]);
    const m = await refusal(parseCellPoints(picked('c.geojson', body), SALT, 'A', CLASSES));
    expect(m).toBe(
      'Cell file: feature 2 has no class in properties.classification.name; the class of features 3 and 4 is not one the plan lists for positive, negative or excluded cells. Correct the file, or amend the plan’s cell classes. Nothing from this file was kept.',
    );
    expect(m).not.toContain('7731');
    expect(await refusal(parseCellPoints(picked('c.geojson', fc([pt({ classification: { name: 'Stroma' } })])), SALT, null, CLASSES))).toBe(
      'Reference cells: feature 1 names no slide. Give each feature its slide in properties.slide_id. Nothing from this file was kept.',
    );
    expect(await refusal(parseCellPoints(picked('c.geojson', fc([pt({ slide_id: 'S24-012345', classification: { name: 'Stroma' } })])), SALT, null, CLASSES))).toMatch(
      /^Reference cells: the slide id of feature 1: this looks like .+\. Use the pseudonymous slide ids of the slide list\. Nothing from this file was kept\.$/,
    );
    expect(await refusal(parseCellPoints(picked('c.geojson', fc([pt({ slide_id: 'SL-0501', classification: { name: 'Stroma' }, score: 0.4 })])), SALT, null, CLASSES))).toBe(
      'Reference cells: the reference’s cells have scores. Reference cells are not scored; leave the score out.',
    );
    expect(await refusal(parseCellPoints(picked('c.geojson', '{"type":"Feature"}'), SALT, null, CLASSES))).toBe('Reference cells: the file is not a GeoJSON FeatureCollection. Export it again as GeoJSON.');
    expect(await refusal(parseCellPoints(picked('c.geojson', 'not json'), SALT, null, CLASSES))).toBe('Reference cells: the file is not valid JSON. Export it again as GeoJSON.');
  });

  it('joins the cells onto the slides, by class label, and fingerprints both cell files', async () => {
    const s = await study();
    expect(s.check.problems).toEqual([]);
    expect(s.units).toHaveLength(9);
    for (const u of s.units) {
      expect(u.reference.findings).toBeDefined();
      expect(u.findings?.['A']).toBeDefined();
      for (const f of [...u.reference.findings!, ...u.findings!['A']!]) expect(f.image).toMatchObject({ kind: 'slide-level0', slideKey: u.unitId, mppX: 4, mppY: 4 });
    }
    expect(s.files.map((f) => f.role)).toEqual(['slide-manifest', 'reference', 'output', 'reference-cells', 'output-cells']);
    expect(s.fingerprint!.files.map((f) => f.role)).toEqual(['reference', 'output', 'slide-manifest', 'reference-cells', 'output-cells']);
  });

  it('needs the reference’s cells on a plan with cell classes, takes none without, and needs each slide’s µm per pixel for a tolerance in µm', async () => {
    const p = plan();
    const base = {
      manifest: await parseSlideManifest(picked('slides.csv'), SALT, p.slideIds!),
      reference: await parseSlideReference(picked('reference.csv'), SALT),
      outputs: [await parseSlideScores(picked('product-a.csv'), SALT, 'A')],
    };
    const prod = await parseCellPoints(picked('product-a-cells.geojson'), SALT, 'A', CLASSES);
    expect(joinSlideStudy({ ...base, cells: [prod] }, p).check.problems).toEqual(['Reference cells: the plan reads the class of each cell; load the reference’s cell file.']);
    const without = { ...p, detection: { tissue: p.detection!.tissue, areaMm2: 1, froc: null, counts: null } };
    expect(joinSlideStudy({ ...base, cells: [prod] }, without).check.problems).toEqual(['Cell files: the plan has no cell classes, so it takes no cell files.']);
    const noMpp = text('slides.csv').replace(/,4,([0-9a-f]{64})$/m, ',,$1');
    const manifest = await parseSlideManifest(picked('slides.csv', noMpp), SALT, p.slideIds!);
    const ref = await parseCellPoints(picked('reference-cells.geojson'), SALT, null, CLASSES);
    expect(joinSlideStudy({ ...base, manifest, cells: [ref, prod] }, p).check.problems).toEqual([
      'Slide list: row 2 have no µm per pixel. The plan matches cells within a distance in µm; give each slide its µm per pixel.',
    ]);
  });

  it('a locked study’s cell files load again: one changed by a byte is refused, the right one joins', async () => {
    const p = plan();
    const s = await study();
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e5_reload' }), s.fingerprint!, ctx);
    const v = locked.versions[0]!;
    const expected = expectedFiles(v.data, v.plan);
    expect(expected.map((e) => e.label)).toEqual(['Slide list', 'Reference', 'Reference cells', 'Scores of Product A', 'Cells of Product A']);
    const files = new Map<string, NonNullable<Awaited<ReturnType<typeof readLockedFile>>['parsed']>>();
    const name = { 'slide-manifest': 'slides.csv', reference: 'reference.csv', 'reference-cells': 'reference-cells.geojson', 'output:A': 'product-a.csv', 'output-cells:A': 'product-a-cells.geojson' } as Record<string, string>;
    for (const e of expected) {
      const r = await readLockedFile(e, picked(name[e.key]!), SALT, v.plan);
      expect(r.check.ok, e.key).toBe(true);
      files.set(e.key, r.parsed!);
    }
    const changed = await readLockedFile(expected.find((e) => e.key === 'output-cells:A')!, picked('x.geojson', text('product-a-cells.geojson').replace('"score": 0.9', '"score": 0.91')), SALT, v.plan);
    expect(changed.check.ok).toBe(false);
    expect(!changed.check.ok && changed.check.message).toMatch(/^Cells of Product A: refused\. This is not the file the plan was locked with/);
    const joined = joinLockedFiles(v.plan, v.data, files);
    expect('rows' in joined && joined.rows.units).toEqual(s.units);
  });

  it('is the e2e fixture: the locked study with the e2e salt, and its page by cell class (regenerate with UPDATE_E2E_FIXTURE=1)', async () => {
    const E2E_SALT = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
    const p = plan();
    expect(validatePlan(p)).toEqual([]);
    const s = await study(E2E_SALT);
    const locked = await lockStudy(await createStudy(p, { ...ctx, id: 'study_e2e_ki67_cells' }), s.fingerprint!, ctx);
    const out = 'e2e/fixtures/pathology-ki67-cells-study.json';
    const json = `${JSON.stringify({ salt: E2E_SALT, study: locked }, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(out, json);
    expect(readFileSync(out, 'utf8')).toBe(json);
    for (const id of new Set(RAW_IDS)) expect(json, id).not.toContain(id);

    const opened = await openResults(locked, ctx);
    const results = computeResults(opened.analysis, s.units, { slides: s.slides });
    const page = pageVersion(results, p, resultsView(opened.study).order[0]!, 1);
    const blocks = page.cellClasses!;
    expect(blocks).toHaveLength(1);
    const b = blocks[0]!;
    expect(b.sections.map((x) => [x.role, x.id])).toEqual([
      ['primary', 'cells-index'],
      ['secondary', 'cells-class-agreement'],
      ['secondary', 'cells-detection'],
    ]);
    const pinned = {
      heading: b.heading,
      plan: b.plan,
      failures: b.failures,
      sections: b.sections.map((x) => ({ id: x.id, role: x.role, heading: x.heading, note: x.note, ...(x.table ? { table: x.table } : {}) })),
      measures: Object.fromEntries(b.sections.flatMap((x) => x.analyses.flatMap((a) => a.measures.map((m) => [m.id, { label: m.label, ...m.shown }])))),
    };
    const pinOut = 'e2e/fixtures/study-results/pathology-ki67-cells.json';
    const pinJson = `${JSON.stringify(pinned, null, 2)}\n`;
    if (process.env.UPDATE_E2E_FIXTURE === '1') writeFileSync(pinOut, pinJson);
    expect(readFileSync(pinOut, 'utf8')).toBe(pinJson);
    for (const id of new Set(RAW_IDS)) expect(pinJson, id).not.toContain(id);
    for (const banned of ['validated', 'approved', 'certified', 'pre-registered', 'proves', 'guarantees']) expect(pinJson.toLowerCase(), banned).not.toContain(banned);
  });
});
