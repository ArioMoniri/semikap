/**
 * The stand-in SAM pair (examples/sam-stub/, scripts/build_sam_stub_onnx.py,
 * #127 item 1) in the app's own SAM worker, on the app's ONNX Runtime (WASM):
 * a slice of the real chest CT is encoded, then decoded with an include
 * point, an exclude point and a box. The worker's input checks, its feeds by
 * name and its mask read-back take the stub as they take the SAM 2.1 export,
 * and the masks are the ones the stub's rule gives, worked out here by hand
 * in slice pixels.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { SamApi } from '../src/workers/sam.worker';
import type { SamManifest, SamPrompt } from '../src/lib/sam/types';
import type * as OrtModule from '../src/lib/inference/ort';

const exposed: { api: SamApi | null } = { api: null };
vi.mock('comlink', () => ({
  expose: (api: SamApi) => void (exposed.api = api),
  proxy: <T>(x: T) => x,
}));
// The runtime is set up by worker() below (Node has no `self` for the app's own set-up).
vi.mock('../src/lib/inference/ort', async (importOriginal) => ({ ...(await importOriginal<typeof OrtModule>()), configureOrt: () => undefined }));

const DIR = 'examples/sam-stub';
/** The stub's disc radius, in the 1024 x 1024 input space. */
const RADIUS = 96;

/** The app's SAM worker module, on the app's ONNX Runtime with its binary handed over (Node cannot fetch it), one thread. */
async function worker(): Promise<SamApi> {
  const { ort } = await import('../src/lib/inference/ort-runtime');
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = new Uint8Array(readFileSync('node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm'));
  await import('../src/workers/sam.worker');
  return exposed.api!;
}

/** The stub's mask in slice pixels: 256 x 256 cells (centres at (c + 0.5) * 4) up-sampled on pixel centres. */
function expected(width: number, height: number, inside: (x: number, y: number) => boolean): Uint8Array {
  const out = new Uint8Array(width * height);
  // Bilinear up-sampling of +-10 logits keeps the sign of the nearest cells; pixels on a cell edge are left to the test's tolerance.
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const mx = ((x + 0.5) * 1024) / width;
      const my = ((y + 0.5) * 1024) / height;
      out[y * width + x] = inside(mx, my) ? 1 : 0;
    }
  }
  return out;
}

const differ = (a: Uint8Array, b: Uint8Array) => a.reduce((n, v, i) => n + (v !== b[i] ? 1 : 0), 0);
const count = (a: Uint8Array) => a.reduce((n, v) => n + v, 0);

