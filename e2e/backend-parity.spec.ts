/**
 * WebGPU against WASM in the browser, on every bundled example model and the repo's real images
 * (issue #40; tests/parity/cases.ts has the cases and the tolerances: masks Dice ≥ 0.99,
 * embeddings cosine ≥ 0.999 against WASM).
 *
 * The page is served by this spec itself (page.route), with onnxruntime-web from node_modules:
 * the same package and build (onnxruntime-web/webgpu) the app ships. Chromium runs headless
 * with WebGPU on SwiftShader, a software Vulkan device: this checks that the WebGPU kernels
 * compute what the CPU computes, not how a real graphics card performs. A browser that grants
 * no adapter skips the WebGPU half and says so.
 */
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

// tests/parity/cases.ts builds its inputs with the app's own preprocessing (src/), which this
// project's type check does not cover; it is loaded at run time and typed here.
interface ParityCase {
  id: string;
  kind: string;
  model: string;
  inputs: { name: string; type: 'float32' | 'int64'; dims: number[]; data: Float32Array | BigInt64Array }[];
  measure: Record<string, string>;
  from?: { case: string; output: string; as: string }[];
}
interface Measured {
  metric: string;
  value: number;
  ok: boolean;
  maxAbsDiff: number;
  marked: number | null;
}
interface CasesModule {
  parityCases(): Promise<ParityCase[]>;
  measureOutput(m: string, ref: { data: Float32Array; dims: number[] }, got: { data: Float32Array; dims: number[] }): Measured;
}
const CASES_MODULE = '../tests/parity/cases.ts';

test.use({
  launchOptions: {
    args: ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--enable-features=Vulkan', '--use-vulkan=swiftshader', '--use-webgpu-adapter=swiftshader'],
  },
});

const PAGE = `<!doctype html><meta charset="utf-8"><title>parity</title><script type="module">
import * as ort from '/__parity/ort.mjs';
ort.env.wasm.wasmPaths = '/__parity/';
ort.env.wasm.numThreads = 1;
ort.env.logLevel = 'error';
const make = (t, data) => new ort.Tensor(t.type, t.type === 'int64' ? new BigInt64Array(data) : new Float32Array(data), t.dims);
window.parity = async (cases) => {
  const ref = {};
  const adapter = navigator.gpu ? await navigator.gpu.requestAdapter() : null;
  const info = adapter ? (adapter.info ?? {}) : null;
  const out = { adapter: info ? [info.vendor, info.architecture, info.description].filter(Boolean).join(' ') : null, runs: [] };
  for (const c of cases) {
    const model = new Uint8Array(await (await fetch('/__parity/' + c.model)).arrayBuffer());
    for (const backend of adapter ? ['wasm', 'webgpu'] : ['wasm']) {
      const feeds = {};
      for (const t of c.inputs) feeds[t.name] = make(t, await (await fetch('/__parity/in/' + c.id + '/' + t.name)).arrayBuffer());
      for (const f of c.from ?? []) { const r = ref[f.case][f.output]; feeds[f.as] = new ort.Tensor('float32', r.data, r.dims); }
      let session;
      try {
        session = await ort.InferenceSession.create(model, { executionProviders: [backend], graphOptimizationLevel: 'all' });
        const res = await session.run(feeds);
        const keep = {};
        for (const name of Object.keys(c.measure)) {
          const t = res[name];
          const data = Float32Array.from(t.data, Number);
          keep[name] = { data, dims: [...t.dims] };
          await fetch('/__parity/out/' + c.id + '/' + backend + '/' + encodeURIComponent(name) + '?dims=' + t.dims.join(','), { method: 'POST', body: data });
        }
        if (backend === 'wasm') ref[c.id] = keep;
        out.runs.push({ id: c.id, backend, ok: true });
      } catch (e) {
        out.runs.push({ id: c.id, backend, ok: false, error: String(e && e.message || e).slice(0, 300) });
      } finally {
        await session?.release();
      }
    }
  }
  return out;
};
window.parityReady = true;
</script>`;

