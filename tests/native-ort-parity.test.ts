/**
 * Native ONNX Runtime against onnxruntime-web (WASM) on real images (issue #192, slice S4).
 *
 * Both backends go through the same code path as the inference worker: orient, resample and
 * normalise per the manifest, then src/lib/inference/sliding-window.ts. The only difference
 * is the session:
 *   - WASM: onnxruntime-web's InferenceSession, as the browser and the PWA run it;
 *   - native: createNativeSession (src/lib/inference/native-backend.ts), whose tiles go to
 *     the desktop app's Rust code (src-tauri/src/native_ort.rs: create_session, run_session,
 *     release_session, the same functions the ort_* commands call, the same wire format).
 *     In the app the bytes travel worker → BroadcastChannel → main window → Tauri IPC; here
 *     they travel over the stdin and stdout of src-tauri/examples/ort_stdio.rs, which links
 *     the same native_ort module with the same ONNX Runtime build.
 *
 * Images: examples/real/chest_ct.nii.gz (a real chest CT, 256 × 196 × 41, IDC, CC BY 4.0)
 * and examples/CT_AVM.nii.gz (a real head and neck CT angiogram, 256 × 242 × 154). Models:
 * the three shipped examples with their own manifests, tests/fixtures/onnx/box3_mean.onnx (a
 * 3 × 3 × 3 mean) and tests/fixtures/onnx/conv3_asym.onnx (a 3 × 3 × 3 convolution with
 * non-symmetric weights and a bias): real float kernels, where native and WASM could differ.
 *
 * The test asks for the masks to be identical, voxel for voxel, and the blended class scores
 * to agree within MAX_SCORE_DIFF (measured: exactly equal). It reports the number of voxels
 * that differ and the largest score difference, and would allow a voxel to differ only where
 * its two best classes are within that difference of each other (a borderline voxel).
 *
 * Needs the harness built: cargo build --release --example ort_stdio (in src-tauri, with the
 * release features: --no-default-features --features custom-protocol,ort-static). It is found
 * at $TAMIAS_ORT_HARNESS, or src-tauri/target/release/examples/ort_stdio. With
 * TAMIAS_ORT_HARNESS set and the file missing the test fails rather than skips (CI sets it).
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { parseManifest } from '../src/lib/inference/manifest';
import { createNativeSession, decodeTensor, type NativeTransport, type NativeOp } from '../src/lib/inference/native-backend';
import { modelInput } from '../src/lib/inference/orientation';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import {
  manifestWindowOptions,
  preloadedMembers,
  slidingWindowEnsembleInference,
  slidingWindowEnsembleScores,
  slidingWindowInference,
  slidingWindowScores,
} from '../src/lib/inference/sliding-window';
import { readNifti, type ScalarVolume } from '../src/lib/ohif/volume-readers';

const HARNESS = process.env.TAMIAS_ORT_HARNESS ?? 'src-tauri/target/release/examples/ort_stdio';
const required = !!process.env.TAMIAS_ORT_HARNESS;
const have = existsSync(HARNESS);
if (required && !have) throw new Error(`TAMIAS_ORT_HARNESS=${HARNESS} does not exist`);
const note = have ? '' : ` [SKIPPED: build ${HARNESS} first, see the top of this file]`;

const CHEST = 'examples/real/chest_ct.nii.gz';
const HEAD_NECK = 'examples/CT_AVM.nii.gz';
const BOX3 = 'tests/fixtures/onnx/box3_mean.onnx';
const CONV3 = 'tests/fixtures/onnx/conv3_asym.onnx';
/** Three "folds" with fixed random, non-symmetric kernels (tests/fixtures/onnx/make_ensemble_fixtures.py; issue #192, S8). */
const FOLDS = [0, 1, 2].map((i) => `tests/fixtures/onnx/ens_fold${i}.onnx`);
/** Largest blended class-score difference allowed between native and WASM. Measured: exactly 0. */
const MAX_SCORE_DIFF = 1e-6;

type RawManifest = Record<string, unknown>;
const readJson = (f: string) => JSON.parse(readFileSync(f, 'utf8')) as RawManifest;
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/** The Rust harness: [u32 header length][header JSON][u32 body length][body] in, [u8 status][u32 length][payload] out. */
class Harness implements NativeTransport {
  private child: ChildProcessWithoutNullStreams;
  private buf = Buffer.alloc(0);
  private waiting: Array<(status: number, payload: Buffer) => void> = [];
  readonly stderr: string[] = [];

