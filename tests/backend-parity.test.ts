/**
 * The desktop app's native runtime against WASM on every bundled example model and the repo's
 * real images (issue #40; cases and tolerances in tests/parity/cases.ts: masks Dice ≥ 0.99,
 * embeddings cosine ≥ 0.999, against onnxruntime-web on the CPU).
 *
 * Twice: with the native runtime held to its CPU provider (TAMIAS_NATIVE_EP=cpu), and with the
 * provider it picks on this machine (CoreML on macOS, DirectML on Windows, WebGPU on Linux
 * x86_64 releases, else the CPU). Each run prints the provider the sessions got and how much of
 * each graph it took; on a CI runner without a graphics card the GPU run is either a software
 * device (Linux: Mesa's llvmpipe through Vulkan, when installed) or the CPU with the reason.
 *
 * Needs the harness built (see tests/native-ort-parity.test.ts): $TAMIAS_ORT_HARNESS, or
 * src-tauri/target/release/examples/ort_stdio.
 */
import { existsSync, readFileSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import type { ort as Ort } from '../src/lib/inference/ort-runtime';
import type { NativeEpReport } from '../src/lib/inference/backend-plan';
import { createNativeSession } from '../src/lib/inference/native-backend';
import { dice, measureOutput, parityCases, type ParityCase } from './parity/cases';
import { parseManifest } from '../src/lib/inference/manifest';
import { modelInput } from '../src/lib/inference/orientation';
import { preparePreprocessing } from '../src/lib/inference/preprocess';
import { manifestWindowOptions, slidingWindowInference } from '../src/lib/inference/sliding-window';
import { readNifti } from '../src/lib/ohif/volume-readers';
import { createHash } from 'node:crypto';
import { Harness } from './parity/harness';

const HARNESS = process.env.TAMIAS_ORT_HARNESS ?? 'src-tauri/target/release/examples/ort_stdio';
const required = !!process.env.TAMIAS_ORT_HARNESS;
const have = existsSync(HARNESS);
if (required && !have) throw new Error(`TAMIAS_ORT_HARNESS=${HARNESS} does not exist`);
const note = have ? '' : ` [SKIPPED: build ${HARNESS} first]`;

type Out = Record<string, { data: Float32Array; dims: number[] }>;
const toOut = (res: Record<string, { data: unknown; dims: readonly number[] }>, names: string[]): Out =>
  Object.fromEntries(names.map((n) => [n, { data: Float32Array.from(res[n]!.data as ArrayLike<number>, Number), dims: [...res[n]!.dims] }]));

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

function feedsOf(ort: typeof Ort, c: ParityCase, ref: Map<string, Out>) {
  const feeds: Record<string, Ort.Tensor> = {};
  for (const t of c.inputs) feeds[t.name] = new ort.Tensor(t.type, t.data, t.dims);
  for (const f of c.from ?? []) {
    const r = ref.get(f.case)![f.output]!;
    feeds[f.as] = new ort.Tensor('float32', r.data, r.dims);
  }
  return feeds;
}

const rows: string[] = [];
const harnesses: Harness[] = [];
afterAll(() => {
  for (const h of harnesses) h.close();
  process.stdout.write('[backend-parity] mode | case | kind | provider | graph placement | output | metric | value vs WASM | met\n');
  for (const r of rows) process.stdout.write(`[backend-parity] ${r}\n`);
});

describe.skipIf(!have)(`native runtime against WASM on every example model${note}`, async () => {
  const cases = have ? await parityCases() : [];
  const reference = new Map<string, Out>();

  it('WASM reference', async () => {
    const ort = await wasmOrt();
    for (const c of cases) {
      const s = await ort.InferenceSession.create(readFileSync(c.model), { executionProviders: ['wasm'] });
      reference.set(c.id, toOut(await s.run(feedsOf(ort, c, reference)), Object.keys(c.measure)));
      await s.release();
    }
    expect(reference.size).toBe(cases.length);
  }, 300_000);

  for (const mode of ['cpu', 'planned'] as const) {
    it(`native runtime, ${mode === 'cpu' ? 'CPU provider' : 'the provider it picks here'}`, async () => {
      const ort = await wasmOrt();
      const h = new Harness(HARNESS, mode === 'cpu' ? 'cpu' : undefined);
      harnesses.push(h);
      for (const c of cases) {
        const s = await createNativeSession(new Uint8Array(readFileSync(c.model)), { transport: h, force: true });
        expect(s, 'the native runtime loads in the harness').not.toBeNull();
        const ep = s!.ep as NativeEpReport;
        if (mode === 'cpu') expect(ep.provider).toBe('cpu');
        const res = toOut(await s!.run(feedsOf(ort, c, reference)), Object.keys(c.measure));
        await s!.release();
        const placement = (s!.ep?.placement?.nodes ?? []).map(([k, n]) => `${k} ${n}`).join(', ') || '-';
        const why = s!.ep?.fallbacks.map((f) => `${f.provider}: ${f.reason}${f.detail ? ` [${f.detail}]` : ""}`).join('; ');
        for (const [name, m] of Object.entries(c.measure)) {
          const r = measureOutput(m, reference.get(c.id)![name]!, res[name]!);
          rows.push(`${mode} | ${c.id} | ${c.kind} | ${s!.ep?.label}${why ? ` (${why})` : ''} | ${placement} | ${name} | ${r.metric} | ${r.value.toFixed(6)} | ${r.ok}`);
          expect(r.ok, `${mode} ${c.id} ${name}: ${r.metric} ${r.value}`).toBe(true);
        }
      }
      expect(await h.open()).toBe(0);
    }, 300_000);
  }

  // The whole sliding window on a whole real CT, as the app runs it: the mask the GPU provider
  // gives against WASM's (a 3 x 3 x 3 mean is a real float convolution; borderline voxels may flip).
  it.each([
    ['threshold_seg', 'examples/threshold_seg.onnx', {}],
    ['box3_mean', 'tests/fixtures/onnx/box3_mean.onnx', { name: 'Box-Mean-Test', normalization: { type: 'window', level: 150, width: 100 } }],
  ] as const)('the chest CT, whole volume, %s: the planned provider against WASM', async (name, file, over) => {
    const ort = await wasmOrt();
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const bytes = new Uint8Array(readFileSync(file));
    const raw = JSON.parse(readFileSync('examples/threshold_seg.json', 'utf8')) as Record<string, unknown>;
    const manifest = parseManifest({
      ...raw,
      ...over,
      ...(name === 'box3_mean' ? { spacing: modelInput(vol, 'native').spacing } : {}),
      sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    if (manifest.inference.type !== 'sliding_window') throw new Error('sliding window expected');
    const input = modelInput(vol, manifest.orientation ?? 'native');
    const pre = preparePreprocessing(input.voxels, input.dims, input.spacing, manifest);
    const opts = manifestWindowOptions(manifest.inference);
    const ws = await ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
    const ref = await slidingWindowInference(ws, pre.data, pre.dims, opts);
    await ws.release();
    const h = new Harness(HARNESS);
    harnesses.push(h);
    const s = (await createNativeSession(bytes, { transport: h, force: true }))!;
    const got = await slidingWindowInference(s as unknown as Ort.InferenceSession, pre.data, pre.dims, opts);
    const label = s.ep?.label;
    await s.release();
    let differ = 0;
    for (let i = 0; i < ref.mask.length; i++) if (ref.mask[i] !== got.mask[i]) differ++;
    const d = dice(ref.mask, got.mask);
    rows.push(`planned | chest CT whole volume ${name} | segmentation | ${label} | - | mask | dice | ${d.toFixed(6)} (${differ} of ${ref.mask.length} voxels differ) | ${d >= 0.99}`);
    expect(d).toBeGreaterThanOrEqual(0.99);
  }, 600_000);
});