describe('the SAM test stub in the app SAM worker, on the real chest CT', () => {
  it('loads, encodes a slice and draws a disc, a disc less an exclude disc, and a filled box', { timeout: 60_000 }, async () => {
    const api = await worker();
    const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8')) as SamManifest;
    const encoderBytes = new Uint8Array(readFileSync(`${DIR}/encoder.onnx`));
    const decoderBytes = new Uint8Array(readFileSync(`${DIR}/decoder.onnx`));
    const { readNifti } = await import('../src/lib/ohif/volume-readers');
    const { extractPlane } = await import('../src/lib/ohif/planes');
    const vol = await readNifti(new Uint8Array(readFileSync('examples/real/chest_ct.nii.gz')));
    const slice = extractPlane(vol, { axis: 2, index: 20 });
    expect([slice.width, slice.height]).toEqual([256, 196]);

    const enc = await api.encode({ kind: 'encode', manifest, encoderBytes, pixels: slice.pixels, inputMode: 'gray', width: slice.width, height: slice.height });
    expect(enc.provider).toBe('wasm');
    expect(enc.embedding.byteLength).toBeGreaterThan(4 * (32 * 256 * 256 + 64 * 128 * 128 + 256 * 64 * 64));

    const decode = (prompts: SamPrompt[]) =>
      api.decode({ kind: 'decode', manifest, decoderBytes, embedding: enc.embedding, prompts, width: slice.width, height: slice.height });
    const sx = 1024 / slice.width;
    const sy = 1024 / slice.height;
    const near = (px: number, py: number) => (x: number, y: number) => (x - px * sx) ** 2 + (y - py * sy) ** 2 < RADIUS ** 2;

    // An include point: a disc around it.
    const inc: SamPrompt = { kind: 'point', xy: [128, 98], label: 1 };
    const a = await decode([inc]);
    expect([a.width, a.height]).toEqual([256, 196]);
    expect(a.score).toBeCloseTo(0.9, 5);
    const wantA = expected(256, 196, near(128, 98));
    expect(a.mask[98 * 256 + 128]).toBe(1);
    expect(differ(a.mask, wantA)).toBeLessThan(0.05 * count(wantA));
    // About pi * (96 / 4) * (96 / 5.22) pixels.
    expect(count(a.mask)).toBeGreaterThan(1250);
    expect(count(a.mask)).toBeLessThan(1530);

    // With an exclude point beside it: the disc less the exclude disc.
    const exc: SamPrompt = { kind: 'point', xy: [148, 98], label: 0 };
    const b = await decode([inc, exc]);
    const wantB = expected(256, 196, (x, y) => near(128, 98)(x, y) && !near(148, 98)(x, y));
    expect(b.mask[98 * 256 + 148]).toBe(0);
    expect(b.mask[98 * 256 + 110]).toBe(1);
    expect(count(b.mask)).toBeLessThan(count(a.mask));
    expect(differ(b.mask, wantB)).toBeLessThan(0.05 * count(wantB) + 40);

    // A box: filled from corner to corner, edges included.
    const box: SamPrompt = { kind: 'box', xyxy: [40, 30, 90, 70] };
    const c = await decode([box]);
    const wantC = expected(256, 196, (x, y) => x >= 40 * sx && x <= 90 * sx && y >= 30 * sy && y <= 70 * sy);
    expect(c.mask[50 * 256 + 60]).toBe(1);
    expect(c.mask[20 * 256 + 60]).toBe(0);
    expect(differ(c.mask, wantC)).toBeLessThan(2 * (50 + 40) + 4);
    expect(count(c.mask)).toBeGreaterThan(45 * 36);
  });

  it('makes the decoder once when prepareDecoder and a decode overlap (#127: the first preview does not wait for it)', { timeout: 60_000 }, async () => {
    const api = await worker();
    await api.reset();
    const { ort } = await import('../src/lib/inference/ort-runtime');
    const create = vi.spyOn(ort.InferenceSession, 'create');
    const manifest = JSON.parse(readFileSync(`${DIR}/manifest.json`, 'utf8')) as SamManifest;
    const encoderBytes = new Uint8Array(readFileSync(`${DIR}/encoder.onnx`));
    const decoderBytes = new Uint8Array(readFileSync(`${DIR}/decoder.onnx`));
    const pixels = new Float32Array(64 * 48).map((_, i) => i % 97);
    const enc = await api.encode({ kind: 'encode', manifest, encoderBytes, pixels, inputMode: 'gray', width: 64, height: 48 });
    expect(create).toHaveBeenCalledTimes(1);
    const ready = api.prepareDecoder({ manifest, decoderBytes });
    const mask = api.decode({ kind: 'decode', manifest, decoderBytes, embedding: enc.embedding, prompts: [{ kind: 'point', xy: [32, 24], label: 1 }], width: 64, height: 48 });
    await ready;
    expect((await mask).mask[24 * 64 + 32]).toBe(1);
    expect(create).toHaveBeenCalledTimes(2);
    // Made already: neither asks for another.
    await api.prepareDecoder({ manifest, decoderBytes });
    await api.decode({ kind: 'decode', manifest, decoderBytes, embedding: enc.embedding, prompts: [{ kind: 'point', xy: [10, 10], label: 1 }], width: 64, height: 48 });
    expect(create).toHaveBeenCalledTimes(2);
    create.mockRestore();
  });
});