  constructor(path: string) {
    // The CPU provider: this test asks for bit-identical results, which a GPU provider need not give.
    // GPU providers are held to the owner's tolerances in tests/backend-parity.test.ts (issue #40).
    this.child = spawn(path, [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, TAMIAS_NATIVE_EP: 'cpu' } });
    this.child.stderr.on('data', (d: Buffer) => this.stderr.push(d.toString()));
    this.child.stdout.on('data', (d: Buffer) => {
      this.buf = Buffer.concat([this.buf, d]);
      while (this.buf.length >= 5) {
        const len = this.buf.readUInt32LE(1);
        if (this.buf.length < 5 + len) break;
        const status = this.buf[0]!;
        const payload = Buffer.from(this.buf.subarray(5, 5 + len));
        this.buf = this.buf.subarray(5 + len);
        this.waiting.shift()?.(status, payload);
      }
    });
  }

  private send(header: object, body: Uint8Array = new Uint8Array(0)): Promise<Buffer> {
    const h = Buffer.from(JSON.stringify(header));
    const frame = Buffer.alloc(8 + h.length + body.byteLength);
    frame.writeUInt32LE(h.length, 0);
    h.copy(frame, 4);
    frame.writeUInt32LE(body.byteLength, 4 + h.length);
    Buffer.from(body.buffer, body.byteOffset, body.byteLength).copy(frame, 8 + h.length);
    return new Promise((resolve, reject) => {
      this.waiting.push((status, payload) => (status === 0 ? resolve(payload) : reject(new Error(payload.toString()))));
      this.child.stdin.write(frame);
    });
  }

  async call<T>(op: NativeOp): Promise<T> {
    switch (op.op) {
      case 'available':
        return JSON.parse((await this.send({ op: 'available' })).toString()) as T;
      case 'create':
        return JSON.parse((await this.send({ op: 'create' }, op.model)).toString()) as T;
      case 'run': {
        const bytes = new Uint8Array(op.data.buffer, op.data.byteOffset, op.data.byteLength);
        const out = await this.send({ op: 'run', id: op.id, input: op.input, dims: op.dims }, bytes);
        const ab = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer;
        return decodeTensor(ab) as T;
      }
      case 'release':
        await this.send({ op: 'release', id: op.id });
        return undefined as T;
    }
  }

  /** Sessions still open in the Rust process. */
  async open(): Promise<number> {
    return (JSON.parse((await this.send({ op: 'sessions' })).toString()) as { open: number }).open;
  }

  close(): void {
    this.child.stdin.end();
  }
}

let wasmReady: Promise<typeof Ort> | null = null;
function wasmOrt(): Promise<typeof Ort> {
  wasmReady ??= (async () => {
    const { ort } = await import('../src/lib/inference/ort-runtime');
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
    return ort;
  })();
  return wasmReady;
}

interface Backend {
  mask: Uint8Array;
  sums: Float32Array;
  weights: Float32Array;
  numClasses: number;
}

interface Comparison {
  voxels: number;
  marked: number;
  differ: number;
  maxScoreDiff: number;
  /** Differing voxels whose two best WASM classes are further apart than the largest score difference. */
  notBorderline: number;
}

function compare(wasm: Backend, native: Backend): Comparison {
  const n = wasm.mask.length;
  const C = wasm.numClasses;
  let differ = 0;
  let marked = 0;
  let maxScoreDiff = 0;
  for (let i = 0; i < n; i++) {
    const ww = wasm.weights[i]!;
    const wn = native.weights[i]!;
    for (let c = 0; c < C; c++) {
      const a = ww > 0 ? wasm.sums[c * n + i]! / ww : 0;
      const b = wn > 0 ? native.sums[c * n + i]! / wn : 0;
      const d = Math.abs(a - b);
      if (d > maxScoreDiff) maxScoreDiff = d;
    }
  }
  let notBorderline = 0;
  for (let i = 0; i < n; i++) {
    if (wasm.mask[i] !== 0) marked++;
    if (wasm.mask[i] === native.mask[i]) continue;
    differ++;
    const w = wasm.weights[i]!;
    const scores = Array.from({ length: C }, (_, c) => wasm.sums[c * n + i]! / w).sort((x, y) => y - x);
    if (scores[0]! - scores[1]! > 2 * maxScoreDiff) notBorderline++;
  }
  return { voxels: n, marked, differ, maxScoreDiff, notBorderline };
}

