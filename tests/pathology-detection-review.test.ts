/**
 * Reviewing a product's detections (#370): class lists, decisions with who
 * and when, undo kept as a change, the summary, stepping, and the file.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CLASSES, DetectionReview, classListFile, newClass, parseClassList, reviewFile } from '../src/lib/pathology/detection-review';

const clock = () => {
  let t = Date.UTC(2026, 11, 31, 9, 0, 0);
  return () => new Date((t += 1000)).toISOString();
};

describe('class lists', () => {
  it('start with two classes in colour-blind-safe colours and different markers', () => {
    expect(DEFAULT_CLASSES.map((c) => c.name)).toEqual(['Class 1', 'Class 2']);
    expect(DEFAULT_CLASSES[0]!.color).not.toBe(DEFAULT_CLASSES[1]!.color);
    expect(DEFAULT_CLASSES[0]!.marker).not.toBe(DEFAULT_CLASSES[1]!.marker);
    expect(newClass(DEFAULT_CLASSES).name).toBe('Class 3');
  });

  it('save and load as a file, colours in lower case', () => {
    const list = [{ name: 'Tumour', color: '#D55E00', marker: 'square' as const }, { name: 'Stroma', color: '#009e73', marker: 'circle' as const }];
    const back = parseClassList(classListFile(list));
    expect(back).toEqual([{ name: 'Tumour', color: '#d55e00', marker: 'square' }, list[1]]);
  });

  it.each([
    ['{', 'The class list is not valid JSON.'],
    ['{"classes": []}', 'The file is not a class list'],
    ['{"format": "tamias.class-list.v1", "classes": []}', 'A class list holds 1 to 16 classes; this one has 0.'],
    ['{"format": "tamias.class-list.v1", "classes": [{"name": "", "color": "#000000"}]}', 'Class 1 needs a name'],
    ['{"format": "tamias.class-list.v1", "classes": [{"name": "A", "color": "red"}]}', 'Class 1 ("A") needs a colour as #rrggbb.'],
    ['{"format": "tamias.class-list.v1", "classes": [{"name": "A", "color": "#000000"}, {"name": "a", "color": "#ffffff"}]}', 'Two classes are named "A".'],
  ])('refuses %s', (text, why) => {
    expect(() => parseClassList(text)).toThrow(why);
  });
});

describe('DetectionReview', () => {
  it('records each decision with who and when, and its summary', () => {
    const r = new DetectionReview(4, clock());
    expect(r.decide(0, { action: 'accept' }, ' Reader A ')).toEqual({ item: 0, before: null, after: { action: 'accept' }, author: 'Reader A', at: '2026-12-31T09:00:01.000Z' });
    r.decide(1, { action: 'reject' }, 'Reader A');
    r.decide(2, { action: 'relabel', cls: 1 }, 'Reader B');
    // The same decision again is no change.
    expect(r.decide(2, { action: 'relabel', cls: 1 }, 'Reader B')).toBeNull();
    expect(r.summary()).toEqual({ accepted: 1, rejected: 1, relabelled: 1, open: 1 });
    // A changed decision keeps what it was.
    expect(r.decide(1, { action: 'accept' }, 'Reader B')).toMatchObject({ item: 1, before: { action: 'reject' }, after: { action: 'accept' } });
    expect(r.changes).toHaveLength(4);
  });

  it('undoes the last decisions in turn, each undo kept as a change', () => {
    const r = new DetectionReview(3, clock());
    r.decide(0, { action: 'accept' }, 'A');
    r.decide(0, { action: 'reject' }, 'A');
    r.decide(1, { action: 'relabel', cls: 0 }, 'A');
    expect(r.undo('A')).toMatchObject({ item: 1, before: { action: 'relabel', cls: 0 }, after: null });
    expect(r.undo('A')).toMatchObject({ item: 0, before: { action: 'reject' }, after: { action: 'accept' } });
    expect(r.decision(0)).toEqual({ action: 'accept' });
    expect(r.undo('A')).toMatchObject({ item: 0, after: null });
    expect(r.canUndo()).toBe(false);
    expect(r.undo('A')).toBeNull();
    expect(r.summary().open).toBe(3);
    expect(r.changes).toHaveLength(6);
  });

  it('needs a reader name and a detection that exists', () => {
    const r = new DetectionReview(2);
    expect(() => r.decide(0, { action: 'accept' }, '  ')).toThrow('Enter your name as the reader first');
    expect(() => r.decide(2, { action: 'accept' }, 'A')).toThrow('There is no detection 3.');
  });

  it('steps on and back, wrapping, and to the next one not decided', () => {
    const r = new DetectionReview(4);
    expect(r.next(3)).toBe(0);
    expect(r.next(0, -1)).toBe(3);
    r.decide(1, { action: 'accept' }, 'A');
    r.decide(2, { action: 'reject' }, 'A');
    expect(r.next(0, 1, true)).toBe(3);
    for (const k of [0, 3]) r.decide(k, { action: 'accept' }, 'A');
    expect(r.next(0, 1, true)).toBeNull();
    expect(new DetectionReview(0).next(0)).toBeNull();
  });

  it('saves a file with the layer by its place, the classes, decisions and changes, and no file or product name', () => {
    const r = new DetectionReview(3, clock());
    r.decide(0, { action: 'relabel', cls: 1 }, 'Reader A');
    r.decide(2, { action: 'reject' }, 'Reader A');
    const f = JSON.parse(reviewFile(r, 'Product 1', DEFAULT_CLASSES));
    expect(f).toMatchObject({
      format: 'tamias.detection-review.v1',
      layer: 'Product 1',
      detections: 3,
      summary: { accepted: 0, rejected: 1, relabelled: 1, open: 1 },
      decisions: [
        { item: 0, action: 'relabel', class: 'Class 2' },
        { item: 2, action: 'reject' },
      ],
    });
    expect(f.changes[0]).toEqual({ item: 0, before: null, after: { action: 'relabel', class: 'Class 2' }, author: 'Reader A', at: '2026-12-31T09:00:01.000Z' });
  });

  it('is kept apart from studies: the module reads nothing from a study or plan', () => {
    const src = readFileSync('src/lib/pathology/detection-review.ts', 'utf8');
    expect(src.match(/^import .*$/gm)).toEqual(["import type { Marker } from './vector-layer';"]);
  });
});
