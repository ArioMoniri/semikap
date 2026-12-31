/**
 * One ONNX Runtime Web for the whole app.
 *
 * Transformers.js pins its own onnxruntime-web build. The app uses the same version
 * (package.json `overrides` keeps a second copy from being installed), imports it
 * through one module (src/lib/inference/ort-runtime.ts) and one entry point
 * (`onnxruntime-web/webgpu`: WebGPU, WebNN and WASM in one runtime), and points
 * `env.wasm.wasmPaths` at the self-hosted WASM binary that entry needs.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const RUNTIME = 'src/lib/inference/ort-runtime.ts';
const read = (f: string) => readFileSync(f, 'utf8');
const json = <T>(f: string) => JSON.parse(read(f)) as T;

interface Pkg {
  version: string;
  dependencies: Record<string, string>;
  overrides?: Record<string, string>;
}

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) collect(p, out);
    else if (/\.(ts|tsx|js|mjs)$/.test(entry)) out.push(p.split('\\').join('/'));
  }
  return out;
}

/** Module specifiers of every static, type-only and dynamic import in a source. */
function importSpecifiers(src: string): string[] {
  const out: string[] = [];
  for (const m of src.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)) out.push(m[1]!);
  for (const m of src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)) out.push(m[1]!);
  for (const m of src.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm)) out.push(m[1]!);
  return out;
}

describe('one onnxruntime-web', () => {
  const pkg = json<Pkg>('package.json');
  const tjs = json<Pkg>('node_modules/@huggingface/transformers/package.json');

  it('the app depends on the exact build Transformers.js uses', () => {
    expect(tjs.dependencies['onnxruntime-web']).toBeDefined();
    expect(pkg.dependencies['onnxruntime-web']).toBe(tjs.dependencies['onnxruntime-web']);
  });

  it('package.json overrides onnxruntime-web so no second copy is installed', () => {
    expect(pkg.overrides?.['onnxruntime-web']).toBe('$onnxruntime-web');
  });

  it('the lockfile has a single onnxruntime-web (and onnxruntime-common)', () => {
    const lock = json<{ packages: Record<string, { version?: string }> }>('package-lock.json');
    for (const name of ['onnxruntime-web', 'onnxruntime-common']) {
      const copies = Object.keys(lock.packages).filter((k) => k === `node_modules/${name}` || k.endsWith(`/node_modules/${name}`));
      expect(copies, name).toEqual([`node_modules/${name}`]);
    }
    expect(lock.packages['node_modules/onnxruntime-web']!.version).toBe(tjs.dependencies['onnxruntime-web']);
  });

  it('the installed tree matches the lockfile', () => {
    expect(json<Pkg>('node_modules/onnxruntime-web/package.json').version).toBe(pkg.dependencies['onnxruntime-web']);
    let nested = true;
    try {
      statSync('node_modules/@huggingface/transformers/node_modules/onnxruntime-web');
    } catch {
      nested = false;
    }
    expect(nested).toBe(false);
  });
});

describe('one entry point', () => {
  it('only the runtime module imports onnxruntime-web', () => {
    const importers = collect('src').filter((f) => importSpecifiers(read(f)).some((s) => /^onnxruntime-web(\/|$)/.test(s)));
    expect(importers).toEqual([RUNTIME]);
  });

  it('the runtime module uses the WebGPU + WASM entry and the WASM binary it loads', () => {
    const specs = importSpecifiers(read(RUNTIME)).filter((s) => s.startsWith('onnxruntime-web'));
    expect(specs.sort()).toEqual(['onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url', 'onnxruntime-web/webgpu']);
    // That entry (the browser build Vite picks) loads exactly this binary.
    const ortPkg = json<{ exports: Record<string, { import: Record<string, string> }> }>('node_modules/onnxruntime-web/package.json');
    const entry = ortPkg.exports['./webgpu']!.import.default!;
    const bundle = read(join('node_modules/onnxruntime-web', entry));
    expect([...new Set(bundle.match(/ort-wasm[\w.-]*\.wasm/g))]).toEqual(['ort-wasm-simd-threaded.asyncify.wasm']);
  });

  it('call sites take their sessions from the one backend selector (issue #40)', () => {
    // createSession follows backend-plan.ts's webChain; SAM, pathology, detection, segmentation and
    // the foundation ORT engine all call createSession; Transformers.js uses the same plan.
    expect(read('src/lib/inference/ort.ts')).toMatch(/webChain\(preferred/);
    for (const f of [
      'src/lib/sam/session.ts',
      'src/lib/foundation/engines/ort-engine.ts',
      'src/workers/pathology-inference.worker.ts',
      'src/workers/inference.worker.ts',
    ]) {
      expect(read(f)).toMatch(/createSession\(/);
      expect(read(f)).not.toMatch(/InferenceSession\.create\(/);
    }
    expect(read('src/lib/foundation/engines/device.ts')).toMatch(/webChain\(/);
    // The WebGPU entry registers every provider those chains name.
    const bundle = read('node_modules/onnxruntime-web/dist/ort.webgpu.bundle.min.mjs');
    for (const ep of ['webgpu', 'webnn', 'cpu', 'wasm']) expect(bundle).toMatch(new RegExp(`\\w+\\("${ep}",\\w+,\\d+\\)`));
  });
});

describe('self-hosted WASM', () => {
  it('wasmPaths name the bundled binary on this origin, never a CDN', async () => {
    const { ORT_WASM_PATHS } = await import('../src/lib/inference/ort-runtime');
    expect(Object.keys(ORT_WASM_PATHS)).toEqual(['wasm']);
    expect(ORT_WASM_PATHS.wasm).toMatch(/^\/.*ort-wasm-simd-threaded\.asyncify\.wasm$/);
    expect(ORT_WASM_PATHS.wasm).not.toMatch(/^[a-z]+:\/\/|^\/\//i);
    expect(read(RUNTIME)).not.toMatch(/https?:\/\/|jsdelivr|unpkg|cdnjs/i);
  });

  it('wasmPaths are set in windows and workers, left to the runtime in Node', async () => {
    const { isBrowserScope } = await import('../src/lib/inference/ort-runtime');
    expect(isBrowserScope({ document: {} })).toBe(true);
    expect(isBrowserScope({ WorkerGlobalScope: function WorkerGlobalScope() {} })).toBe(true);
    expect(isBrowserScope({})).toBe(false);
    expect(isBrowserScope(globalThis)).toBe(false); // vitest runs in Node
  });

  it('Transformers.js shares the same wasmPaths instead of its CDN default', () => {
    const src = read('src/lib/foundation/engines/tjs-engine.ts');
    expect(src).toMatch(/from '\.\.\/\.\.\/inference\/ort-runtime'/);
    expect(src).toMatch(/wasm\.wasmPaths = \{ \.\.\.ORT_WASM_PATHS \}/);
  });
});