const results: Array<{ image: string; model: string } & Comparison> = [];
let harness: Harness | null = null;

afterAll(() => {
  harness?.close();
  if (results.length) {
    console.info('[native-ort-parity] image | model | voxels | marked (WASM) | voxels that differ | largest class-score difference');
    for (const r of results) {
      console.info(`[native-ort-parity] ${r.image} | ${r.model} | ${r.voxels} | ${r.marked} | ${r.differ} | ${r.maxScoreDiff}`);
    }
  }
});

async function runBoth(vol: ScalarVolume, onnxFile: string, raw: RawManifest): Promise<Comparison> {
  harness ??= new Harness(HARNESS);
  const bytes = new Uint8Array(readFileSync(onnxFile));
  const manifest = parseManifest({ ...raw, sha256: sha256(bytes) });
  if (manifest.inference.type !== 'sliding_window') throw new Error('expected a sliding-window manifest');
  const input = modelInput(vol, manifest.orientation ?? 'native');
  const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
  const opts = manifestWindowOptions(manifest.inference);

  const ort = await wasmOrt();
  const wasmSession = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  let wasm: Backend;
  try {
    const { mask, numClasses } = await slidingWindowInference(wasmSession, pre.data, pre.dims, opts);
    const { sums, weights } = await slidingWindowScores(wasmSession, pre.data, pre.dims, opts);
    wasm = { mask, sums, weights, numClasses };
  } finally {
    await wasmSession.release();
  }

  // Forced past the origin check: this is Node, standing in for the desktop app's worker.
  const native = await createNativeSession(bytes, { transport: harness, force: true });
  expect(native, 'the native runtime must load in the harness').not.toBeNull();
  let nat: Backend;
  try {
    const s = native as unknown as Ort.InferenceSession;
    const { mask, numClasses } = await slidingWindowInference(s, pre.data, pre.dims, opts);
    const { sums, weights } = await slidingWindowScores(s, pre.data, pre.dims, opts);
    nat = { mask, sums, weights, numClasses };
  } finally {
    await native!.release();
  }
  // Released after the run, as the worker does: nothing left in the Rust process.
  expect(await harness.open()).toBe(0);
  expect(nat.numClasses).toBe(wasm.numClasses);
  expect(Buffer.from(nat.weights.buffer).equals(Buffer.from(wasm.weights.buffer))).toBe(true);
  return compare(wasm, nat);
}

const CASES = [
  { image: CHEST, model: 'threshold_seg' },
  { image: CHEST, model: 'avm_vessel_bandpass' },
  { image: CHEST, model: 'liver_vessel_band' },
  { image: HEAD_NECK, model: 'threshold_seg' },
  { image: HEAD_NECK, model: 'avm_vessel_bandpass' },
  { image: HEAD_NECK, model: 'liver_vessel_band' },
];

