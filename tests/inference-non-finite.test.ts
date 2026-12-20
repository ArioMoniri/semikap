/**
 * Values that are not numbers (#172) and whole-volume models with more than 256
 * classes (#179).
 *
 * #172: a NaN or infinite value in a model's output used to poison the blended
 * sum of its voxel, and the argmax then picked class 0 (background) with no
 * message; a NaN in the image ended the same way. Now the blend counts those
 * voxels, and the inference worker, which every radiology run goes through
 * (Review's single run, the Batch tool, Evaluate's Run on images, pre-labelling),
 * stops the run with a plain sentence: before the model runs for the image,
 * after it for the output.
 *
 * #179: a whole-volume model that returns more than 256 classes had its labels
 * wrapped into one byte (class 256 stored as 0). It is refused now, with the
 * sliding window's sentence, before any label is written.
 *
 * The volumes are MADE UP and tiny on purpose (pure arithmetic: which voxel a
 * tile covers, which class wins), so every expected count can be checked by hand.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import type { InferenceApi, InferenceInputs } from '../src/workers/inference.worker';
import type { ModelManifest } from '../src/types';
import { slidingWindowInference } from '../src/lib/inference/sliding-window';
import { wholeVolumeArgmax } from '../src/lib/inference/postprocess';
import { countImageNonFinite, countNonFinite, imageForModel, infiniteImageMessage, mostlyNoValueMessage, noValueCasesNote, noValueWarning, nonFiniteOutputMessage } from '../src/lib/inference/non-finite';
import { normalize } from '../src/lib/inference/preprocess';

type Feeds = Record<string, { data: Float32Array; dims: readonly number[] }>;
type Output = { data: Float32Array; dims: number[] };

/**
 * A model that answers class 0 = 1 - x and class 1 = x per voxel, and on the
 * tiles listed in `poison` puts `bad` in class 1 at the patch's first position
 * (or at the position `at` gives for that tile).
 */
function model(poison: number[], bad: number, at: Record<number, number> = {}): Ort.InferenceSession & { calls: number } {
  const s = {
    calls: 0,
    inputNames: ['voxels'],
    outputNames: ['seg'],
    async run(feeds: Feeds): Promise<Record<string, Output>> {
      const { data, dims } = feeds.voxels!;
      const n = data.length;
      const out = new Float32Array(2 * n);
      for (let i = 0; i < n; i++) {
        out[i] = 1 - data[i]!;
        out[n + i] = data[i]!;
      }
      if (poison.includes(s.calls)) out[n + (at[s.calls] ?? 0)] = bad;
      s.calls++;
      return { seg: { data: out, dims: [1, 2, dims[2]!, dims[3]!, dims[4]!] } };
    },
  };
  return s as unknown as Ort.InferenceSession & { calls: number };
}

// Three slices, a two-slice patch, half overlap: tile 0 covers z = 0, 1 and tile 1 z = 1, 2.
const volume = Float32Array.from([0.9, 0.8, 0.2]);
const dims: [number, number, number] = [1, 1, 3];
const opts = { patch: [1, 1, 2] as [number, number, number], overlap: 0.5, blend: 'constant' as const };

describe('the sliding window counts voxels whose output is not a number (#172)', () => {
  it('a finite model: no voxel counted, and the same mask', async () => {
    const r = await slidingWindowInference(model([], 0), volume, dims, opts);
    expect(r.nonFiniteVoxels).toBe(0);
    expect([...r.mask]).toEqual([1, 1, 0]);
  });

  it.each([NaN, Infinity, -Infinity])('%s in one tile of two: the voxel is counted', async (bad) => {
    // Tile 1's first position is z = 1, which tile 0 also covers (and calls foreground).
    const r = await slidingWindowInference(model([1], bad), volume, dims, opts);
    expect(r.nonFiniteVoxels).toBe(1);
    // The other voxels keep their labels.
    expect(r.mask[0]).toBe(1);
    expect(r.mask[2]).toBe(0);
  });

  it.each([NaN, Infinity, -Infinity])('%s in every tile: every poisoned voxel is counted', async (bad) => {
    // Tile 0 poisons z = 0, tile 1 poisons z = 1.
    const r = await slidingWindowInference(model([0, 1], bad), volume, dims, opts);
    expect(r.nonFiniteVoxels).toBe(2);
  });

  it('finite values too large for float32 that overflow the sum are counted too', async () => {
    // z = 1 is tile 0's second position and tile 1's first: it gets 3e38 twice, Infinity in float32.
    const r = await slidingWindowInference(model([0, 1], 3e38, { 0: 1 }), volume, dims, opts);
    expect(r.nonFiniteVoxels).toBe(1);
  });
});

