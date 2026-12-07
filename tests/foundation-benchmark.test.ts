/**
 * Encoder benchmark orchestration on the committed toy embeddings: one metric set per
 * model, and pairwise comparison (another model, or the same model quantised).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fromRows } from '../src/lib/foundation/eval/linalg';
import { compareEncoders, evaluateEncoder, encoderRuns, encoderSuite, scoreVqa, vqaPrompt, worldModelRun } from '../src/lib/foundation/eval/benchmark';

const fx = JSON.parse(readFileSync(new URL('./fixtures/foundation-toy-embeddings.json', import.meta.url), 'utf8')) as {
  labels: string[];
  files: string[];
  A: number[][];
  A_int8: number[][];
  B: number[][];
  expected: Record<string, number>;
};
const classes = [...new Set(fx.labels)].sort();
const y = fx.labels.map((l) => classes.indexOf(l));
const opts = { k: 5, temperature: 0.07, folds: 4, lambdas: [1e-2], retrievalKs: [1, 5] };

describe('evaluateEncoder', () => {
  it('kNN, probe, retrieval and RankMe on one embedding set', () => {
    const m = evaluateEncoder(fromRows(fx.A), y, opts);
    expect(m.knn.accuracy).toBeCloseTo(fx.expected['knn_loo_k5_A']!, 10);
    expect(m.retrieval.mAP).toBeCloseTo(fx.expected['map_A']!, 10);
    expect(m.rankMe).toBeCloseTo(fx.expected['rankme_A']!, 6);
    // class order differs from the reference (sorted here), so probe accuracy can only be range-checked
    expect(m.probe.accuracy).toBeGreaterThan(0.8);
    expect(m.classes).toBe(3);
  });

  it('needs at least two items per class for the folds', () => {
    expect(() => evaluateEncoder(fromRows([[1, 0], [0, 1], [1, 1]]), [0, 1, 1], opts)).toThrow(/class/);
  });
});

describe('compareEncoders', () => {
  const a = { emb: fromRows(fx.A), metrics: evaluateEncoder(fromRows(fx.A), y, opts) };
  const a8 = { emb: fromRows(fx.A_int8), metrics: evaluateEncoder(fromRows(fx.A_int8), y, opts) };
  const b = { emb: fromRows(fx.B), metrics: evaluateEncoder(fromRows(fx.B), y, opts) };

  it('against its own int8 quantisation: CKA, cosine and neighbourhoods almost identical', () => {
    const c = compareEncoders(a, a8, fx.files, { k: 5, sameSpace: true });
    expect(c.cka).toBeCloseTo(fx.expected['cka_A_A8']!, 6);
    expect(c.cosine!.mean).toBeCloseTo(fx.expected['cos_A_A8_mean']!, 6);
    expect(c.knnOverlap).toBeGreaterThan(0.9);
    expect(c.knn.n).toBe(24);
  });

  it('against another model: CKA only (different embedding spaces), paired accuracy test', () => {
    const c = compareEncoders(a, b, fx.files, { k: 5, sameSpace: false });
    expect(c.cka).toBeCloseTo(fx.expected['cka_A_B']!, 6);
    expect(c.cosine).toBeNull();
    expect(c.knn.test).toMatch(/McNemar/);
    expect(c.knn.diff).toBeCloseTo(fx.expected['knn_loo_k5_A']! - fx.expected['knn_loo_k5_B']!, 10);
  });

  it('per-item runs for the benchmark record store', () => {
    const runs = encoderRuns(a.metrics, fx.files, {
      model: { name: 'Toy encoder A', version: '1.0.0', sha256: 'x'.repeat(64), runtime: 'ort', provider: 'wasm' },
      datasetName: 'toy',
      inferMs: 10,
    });
    expect(runs.map((r) => r.kind)).toEqual(['knn', 'linear-probe', 'retrieval']);
    expect(runs[0]!.items).toHaveLength(24);
    expect(runs[2]!.metric).toBe('AP');
  });
});

describe('vqaPrompt', () => {
  it('lists the options for closed questions and uses the manifest instruction', () => {
    expect(vqaPrompt(undefined, ' Is there an effusion? ', ['yes', 'no'])).toBe(
      'Is there an effusion?\nOptions: yes, no.\nAnswer with one of the options only.',
    );
    expect(vqaPrompt({ openSuffix: 'One word.' }, 'Which side?')).toBe('Which side?\nOne word.');
  });
});

describe('scoreVqa', () => {
  it('closed items by extracted option, open items by normalised exact match and token F1', () => {
    const s = scoreVqa([
      { itemId: '1', question: 'Effusion?', answer: 'yes', options: ['yes', 'no'], response: 'Yes, there is a small effusion.' },
      { itemId: '2', question: 'Pneumothorax?', answer: 'no', options: ['yes', 'no'], response: 'Yes.' },
      { itemId: '3', question: 'Mass?', answer: 'no', options: ['yes', 'no'], response: 'It is unclear.' },
      { itemId: '4', question: 'Which side?', answer: 'left', response: 'The left.' },
      { itemId: '5', question: 'Which lobe?', answer: 'right upper lobe', response: 'upper lobe' },
    ]);
    expect(s.correct).toEqual([1, 0, 0, 1, 0]);
    expect(s.accuracy).toBeCloseTo(2 / 5, 12);
    expect(s.closedAccuracy).toBeCloseTo(1 / 3, 12);
    expect(s.unparsed).toBe(1);
    expect(s.yesRatio).toBe(1);
    expect(s.exactMatch).toBeCloseTo(0.5, 12);
    // F1 for "upper lobe" vs "right upper lobe": P = 1, R = 2/3 -> 0.8; mean with 1.0 -> 0.9
    expect(s.tokenF1).toBeCloseTo(0.9, 12);
  });
});

describe('worldModelRun', () => {
  it('one latent-prediction item per target step, lower is better', () => {
    const model = { name: 'J', version: '1', sha256: 'h', runtime: 'ort' as const, provider: 'wasm' };
    const r = worldModelRun([0.5, 0.75], { model, datasetName: 'clip-a', inferMs: 40 });
    expect(r).toMatchObject({ kind: 'latent-prediction', metric: 'L1', higherIsBetter: false, datasetName: 'clip-a', inferMs: 40 });
    expect(r.items).toEqual([
      { itemId: 'clip-a#step-1', imageName: 'clip-a', value: 0.5 },
      { itemId: 'clip-a#step-2', imageName: 'clip-a', value: 0.75 },
    ]);
  });
});

describe('encoderSuite (what the evaluation worker runs)', () => {
  it('equals evaluateEncoder per model and compareEncoders per pair, with progress', () => {
    const embs = [fromRows(fx.A), fromRows(fx.A_int8), fromRows(fx.B)];
    const steps: number[] = [];
    const s = encoderSuite(
      {
        embeddings: embs,
        labels: y,
        ids: fx.files,
        options: opts,
        sameSpace: [
          [true, true, false],
          [true, true, false],
          [false, false, true],
        ],
      },
      (done, total) => steps.push(done / total),
    );
    expect(s.metrics).toEqual(embs.map((e) => evaluateEncoder(e, y, opts)));
    expect(s.pairs.map((p) => [p.a, p.b])).toEqual([
      [0, 1],
      [0, 2],
      [1, 2],
    ]);
    const m = embs.map((emb, i) => ({ emb, metrics: s.metrics[i]! }));
    expect(s.pairs[0]!.c).toEqual(compareEncoders(m[0]!, m[1]!, fx.files, { k: 5, sameSpace: true }));
    expect(s.pairs[1]!.c).toEqual(compareEncoders(m[0]!, m[2]!, fx.files, { k: 5, sameSpace: false }));
    expect(steps.at(-1)).toBe(1);
  });
});
