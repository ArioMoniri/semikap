/**
 * Local slide library (#377): studies, search and filters, worklist statuses,
 * tags and ordering by a model's score. Slides are the real example slide
 * (examples/pathology/colon_he_cptac_coad.jpg, CPTAC-COAD, CC BY 4.0) and the
 * IDC DICOM WSI fixtures, kept by their SHA-256.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { memoryKV } from '../src/lib/state/profile-data';
import {
  addSlide,
  addTag,
  filterSlides,
  listLibrary,
  modelKey,
  orderSlides,
  recordScore,
  removeSlide,
  removeTag,
  runScore,
  scoredModels,
  scoreFromResultJson,
  setStatus,
  setStudy,
  studiesOf,
  tagsOf,
  updateLibrary,
  type LibrarySlide,
} from '../src/lib/pathology/library/library';
import { buildResultSidecar } from '../src/lib/pathology/export';

const sha = (p: string) => createHash('sha256').update(readFileSync(p)).digest('hex');
const EXAMPLE = sha('examples/pathology/colon_he_cptac_coad.jpg');
const GTEX = sha('tests/fixtures/pathology/dicom-wsi/gtex/level-0.dcm');
const CPTAC = sha('tests/fixtures/pathology/dicom-wsi/cptac/level-0.dcm');
const T0 = '2026-12-31T10:00:00.000Z';
const T1 = '2026-12-31T10:01:00.000Z';
const T2 = '2026-12-31T10:02:00.000Z';
const MODEL = { name: 'Tissue mask', version: '1.0.0', sha256: 'a'.repeat(64) };
const MODEL2 = { name: 'Tissue mask', version: '1.1.0', sha256: 'b'.repeat(64) };

function three(): LibrarySlide[] {
  let l = addSlide([], { sha256: EXAMPLE, format: 'jpeg', bytes: 1, width: 10, height: 10, mpp: 4.0016, study: 'Colon set', tags: ['H&E'] }, T0);
  l = addSlide(l, { sha256: GTEX, format: 'dicom', bytes: 2, study: 'Colon set' }, T1);
  l = addSlide(l, { sha256: CPTAC, format: 'dicom', bytes: 3, study: '  Second   batch ' }, T2);
  return l;
}

describe('slides and their fields', () => {
  it('keeps a slide by its SHA-256 and neutral name only, starting in To do', () => {
    const [s] = addSlide([], { sha256: EXAMPLE, format: 'jpeg', bytes: 1 }, T0);
    expect(s).toMatchObject({ sha256: EXAMPLE, name: `slide-${EXAMPLE.slice(0, 12)}`, status: 'todo', study: null, tags: [], scores: [] });
    expect(Object.keys(s!)).not.toContain('fileName');
    expect(() => addSlide([], { sha256: 'abc', format: 'jpeg', bytes: 1 }, T0)).toThrow(/SHA-256/);
  });

  it('adding a slide again merges its study and tags instead of doubling it', () => {
    let l = addSlide([], { sha256: EXAMPLE, format: 'jpeg', bytes: 1, tags: ['a'] }, T0);
    l = addSlide(l, { sha256: EXAMPLE, format: 'jpeg', bytes: 1, tags: ['a', 'b'], study: 'S' }, T1);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ tags: ['a', 'b'], study: 'S', addedAt: T0, updatedAt: T1 });
  });

  it('moves through the worklist statuses, studies and tags', () => {
    let l = three();
    l = setStatus(l, GTEX, 'in-review', T2);
    l = setStatus(l, CPTAC, 'done', T2);
    l = setStudy(l, EXAMPLE, null, T2);
    l = addTag(l, GTEX, ' needs  recut ', T2);
    l = addTag(l, GTEX, 'needs recut', T2);
    l = removeTag(l, EXAMPLE, 'H&E', T2);
    expect(l.map((s) => s.status)).toEqual(['todo', 'in-review', 'done']);
    expect(l.find((s) => s.sha256 === GTEX)!.tags).toEqual(['needs recut']);
    expect(studiesOf(l)).toEqual(['Colon set', 'Second batch']);
    expect(tagsOf(l)).toEqual(['needs recut']);
    expect(() => setStatus(l, 'f'.repeat(64), 'done', T2)).toThrow(/not in the library/);
    expect(removeSlide(l, GTEX).map((s) => s.sha256)).toEqual([EXAMPLE, CPTAC]);
  });
});

describe('search and filters', () => {
  it('filters by name, study, tag, status and format', () => {
    let l = three();
    l = setStatus(l, GTEX, 'done', T2);
    expect(filterSlides(l, { query: EXAMPLE.slice(0, 6) }).map((s) => s.sha256)).toEqual([EXAMPLE]);
    expect(filterSlides(l, { query: 'colon' })).toHaveLength(2);
    expect(filterSlides(l, { query: 'h&e' }).map((s) => s.sha256)).toEqual([EXAMPLE]);
    expect(filterSlides(l, { study: 'Second batch' }).map((s) => s.sha256)).toEqual([CPTAC]);
    expect(filterSlides(l, { tag: 'H&E' }).map((s) => s.sha256)).toEqual([EXAMPLE]);
    expect(filterSlides(l, { status: 'done' }).map((s) => s.sha256)).toEqual([GTEX]);
    expect(filterSlides(l, { format: 'dicom', status: 'todo' }).map((s) => s.sha256)).toEqual([CPTAC]);
  });
});

describe('AI-based priority', () => {
  it('orders by the chosen model, highest first, slides without its score last', () => {
    let l = three();
    l = recordScore(l, GTEX, { model: MODEL, value: 0.2, rule: 'labelled-share' }, T2);
    l = recordScore(l, CPTAC, { model: MODEL, value: 0.7, rule: 'labelled-share' }, T2);
    l = recordScore(l, EXAMPLE, { model: MODEL2, value: 0.99, rule: 'labelled-share' }, T2);
    const key = modelKey(MODEL);
    expect(key).toBe('Tissue mask@1.0.0#aaaaaaaaaaaa');
    expect(orderSlides(l, { by: 'score', model: key }).map((s) => s.sha256)).toEqual([CPTAC, GTEX, EXAMPLE]);
    expect(orderSlides(l, { by: 'score', model: modelKey(MODEL2) }).map((s) => s.sha256)).toEqual([EXAMPLE, GTEX, CPTAC]);
    expect(orderSlides(l, { by: 'added' }).map((s) => s.sha256)).toEqual([EXAMPLE, GTEX, CPTAC]);
    expect(scoredModels(l).map((m) => [m.key, m.slides])).toEqual([
      [key, 2],
      [modelKey(MODEL2), 1],
    ]);
  });

  it('a new score from the same model version replaces the old one', () => {
    let l = three();
    l = recordScore(l, GTEX, { model: MODEL, value: 0.2, rule: 'labelled-share' }, T1);
    l = recordScore(l, GTEX, { model: MODEL, value: 0.4, rule: 'labelled-share' }, T2);
    expect(l.find((s) => s.sha256 === GTEX)!.scores).toEqual([{ key: modelKey(MODEL), model: MODEL, value: 0.4, rule: 'labelled-share', at: T2 }]);
    expect(() => recordScore(l, GTEX, { model: MODEL, value: 1.5, rule: 'highest-score' }, T2)).toThrow(/between 0 and 1/);
  });

  it('takes a score from a run: the labelled share of a mask, the highest score of patches or a heatmap', () => {
    // Hand-counted: 3 of 8 pixels carry a label other than the transparent 0.
    expect(runScore({ kind: 'segmentation', buffer: new Uint8Array([0, 1, 1, 0, 0, 2, 0, 0]), transparentLabel: 0 })).toEqual({ value: 3 / 8, rule: 'labelled-share' });
    expect(runScore({ kind: 'heatmap', buffer: new Uint8Array([0, 51, 255, 3]), transparentLabel: null })).toEqual({ value: 1, rule: 'highest-score' });
    expect(
      runScore({ kind: 'classification', buffer: new Uint8Array(0), transparentLabel: null, patches: [{ x: 0, y: 0, width: 1, height: 1, label: 0, score: 0.3 }, { x: 0, y: 0, width: 1, height: 1, label: 1, score: 0.8 }] })
    ).toEqual({ value: 0.8, rule: 'highest-score' });
  });

  it('reads a score from the result JSON the app exports', () => {
    const manifest = JSON.parse(readFileSync('examples/pathology/tissue_mask.json', 'utf8'));
    const json = buildResultSidecar({
      appVersion: '0',
      slide: { name: 'x', bytes: 1, sha256: EXAMPLE, width: 4, height: 2, mppX: 4, mppY: 4, mppSource: 'file' },
      model: { manifest, sha256: 'c'.repeat(64), fileName: 'tissue_mask.onnx' },
      result: {
        kind: 'segmentation',
        roi: { x: 0, y: 0, width: 4, height: 2 },
        mpp: 4,
        resultWidth: 4,
        resultHeight: 2,
        buffer: new Uint8Array([0, 1, 1, 1, 0, 0, 1, 0]),
        transparentLabel: 0,
        provider: 'wasm',
        attempted: ['wasm'],
        durationMs: 1,
      },
      files: {},
    });
    const s = scoreFromResultJson(JSON.parse(JSON.stringify(json)))!;
    expect(s).toEqual({ sha256: EXAMPLE, model: { name: manifest.name, version: manifest.version, sha256: 'c'.repeat(64) }, value: 0.5, rule: 'labelled-share' });
    expect(() => scoreFromResultJson({ format: 'other' })).toThrow(/not a result JSON/);
  });
});

describe('the store', () => {
  it('keeps each profile apart and survives a reload', async () => {
    const store = memoryKV();
    await updateLibrary('p1', (l) => addSlide(l, { sha256: EXAMPLE, format: 'jpeg', bytes: 1 }, T0), store);
    await updateLibrary('p2', (l) => addSlide(l, { sha256: GTEX, format: 'dicom', bytes: 1 }, T0), store);
    await updateLibrary('p1', (l) => setStatus(l, EXAMPLE, 'in-review', T1), store);
    expect((await listLibrary('p1', store)).map((s) => [s.sha256, s.status])).toEqual([[EXAMPLE, 'in-review']]);
    expect((await listLibrary('p2', store)).map((s) => s.sha256)).toEqual([GTEX]);
    await expect(updateLibrary('p1', (l) => setStatus(l, GTEX, 'done', T1), store)).rejects.toThrow(/not in the library/);
    expect(await listLibrary('p1', store)).toHaveLength(1);
    expect(await listLibrary('p3', store)).toEqual([]);
  });
});