describe('whole-volume argmax', () => {
  it('labels each voxel with its largest class and counts non-finite voxels', () => {
    // 2 classes, 3 voxels: class 1 wins at voxel 0, class 0 at voxel 2, voxel 1 has a NaN.
    const out = wholeVolumeArgmax(Float32Array.from([0, 1, 1, 1, NaN, 0]), 2, [3, 1, 1]);
    expect([...out.mask]).toEqual([1, 0, 0]);
    expect(out.nonFiniteVoxels).toBe(1);
  });

  it('refuses 261 classes with the sliding window sentence (#179)', () => {
    expect(() => wholeVolumeArgmax(new Float32Array(261), 261, [1, 1, 1])).toThrow(
      'The model returns 261 classes; a mask holds at most 256 (labels 0 to 255).'
    );
  });

  it('takes 256 classes (labels 0 to 255)', () => {
    const data = new Float32Array(256);
    data[255] = 1;
    expect([...wholeVolumeArgmax(data, 256, [1, 1, 1]).mask]).toEqual([255]);
  });
});

describe('countNonFinite and the sentences', () => {
  it('counts NaN, +Infinity and -Infinity', () => {
    expect(countNonFinite(Float32Array.from([0, NaN, 1, Infinity, -Infinity, -0, 3e38]))).toBe(3);
    expect(countNonFinite(Float64Array.from([1e308, NaN, -Infinity]))).toBe(2);
  });
  it('counts NaN and +-Infinity apart', () => {
    expect(countImageNonFinite(Float32Array.from([0, NaN, 1, Infinity, -Infinity, NaN]))).toEqual({ nan: 2, infinite: 2 });
    expect(countImageNonFinite(Float32Array.from([0, 1, 3e38]))).toEqual({ nan: 0, infinite: 0 });
  });
  it('reads plainly', () => {
    expect(infiniteImageMessage(1)).toBe('The image has infinite values in 1 voxel, so the model did not run. Check the image file.');
    expect(mostlyNoValueMessage(95, 100)).toBe('95 % of the image (95 voxels) has no value (NaN), so the model did not run. Check the image file.');
    expect(noValueWarning(1)).toBe('1 voxel had no value (NaN) and was treated as background.');
    expect(noValueWarning(1_234_567)).toBe('1,234,567 voxels had no value (NaN) and were treated as background.');
    expect(nonFiniteOutputMessage(12345)).toBe(
      "The model's output gave values that are not finite numbers (NaN or infinite) for 12,345 voxels, so no mask was made: it would not be reliable there."
    );
  });
});

describe('NaN in the image is no value (#218)', () => {
  it('a float image without NaN is given back as it is (the same array)', () => {
    const a = Float32Array.from([1, 2, 3]);
    const r = imageForModel(a);
    expect(r.voxels).toBe(a);
    expect(r.noValueVoxels).toBe(0);
  });
  it('NaN is filled with 0 and marked; the input is not changed', () => {
    const a = Float64Array.from([NaN, 2, NaN, 4]);
    const r = imageForModel(a);
    expect([...r.voxels]).toEqual([0, 2, 0, 4]);
    expect(r.noValueVoxels).toBe(2);
    expect('noValue' in r && [...r.noValue]).toEqual([1, 0, 1, 0]);
    expect(Number.isNaN(a[0])).toBe(true);
  });
  it.each([Infinity, -Infinity])('%s is refused, also next to NaN', (bad) => {
    expect(() => imageForModel(Float32Array.from([NaN, bad, 1]))).toThrow(infiniteImageMessage(1));
  });
  it('more than 90 % NaN is refused; 90 % runs', () => {
    const img = (nan: number) => Float32Array.from({ length: 100 }, (_, i) => (i < nan ? NaN : 1));
    expect(() => imageForModel(img(91))).toThrow(mostlyNoValueMessage(91, 100));
    expect(imageForModel(img(90)).noValueVoxels).toBe(90);
  });
  it('Evaluate says over a comparison which cases had voxels with no value, each case once', () => {
    const r = (caseId: string, noValueVoxels?: number) => ({ case: { caseId }, ...(noValueVoxels ? { noValueVoxels } : {}) });
    expect(noValueCasesNote([r('a'), r('b')])).toBeNull();
    expect(noValueCasesNote([r('a', 10), r('a', 10), r('b', 5), r('c')])).toBe('In 2 cases the image had voxels with no value (NaN): 15 voxels in all, treated as background.');
  });
  it('the volume z-score leaves the voxels that had no value out of its mean and spread', () => {
    // Values 2 and 4 had a value (mean 3, population sd 1); the two 0s were NaN.
    const data = Float32Array.from([0, 2, 0, 4]);
    normalize(data, { type: 'zscore_volume' }, Uint8Array.from([0, 1, 0, 1]));
    expect([...data]).toEqual([-3, -1, -3, 1]);
    // Without the mark, as before: every voxel (mean 1.5).
    const all = Float32Array.from([0, 2, 0, 4]);
    normalize(all, { type: 'zscore_volume' });
    expect(all[1]).toBeCloseTo(0.5 / Math.sqrt(2.75), 6);
  });
});