test('WebGPU gives the masks and embeddings WASM gives, on every example model', async ({ page }) => {
  test.setTimeout(600_000);
  const { parityCases, measureOutput } = (await import(CASES_MODULE)) as CasesModule;
  const cases: ParityCase[] = await parityCases();
  const byId = new Map(cases.map((c) => [c.id, c]));
  const outputs = new Map<string, { data: Float32Array; dims: number[] }>();
  const dist = 'node_modules/onnxruntime-web/dist/';
  await page.route('**/__parity/**', async (route) => {
    const url = new URL(route.request().url());
    const path = decodeURIComponent(url.pathname.replace(/^\/__parity\//, ''));
    const headers = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' };
    if (path === 'index.html') return route.fulfill({ body: PAGE, contentType: 'text/html', headers });
    if (path === 'ort.mjs') return route.fulfill({ body: readFileSync(dist + 'ort.webgpu.bundle.min.mjs'), contentType: 'text/javascript', headers });
    if (path.endsWith('.wasm')) return route.fulfill({ body: readFileSync(dist + path), contentType: 'application/wasm', headers });
    if (path.endsWith('.mjs')) return route.fulfill({ body: readFileSync(dist + path), contentType: 'text/javascript', headers });
    if (path.startsWith('in/')) {
      const [, id, name] = path.split('/');
      const t = byId.get(id!)!.inputs.find((i) => i.name === name)!;
      return route.fulfill({ body: Buffer.from(t.data.buffer, t.data.byteOffset, t.data.byteLength), headers });
    }
    if (path.startsWith('out/')) {
      const [, id, backend, ...rest] = path.split('/');
      const body = route.request().postDataBuffer()!;
      const data = new Float32Array(body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength));
      outputs.set(`${id}|${backend}|${rest.join('/')}`, { data, dims: url.searchParams.get('dims')!.split(',').map(Number) });
      return route.fulfill({ body: 'ok', headers });
    }
    if (path.startsWith('examples/')) return route.fulfill({ body: readFileSync(path), headers });
    return route.fulfill({ status: 404, body: 'not found' });
  });
  await page.goto('/__parity/index.html');
  await page.waitForFunction(() => (window as unknown as { parityReady?: boolean }).parityReady === true);
  const plain = cases.map(({ id, model, inputs, from, measure }) => ({
    id,
    model,
    from,
    measure,
    inputs: inputs.map(({ name, type, dims }) => ({ name, type, dims })),
  }));
  const res = (await page.evaluate((c) => (window as unknown as { parity(c: unknown): Promise<unknown> }).parity(c), plain)) as {
    adapter: string | null;
    runs: { id: string; backend: string; ok: boolean; error?: string }[];
  };
  console.info(`[backend-parity] WebGPU adapter: ${res.adapter ?? 'none (WebGPU half skipped)'}`);
  for (const r of res.runs) expect(r.ok, `${r.id} on ${r.backend}: ${r.error ?? ''}`).toBe(true);
  test.skip(!res.adapter, 'This browser grants no WebGPU adapter.');
  console.info('[backend-parity] case | kind | output | metric | WebGPU vs WASM | tolerance met | largest difference | marked in WASM mask');
  for (const c of cases) {
    for (const [name, m] of Object.entries(c.measure)) {
      const ref = outputs.get(`${c.id}|wasm|${name}`)!;
      const got = outputs.get(`${c.id}|webgpu|${name}`)!;
      expect(ref, `${c.id} ${name} on WASM`).toBeTruthy();
      expect(got, `${c.id} ${name} on WebGPU`).toBeTruthy();
      expect(got.dims).toEqual(ref.dims);
      const r = measureOutput(m, ref, got);
      console.info(`[backend-parity] ${c.id} | ${c.kind} | ${name} | ${r.metric} | ${r.value.toFixed(6)} | ${r.ok} | ${r.maxAbsDiff.toExponential(2)} | ${r.marked ?? '-'}`);
      expect(r.ok, `${c.id} ${name}: ${r.metric} ${r.value}`).toBe(true);
    }
  }
});