describe.skipIf(!have)(`native ONNX Runtime and WASM give the same masks on real images${note}`, () => {
  it('the harness loads the native runtime', async () => {
    harness ??= new Harness(HARNESS);
    const info = await harness.call<{ available: boolean; threads: number; info: string | null; error: string | null }>({ op: 'available' });
    expect(info.error).toBeNull();
    expect(info.available).toBe(true);
    expect(info.threads).toBeGreaterThan(0);
  }, 60_000);

  it.each(CASES)('$image with examples/$model and its manifest', async ({ image, model }) => {
    const r = await runBoth(await readNifti(new Uint8Array(readFileSync(image))), `examples/${model}.onnx`, readJson(`examples/${model}.json`));
    results.push({ image, model, ...r });
    expect(r.marked).toBeGreaterThan(0);
    expect(r.notBorderline).toBe(0);
    expect(r.differ).toBe(0);
    // The scores too, not only the masks: a clean run is bit-identical (0).
    expect(r.maxScoreDiff).toBeLessThanOrEqual(MAX_SCORE_DIFF);
  }, 600_000);

  it('the chest CT with a 3 × 3 × 3 convolution of fixed, non-symmetric weights and a bias, on its own grid', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync(CHEST)));
    const raw = readJson('examples/threshold_seg.json');
    const r = await runBoth(vol, CONV3, {
      ...raw,
      name: 'Conv-Asym-Test',
      spacing: modelInput(vol, 'native').spacing,
      normalization: { type: 'window', level: 150, width: 100 },
    });
    results.push({ image: CHEST, model: 'conv3_asym', ...r });
    expect(r.marked).toBeGreaterThan(0);
    expect(r.notBorderline).toBe(0);
    expect(r.differ).toBe(0);
    expect(r.maxScoreDiff).toBeLessThanOrEqual(MAX_SCORE_DIFF);
  }, 600_000);

  it('the chest CT with a 3 × 3 × 3 mean model (a convolution), on its own grid', async () => {
    const vol = await readNifti(new Uint8Array(readFileSync(CHEST)));
    const raw = readJson('examples/threshold_seg.json');
    const r = await runBoth(vol, BOX3, {
      ...raw,
      name: 'Box-Mean-Test',
      spacing: modelInput(vol, 'native').spacing,
      normalization: { type: 'window', level: 150, width: 100 },
    });
    results.push({ image: CHEST, model: 'box3_mean', ...r });
    expect(r.marked).toBeGreaterThan(0);
    expect(r.notBorderline).toBe(0);
    expect(r.differ).toBe(0);
    // The scores too, not only the masks: a clean run is bit-identical (0).
    expect(r.maxScoreDiff).toBeLessThanOrEqual(MAX_SCORE_DIFF);
  }, 600_000);
  it('a 3-fold ensemble with mirror TTA (logit-mean) on a crop of the chest CT: native members as WASM members', async () => {
    harness ??= new Harness(HARNESS);
    const vol = await readNifti(new Uint8Array(readFileSync(CHEST)));
    // 40 × 32 × 16 voxels from (96, 80, 10), stored values / 1000: as sliding-window.ensemble-parity.test.ts.
    const [X, Y] = vol.dims;
    const dims: [number, number, number] = [40, 32, 16];
    const data = new Float32Array(dims[0] * dims[1] * dims[2]);
    for (let z = 0; z < dims[2]; z++)
      for (let y = 0; y < dims[1]; y++)
        for (let x = 0; x < dims[0]; x++) data[x + dims[0] * (y + dims[1] * z)] = vol.voxels[96 + x + X * (80 + y + Y * (10 + z))]! / 1000;
    const opts = { patch: [16, 16, 8] as [number, number, number], overlap: 0.5, aggregation: 'logit-mean', tta: 'mirror' } as const;
    const files = FOLDS.map((f) => new Uint8Array(readFileSync(f)));

    const ort = await wasmOrt();
    const wasmSessions = await Promise.all(files.map((b) => ort.InferenceSession.create(b, { executionProviders: ['wasm'] })));
    let wasm: Backend;
    try {
      const { mask, numClasses } = await slidingWindowEnsembleInference(preloadedMembers(wasmSessions), data, dims, opts);
      const { sums, weights } = await slidingWindowEnsembleScores(preloadedMembers(wasmSessions), data, dims, opts);
      wasm = { mask, sums, weights, numClasses };
    } finally {
      for (const s of wasmSessions) await s.release();
    }

    const natives = [];
    for (const b of files) natives.push(await createNativeSession(b, { transport: harness, force: true }));
    expect(natives.every((n) => n !== null)).toBe(true);
    let nat: Backend;
    try {
      const sessions = natives as unknown as Ort.InferenceSession[];
      const { mask, numClasses } = await slidingWindowEnsembleInference(preloadedMembers(sessions), data, dims, opts);
      const { sums, weights } = await slidingWindowEnsembleScores(preloadedMembers(sessions), data, dims, opts);
      nat = { mask, sums, weights, numClasses };
    } finally {
      for (const n of natives) await n!.release();
    }
    expect(await harness.open()).toBe(0);
    const r = compare(wasm, nat);
    results.push({ image: CHEST, model: 'ens_fold0..2 (mirror TTA)', ...r });
    expect(r.marked).toBeGreaterThan(0);
    expect(r.notBorderline).toBe(0);
    expect(r.differ).toBe(0);
    expect(r.maxScoreDiff).toBeLessThanOrEqual(MAX_SCORE_DIFF);
  }, 600_000);
});