// ---- The inference worker, with a stand-in session ----

const state: { output: (n: number, dims: readonly number[]) => Output; created: number; echo: boolean } = {
  output: () => ({ data: new Float32Array(), dims: [] }),
  created: 0,
  // Answer class 0 = 1 - x and class 1 = x from the patch itself.
  echo: false,
};
const exposed: { api: InferenceApi | null } = { api: null };

vi.mock('comlink', () => ({
  expose: (api: InferenceApi) => {
    exposed.api = api;
  },
  proxy: <T>(x: T) => x,
}));
vi.mock('../src/lib/inference/ort-runtime', () => ({
  ort: {
    Tensor: class {
      constructor(
        public type: string,
        public data: Float32Array,
        public dims: number[]
      ) {}
    },
  },
}));
vi.mock('../src/lib/inference/ort', () => ({
  createSession: async () => {
    state.created++;
    return {
      provider: 'wasm',
      attempted: ['wasm'],
      session: {
        inputNames: ['voxels'],
        outputNames: ['seg'],
        async run(feeds: Feeds) {
          const { data, dims } = feeds.voxels!;
          if (state.echo) {
            const out = new Float32Array(2 * data.length);
            data.forEach((x, i) => {
              out[i] = 1 - x;
              out[data.length + i] = x;
            });
            return { seg: { data: out, dims: [1, 2, dims[2]!, dims[3]!, dims[4]!] } };
          }
          return { seg: state.output(data.length, dims) };
        },
      },
    };
  },
}));

const manifest = (inference: ModelManifest['inference']): ModelManifest =>
  ({
    name: 'Test',
    version: '1',
    license: 'CC0-1.0',
    modality: 'Other',
    spacing: [1, 1, 1],
    orientation: 'native',
    normalization: { type: 'none' },
    inference,
    output: { type: 'segmentation', labels: { 0: 'background', 1: 'bright' } },
  }) as ModelManifest;

const run = (voxels: Float32Array | Float64Array, inference: ModelManifest['inference'], over: Partial<InferenceInputs> = {}) =>
  exposed.api!.run(
    {
      voxels: voxels as InferenceInputs['voxels'],
      dims: [1, 1, voxels.length] as [number, number, number],
      spacing: [1, 1, 1],
      origin: [0, 0, 0],
      modelBytes: new Uint8Array(4) as InferenceInputs['modelBytes'],
      manifest: manifest(inference),
      ...over,
    },
    () => {}
  );

/** Two ensemble members (tiny made-up bytes) and a manifest that lists their SHA-256. */
const members = [Uint8Array.from([1, 2, 3]), Uint8Array.from([4, 5, 6])] as InferenceInputs['modelBytes'][];
const ensembleInputs = async (tta: 'mirror' | 'none', aggregation: 'logit-mean' | 'softmax-mean'): Promise<Partial<InferenceInputs>> => {
  const hex = async (b: Uint8Array) => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');
  return {
    modelBytes: members[0]!,
    memberBytes: members,
    manifest: {
      ...manifest({ type: 'sliding_window', patch: [1, 1, 2], overlap: 0.5 } as ModelManifest['inference']),
      ensemble: { members: await Promise.all(members.map(async (b, i) => ({ id: `fold${i}`, sha256: await hex(b) }))), aggregation, tta },
    } as ModelManifest,
  };
};

