import { describe, expect, it } from 'vitest';
import {
  batchPrerequisites,
  foundationBenchPrerequisites,
  governancePrerequisites,
  prerequisiteStatus,
  scorePrerequisites,
  summarizePrerequisites,
} from '../src/lib/ui/prerequisites';

describe('summarizePrerequisites', () => {
  it('counts what is done and names the next step', () => {
    const s = summarizePrerequisites([
      { id: 'a', label: 'Open a series', done: true },
      { id: 'b', label: 'Run a model', done: false },
      { id: 'c', label: 'Set a reference', done: false },
    ]);
    expect(s).toMatchObject({ ready: false, done: 1, total: 3, progress: '1 of 3 done' });
    expect(s.next?.id).toBe('b');
  });

  it('is ready when every item is done, and when there are no items', () => {
    expect(summarizePrerequisites([{ id: 'a', label: 'x', done: true }])).toMatchObject({
      ready: true,
      next: null,
    });
    expect(summarizePrerequisites([]).ready).toBe(true);
  });

  it('states status in words, not only colour', () => {
    expect(prerequisiteStatus(true)).toBe('Done');
    expect(prerequisiteStatus(false)).toBe('To do');
  });
});

describe('Score cases', () => {
  it('lists a prediction and a reference, in that order', () => {
    const items = scorePrerequisites({ hasPrediction: false, hasReference: false });
    expect(items.map((i) => i.id)).toEqual(['prediction', 'reference']);
    expect(summarizePrerequisites(items).ready).toBe(false);
    expect(
      summarizePrerequisites(scorePrerequisites({ hasPrediction: true, hasReference: true })).ready
    ).toBe(true);
  });

  it('batch needs two registered models and says how many are there', () => {
    expect(batchPrerequisites({ models: 0 })[0]!.label).toContain('0 of 2');
    expect(batchPrerequisites({ models: 1 })[0]).toMatchObject({ done: false });
    expect(batchPrerequisites({ models: 3 })[0]).toMatchObject({ done: true });
  });
});

describe('Governance', () => {
  it('one item per output, each saying what it unlocks', () => {
    const items = governancePrerequisites({ loadedModel: false, registered: 0, records: 0 });
    expect(items.map((i) => i.id)).toEqual(['model-card', 'definition', 'reference-set']);
    expect(items.every((i) => !i.done)).toBe(true);
    for (const i of items) expect(i.label).toMatch(/model card|benchmark definition|reference set/i);
    // Same verbs as the comparison spec (§9.2): freeze, not lock.
    expect(items.map((i) => i.label).join(' ')).not.toMatch(/\block/i);
    expect(items.find((i) => i.id === 'reference-set')!.label).toContain('download the reference set');
    // The bundle is made from a frozen comparison (#97), so the definition row only downloads.
    expect(items.find((i) => i.id === 'definition')!.label).toContain('download a benchmark definition');
    expect(items.map((i) => i.label).join(' ')).not.toMatch(/bundle/i);
    // A registered (cached) model carries what its card needs: the card does not wait for a load.
    const cached = governancePrerequisites({ loadedModel: false, registered: 1, records: 0 });
    expect(cached.find((i) => i.id === 'model-card')!.done).toBe(true);
    expect(cached.find((i) => i.id === 'model-card')!.label).toMatch(/Radiology.*Library|Library.*Radiology/);
    const done = governancePrerequisites({ loadedModel: true, registered: 2, records: 5 });
    expect(done.every((i) => i.done)).toBe(true);
  });
});

describe('Foundation benchmark', () => {
  const base = { chosen: 1, images: 4, csv: true, mode: 'encoder' as const };
  it('asks for the CSV only when the mode needs one', () => {
    expect(foundationBenchPrerequisites(base).map((i) => i.id)).toEqual([
      'models',
      'images',
      'csv',
    ]);
    expect(foundationBenchPrerequisites({ ...base, mode: 'world-model' }).map((i) => i.id)).toEqual(
      ['models', 'images']
    );
  });

  it('names the input in the words of the mode', () => {
    const none = { ...base, chosen: 0, images: 0, csv: false };
    expect(foundationBenchPrerequisites(none).map((i) => i.label)).toEqual([
      'Tick at least one model',
      'Choose the image folder',
      'Choose the labels CSV',
    ]);
    expect(foundationBenchPrerequisites({ ...none, mode: 'vqa' })[2]!.label).toBe(
      'Choose the questions CSV'
    );
    expect(foundationBenchPrerequisites({ ...none, mode: 'world-model' })[1]!.label).toBe(
      'Choose the frames of a clip'
    );
  });

  it('is ready once every input is there', () => {
    expect(summarizePrerequisites(foundationBenchPrerequisites(base)).ready).toBe(true);
  });
});
