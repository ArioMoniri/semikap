/**
 * Evaluate scores a model's output under the label mapping saved for it in
 * Review (#170): Score cases (`scoringPrediction`), and the setup line of Run on
 * images (`mappingNote`). The batch runs themselves are checked on the real
 * CTs in tests/batch-review-parity.test.ts.
 *
 * The masks here are MADE UP and tiny (eight voxels), so every score can be
 * worked out by hand.
 */
import { describe, expect, it, vi } from 'vitest';
import type * as ProfileData from '../src/lib/state/profile-data';
import type { MappingRow } from '../src/lib/labels/mapping';

vi.mock('../src/lib/state/profile-data', async (importOriginal) => {
  const real = await importOriginal<typeof ProfileData>();
  const store = real.memoryKV();
  return { ...real, profileDataKV: () => store };
});

const { mappingNote, savedMapping, scoringPrediction } = await import('../src/lib/benchmark/batch-pair');
const { namedRows, saveMapping, setRowLabels, suggestMapping } = await import('../src/lib/labels/mapping');
const { parseLabelSchema } = await import('../src/lib/labels/schema');
const lists = await import('../src/lib/labels/lists');
const { scoreSegmentation } = await import('../src/lib/metrics/score');

const PROFILE = 'p-map';
const list = lists.addList(
  lists.emptyLists(),
  parseLabelSchema({
    schema: 'tamias.labelschema.v1',
    name: 'Vessels list',
    labels: [
      { value: 1, name: 'Vessels', color: '#0072b2' },
      { value: 2, name: 'Nidus', color: '#e69f00' },
      { value: 3, name: 'Haemorrhage', color: '#cc79a7' },
    ],
  }),
  { id: 'll-000000000009', at: '2026-12-13T09:00:00.000Z' }
).lists[0]!;
const labels = { 0: 'background', 1: 'arteries', 2: 'veins', 3: 'nidus', 4: 'calcification' };
const model = { hash: 'm'.repeat(64), manifest: { name: 'Bands', version: '2', output: { type: 'segmentation' as const, labels } } };

/** arteries and veins into Vessels, nidus to Nidus, Haemorrhage left empty, calcification left out. */
async function save(): Promise<void> {
  let rows = suggestMapping(labels, list).rows as MappingRow[];
  rows = setRowLabels(rows, 1, [1, 2]);
  rows = setRowLabels(rows, 2, [3]);
  rows = setRowLabels(rows, 3, []);
  await saveMapping(PROFILE, model.hash, list.id, { rows: namedRows(rows, labels, list), model: { ...labels } });
}

describe('Score cases under a saved label mapping', () => {
  it('with no list, or nothing saved, the model’s own labels and names are scored, with the same line as the batch', async () => {
    const one = Uint8Array.from([1]);
    expect(await scoringPrediction(PROFILE, model, null, one)).toEqual({ mask: one, names: labels, record: null, note: null });
    const line = 'Bands 2 has no saved label mapping for Vessels list, so its labels are matched to the list by name. Match them in Review › Run.';
    expect(await scoringPrediction(PROFILE, { ...model, hash: 'n'.repeat(64) }, list, one)).toEqual({ mask: one, names: labels, record: null, note: line });
    expect(await mappingNote(PROFILE, { ...model, hash: 'n'.repeat(64) }, list)).toEqual({ tone: 'note', text: line });
    expect(await mappingNote(PROFILE, model, null)).toBeNull();
  });

  it('merges two model labels, leaves one list label empty and one model label out; the scores are the list’s', async () => {
    await save();
    // Model output (its own values) and a reference drawn with the list's values.
    const pred = [1, 2, 3, 4, 0, 2, 3, 0];
    const ref = [1, 1, 2, 0, 3, 0, 2, 0];
    const m = await scoringPrediction(PROFILE, model, list, Uint8Array.from(pred));
    expect([...m!.mask]).toEqual([1, 1, 2, 0, 0, 1, 2, 0]);
    expect(m!.names[1]).toBe('Vessels');
    expect(m!.record).toEqual({
      list: 'Vessels list',
      rows: [
        // `value` (the label's value in the scored mask) is kept since the second review of #196.
        { label: 'Vessels', from: ['arteries', 'veins'], value: 1 },
        { label: 'Nidus', from: ['nidus'], value: 2 },
        { label: 'Haemorrhage', from: [], value: 3 },
      ],
      leftOut: ['calcification'],
    });
    const scores = scoreSegmentation({
      refMask: Uint8Array.from(ref),
      refGrid: { dims: [8, 1, 1], spacing: [1, 1, 1] },
      predMask: m!.mask,
      predGrid: { dims: [8, 1, 1], spacing: [1, 1, 1] },
      labels: [1, 2, 3],
      options: { surface: false },
    });
    const by = Object.fromEntries(scores.perLabel.map((l) => [l.label, l]));
    // Vessels: predicted at 0, 1, 5; reference at 0, 1. Dice = 2·2 / (3 + 2).
    expect(by[1]!.tp).toBe(2);
    expect(by[1]!.fp).toBe(1);
    expect(by[1]!.dice).toBeCloseTo(0.8, 6);
    // Nidus: both at 2 and 6.
    expect(by[2]!.dice).toBeCloseTo(1, 6);
    // Haemorrhage, left empty: the model gives none of the reference's voxel.
    expect(by[3]!.fn).toBe(1);
    expect(by[3]!.dice).toBeCloseTo(0, 6);
    expect(await mappingNote(PROFILE, model, list)).toEqual({ tone: 'note', text: 'Bands 2 runs with the label mapping saved for Vessels list.' });
  });

  it('a mapping saved before the model’s labels changed stops the scoring in one sentence', async () => {
    await save();
    const changed = { ...model, manifest: { ...model.manifest, output: { ...model.manifest.output, labels: { ...labels, 2: 'venous' } } } };
    const sentence = 'Bands 2: the label mapping saved for Vessels list is out of date, so it was not used. Check it in Review › Run, then try again.';
    await expect(scoringPrediction(PROFILE, changed, list, Uint8Array.from([1]))).rejects.toThrow(sentence);
    await expect(savedMapping(PROFILE, changed, list)).rejects.toThrow(sentence);
    expect(await mappingNote(PROFILE, changed, list)).toEqual({ tone: 'warning', text: sentence });
  });
});