/** C classes on the patch's grid; class `win` is 1 everywhere, the rest 0, and `bad` at class 1, voxel 0 when given. */
const classes = (C: number, win: number, bad?: number) => (n: number, d: readonly number[]) => {
  const data = new Float32Array(C * n);
  data.fill(1, win * n, (win + 1) * n);
  if (bad !== undefined) data[n] = bad;
  return { data, dims: [1, C, d[2]!, d[3]!, d[4]!] };
};

describe('the inference worker', () => {
  beforeAll(async () => {
    await import('../src/workers/inference.worker');
  });
  beforeEach(() => {
    state.created = 0;
  });

  const whole = { type: 'whole' } as ModelManifest['inference'];
  const window = { type: 'sliding_window', patch: [1, 1, 2], overlap: 0.5 } as ModelManifest['inference'];

  it('refuses a whole-volume model with 261 classes before any mask is written (#179)', async () => {
    state.output = classes(261, 257);
    await expect(run(Float32Array.from([0.1, 0.2, 0.3]), whole)).rejects.toThrow(
      'The model returns 261 classes; a mask holds at most 256 (labels 0 to 255).'
    );
  });

  it('runs a whole-volume model with 2 classes as before', async () => {
    state.output = classes(2, 1);
    const r = await run(Float32Array.from([0.1, 0.2, 0.3]), whole);
    expect([...r.mask]).toEqual([1, 1, 1]);
  });

  it.each([
    ['logit-mean', 'mirror'],
    ['logit-mean', 'none'],
    ['softmax-mean', 'mirror'],
  ] as const)('stops when an ensemble member returns NaN (%s, TTA %s)', async (aggregation, tta) => {
    state.output = classes(2, 1, NaN);
    await expect(run(Float32Array.from([0.1, 0.2, 0.3]), { type: 'sliding_window', patch: [1, 1, 2], overlap: 0.5 } as ModelManifest['inference'], await ensembleInputs(tta, aggregation))).rejects.toThrow(
      /^The model's output gave values that are not finite numbers \(NaN or infinite\) for \d+ voxels?, so no mask was made/
    );
    expect(state.created).toBe(2);
  });

  it('runs the same ensemble when every member is finite', async () => {
    state.output = classes(2, 1);
    const r = await run(Float32Array.from([0.1, 0.2, 0.3]), { type: 'sliding_window', patch: [1, 1, 2], overlap: 0.5 } as ModelManifest['inference'], await ensembleInputs('mirror', 'logit-mean'));
    expect([...r.mask]).toEqual([1, 1, 1]);
  });

  it.each([
    ['float32', Float32Array],
    ['float64', Float64Array],
  ] as const)('runs a %s image with NaN, fills it with 0 and says how many voxels (#218)', async (_name, T) => {
    // Class 1 is the input, class 0 its complement: the filled voxel (0) is background.
    state.output = (n, d) => ({ data: new Float32Array(2 * n), dims: [1, 2, d[2]!, d[3]!, d[4]!] });
    state.echo = true;
    try {
      const r = await run(T.from([0.9, NaN, 0.8]), window);
      expect([...r.mask]).toEqual([1, 0, 1]);
      expect(r.noValueVoxels).toBe(1);
      expect(state.created).toBe(1);
    } finally {
      state.echo = false;
    }
  });

  it('a finite image: no count on the result', async () => {
    state.output = classes(2, 1);
    const r = await run(Float32Array.from([0.1, 0.2, 0.3]), window);
    expect('noValueVoxels' in r).toBe(false);
  });

  it.each([Infinity, -Infinity])('stops before the model runs when the image has %s', async (bad) => {
    state.output = classes(2, 1);
    await expect(run(Float32Array.from([0.1, bad, 0.3]), window)).rejects.toThrow(infiniteImageMessage(1));
    expect(state.created).toBe(0);
  });

  it('stops before the model runs when more than 90 % of the image is NaN', async () => {
    state.output = classes(2, 1);
    const img = Float32Array.from({ length: 20 }, (_, i) => (i < 19 ? NaN : 1));
    await expect(run(img, window)).rejects.toThrow(mostlyNoValueMessage(19, 20));
    expect(state.created).toBe(0);
  });

  it.each([
    ['whole volume', whole],
    ['sliding window', window],
  ] as const)('stops with a plain sentence when a %s model returns NaN', async (_name, inference) => {
    state.output = classes(2, 1, NaN);
    await expect(run(Float32Array.from([0.1, 0.2, 0.3]), inference)).rejects.toThrow(/^The model's output gave values that are not finite numbers \(NaN or infinite\) for \d+ voxels?, so no mask was made/);
  });
});
