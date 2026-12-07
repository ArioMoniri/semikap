import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import vm from 'node:vm';
// The vendor script is plain Node ESM so it can run before `tsc`; its pure
// helpers are exported for these tests.
import {
  OHIF_AI_MODEL_BASE,
  OHIF_BASE,
  OHIF_ORT_WASM,
  NDARRAY_NO_EVAL_MARKER,
  assertOhifNoEvalNdarray,
  assertOhifOrtRuntime,
  patchNdarrayNoEval,
  buildOhifCsp,
  ensureOhifDist,
  extractTar,
  readOhifPin,
  rewriteOhifAiAssets,
  verifyIntegrity,
  rebaseCss,
  rebaseWebpackPublicPath,
  rewriteOhifIndexHtml,
  shouldPrune,
  vendorOhif,
} from '../scripts/vendor-ohif.mjs';

const SAMPLE = `<!doctype html><html lang="en"><head><meta charset="UTF-8"><meta name="theme-color" content="#000000"><meta name="msapplication-TileImage" content="/assets/mstile-144x144.png"><script>console.time("scriptToView"),window.PUBLIC_URL="/"</script><link rel="manifest" href="/manifest.json"><link rel="icon shortcut" href="/assets/favicon.ico"><link rel="apple-touch-icon" sizes="57x57" href="/assets/apple-touch-icon-57x57.png"><script rel="preload" as="script" src="/app-config.js"></script><script rel="preload" as="script" type="module" src="/init-service-worker.js"></script><title>OHIF Viewer</title><script>function browserImportFunction(n){return import(n)}window.PUBLIC_URL="/"</script><script defer src="/app.bundle.2ebc6810b560fb2f.js"></script><link href="/app.bundle.css" rel="stylesheet"></head><body><noscript> You need to enable JavaScript to run this app. </noscript>
    <div id="react-portal"></div>
    <div id="root"></div></body></html>`;

describe('rewriteOhifIndexHtml', () => {
  const out = rewriteOhifIndexHtml(SAMPLE, { csp: "default-src 'self'" });

  it('serves every asset from /ohif/', () => {
    expect(OHIF_BASE).toBe('/ohif/');
    expect(out).toContain('src="/ohif/app-config.js"');
    expect(out).toContain('src="/ohif/app.bundle.2ebc6810b560fb2f.js"');
    expect(out).toContain('href="/ohif/app.bundle.css"');
    expect(out).toContain('href="/ohif/assets/favicon.ico"');
    expect(out).not.toMatch(/(src|href)="\/(?!ohif\/)/);
  });

  it('removes inline scripts (strict CSP) and loads the boot shim first', () => {
    expect(out).not.toMatch(/<script>[^<]/);
    expect(out).not.toContain('window.PUBLIC_URL="/"');
    const boot = out.indexOf('src="/ohif/tamias-boot.js"');
    const cfg = out.indexOf('src="/ohif/app-config.js"');
    const bundle = out.indexOf('src="/ohif/app.bundle');
    expect(boot).toBeGreaterThan(0);
    expect(boot).toBeLessThan(cfg);
    expect(cfg).toBeLessThan(bundle);
  });

  it("links the TAMIAS theme after OHIF's own stylesheet", () => {
    const theme = out.indexOf('href="/ohif/tamias-theme.css"');
    expect(theme).toBeGreaterThan(out.indexOf('href="/ohif/app.bundle.css"'));
    expect(theme).toBeLessThan(out.indexOf('</head>'));
  });

  it('drops the service-worker killer and the competing PWA manifest', () => {
    // OHIF's init-service-worker.js unregisters EVERY service worker on the
    // origin, which would kill the TAMIAS PWA worker.
    expect(out).not.toContain('init-service-worker');
    expect(out).not.toContain('rel="manifest"');
    expect(out).not.toContain('apple-touch-icon');
  });

  it('injects the CSP meta tag before any script', () => {
    const meta = out.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(0);
    expect(meta).toBeLessThan(out.indexOf('<script'));
    expect(out).toContain(`content="default-src 'self'"`);
  });

  it('keeps the React mount points', () => {
    expect(out).toContain('<div id="root"></div>');
    expect(out).toContain('<div id="react-portal"></div>');
  });
});

describe('buildOhifCsp', () => {
  const csp = buildOhifCsp();
  it('allows only self, blob:, data:, wasm and the IDC proxy', () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("'wasm-unsafe-eval'");
    expect(csp).toContain('https://proxy.imaging.datacommons.cancer.gov');
    const hosts = csp.match(/https?:\/\/[^\s;]+/g) ?? [];
    expect(new Set(hosts)).toEqual(new Set(['https://proxy.imaging.datacommons.cancer.gov']));
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-eval'/);
    expect(csp).toContain("object-src 'none'");
  });
});

describe('shouldPrune', () => {
  it('drops source maps, OHIF service worker and OIDC', () => {
    for (const p of [
      'app.bundle.js.map',
      'dicom-microscopy-viewer/dicomMicroscopyViewer.min.js.map',
      'sw.js',
      'init-service-worker.js',
      'oidc-client.min.js',
      'silent-refresh.html',
      'google.js',
      'ort/ort.min.js.map',
      'manifest.json',
      '_headers',
      '_redirects',
      'serve.json',
      'app-config.js',
    ]) {
      expect(shouldPrune(p), p).toBe(true);
    }
  });
  it('keeps the viewer bundles, codecs, assets and microscopy viewer', () => {
    for (const p of [
      'app.bundle.2ebc6810b560fb2f.js',
      'app.bundle.css',
      '5130ccb17e3f3f5b.wasm',
      'assets/favicon.ico',
      'dicom-microscopy-viewer/dicomMicroscopyViewer.min.js',
      'index.html',
      'polySeg.bundle.bb830462c629693e.js',
      // The WASM binary of OHIF's onnxruntime, used by its AI-assisted labelmap tools.
      'ort/ort-wasm-simd.jsep.wasm',
    ]) {
      expect(shouldPrune(p), p).toBe(false);
    }
  });

  // OHIF bundles onnxruntime-web 1.17.1 (WebGPU build) into its own chunk and only
  // fetches the WASM binary from ort/. With one thread and no proxy (rewriteOhifAiAssets)
  // and WASM SIMD, that is ort-wasm-simd.jsep.wasm; nothing else in ort/ is loaded.
  it('keeps only the WASM binary OHIF\'s bundled onnxruntime loads from ort/', () => {
    expect(OHIF_ORT_WASM).toBe('ort-wasm-simd.jsep.wasm');
    for (const p of [
      // JS builds: the runtime is compiled into OHIF's chunk, these are never requested.
      'ort/ort.all.js',
      'ort/ort.all.min.js',
      'ort/ort.js',
      'ort/ort.min.js',
      'ort/ort.node.min.js',
      'ort/ort.training.wasm.min.js',
      'ort/ort.wasm-core.min.js',
      'ort/ort.wasm.min.js',
      'ort/ort.webgl.min.js',
      'ort/ort.webgpu.min.js',
      'ort/esm/ort.min.js',
      'ort/esm/ort.webgpu.min.js',
      'ort/cjs/ort.webgpu.min.js',
      'ort/cjs/package.json',
      // Threaded binaries: numThreads is pinned to 1.
      'ort/ort-wasm-simd-threaded.jsep.wasm',
      'ort/ort-wasm-simd-threaded.wasm',
      'ort/ort-wasm-threaded.wasm',
      // Training build: never selected by the inference runtime.
      'ort/ort-training-wasm-simd.wasm',
      // Non-JSEP SIMD binary: the WebGPU build maps ort-wasm-simd.wasm to the .jsep one.
      'ort/ort-wasm-simd.wasm',
      // Non-SIMD binary: requested only without WASM SIMD, where the WebGPU build's
      // glue cannot instantiate it ("RuntimeError: null function").
      'ort/ort-wasm.wasm',
    ]) {
      expect(shouldPrune(p), p).toBe(true);
    }
    expect(shouldPrune(`ort/${OHIF_ORT_WASM}`)).toBe(false);
    // Only inside ort/: top-level viewer WASM (codecs) stays.
    expect(shouldPrune('ort-wasm.wasm')).toBe(false);
  });
});

/** The parts of OHIF's AI chunk the ort/ pruning depends on (as minified upstream). */
const OHIF_ORT_CHUNK = [
  'let w=n?rd:Mi,_={locateFile:(I,$)=>{if(I.endsWith(".wasm")){if(c)return c;let x=l??$;return i==="ort-wasm-simd.wasm"?x+"ort-wasm-simd.jsep.wasm":i==="ort-wasm-simd-threaded.wasm"?x+"ort-wasm-simd-threaded.jsep.wasm":x+i}return $+I}};',
  "        Vw.env.wasm.wasmPaths = 'ort/';",
  '        Vw.env.wasm.numThreads = config.threads;',
  "        Vw.env.wasm.proxy = config.provider == 'wasm';",
].join('\n');

describe('assertOhifOrtRuntime', () => {
  it('accepts the rewritten OHIF chunk', () => {
    expect(() => assertOhifOrtRuntime([rewriteOhifAiAssets(OHIF_ORT_CHUNK), 'other bundle'])).not.toThrow();
  });

  it('refuses bundles whose onnxruntime could load a file the pruning drops', () => {
    const rewritten = rewriteOhifAiAssets(OHIF_ORT_CHUNK);
    // No AI chunk at all (OHIF changed how it ships onnxruntime).
    expect(() => assertOhifOrtRuntime(['other bundle'])).toThrow(/ort\//);
    // Threads not pinned to one (the threaded binaries would be requested).
    expect(() => assertOhifOrtRuntime([rewritten.replace('numThreads = 1;', 'numThreads = config.threads;')])).toThrow(/numThreads/);
    // Proxy worker on.
    expect(() => assertOhifOrtRuntime([rewritten.replace('proxy = false;', 'proxy = true;')])).toThrow(/proxy/);
    // A runtime that no longer maps the SIMD binary to ort-wasm-simd.jsep.wasm.
    expect(() =>
      assertOhifOrtRuntime([rewritten.replace('?x+"ort-wasm-simd.jsep.wasm"', '?x+"ort-wasm-simd-threaded.asyncify.wasm"')])
    ).toThrow(/ort-wasm-simd\.jsep\.wasm/);
  });
});

/* ------------------------- ndarray without eval -------------------------- */

// ndarray 1.0.19 as published (a dcmjs dependency); OHIF bundles the same
// module three times (webpack in the SEG adapters chunk, rollup inside dcmjs).
const NDARRAY_SRC = readFileSync(
  join(dirname(new URL(import.meta.url).pathname), '..', 'node_modules', 'ndarray', 'ndarray.js'),
  'utf8'
);
/** The rollup shape found in OHIF's dcmjs copies: tab indent, semicolons. */
const NDARRAY_ROLLUP = NDARRAY_SRC.split('\n')
  .map((l) => (l ? `\t${l}` : l))
  .join('\n')
  .replace('return procedure(CACHED_CONSTRUCTORS[dtype], order)', 'return procedure(CACHED_CONSTRUCTORS[dtype], order);');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type View = any;
type NdFactory = (data?: unknown, shape?: number[], stride?: number[], offset?: number) => View;

/** Evaluate ndarray.js in a fresh realm; `allowEval: false` is what the OHIF CSP enforces. */
function loadNdarray(src: string, allowEval: boolean): NdFactory {
  const ctx = vm.createContext({}, { codeGeneration: { strings: allowEval, wasm: true } });
  const wrapper = vm.runInContext(`(function (module, require) {\n${src}\n})`, ctx) as (
    m: { exports: unknown },
    r: (n: string) => unknown
  ) => void;
  const mod: { exports: unknown } = { exports: {} };
  wrapper(mod, (name) => (name === 'iota-array' ? (n: number) => Array.from({ length: n }, (_, i) => i) : () => false));
  return mod.exports as NdFactory;
}

/** Everything observable about a view, recursively through hi/lo/step/transpose/pick. */
function trace(v: View, depth = 0): unknown {
  if (v === null || v === undefined) return v;
  const shape: number[] = Array.from(v.shape ?? []);
  const out: Record<string, unknown> = {
    dtype: v.dtype,
    dimension: v.dimension,
    size: v.size,
    shape,
    stride: Array.from(v.stride ?? []),
    offset: v.offset,
    order: Array.from(v.order ?? []),
  };
  const n = shape.length;
  if (v.dimension === 0) out.value = [v.get(), v.valueOf(), v.index(), trace(v.pick(), depth + 1)];
  if (n > 0) {
    const values: unknown[] = [];
    const idx: number[] = new Array(n).fill(0);
    for (let c = 0; c < Math.min(v.size, 200); c++) {
      values.push([v.index(...idx), v.get(...idx)]);
      for (let k = n - 1; k >= 0; k--) {
        idx[k] = idx[k]! + 1;
        if (idx[k]! < shape[k]!) break;
        idx[k] = 0;
      }
    }
    out.values = values;
  }
  if (depth < 2 && v.dimension >= 1) {
    const args = (f: (k: number) => number | undefined) => Array.from({ length: n }, (_, k) => f(k));
    out.hi = trace(v.hi(...args((k) => (k % 2 ? undefined : Math.max(1, shape[k]! - 1)))), depth + 1);
    out.lo = trace(v.lo(...args((k) => (k % 2 ? -1 : 1))), depth + 1);
    out.step = trace(v.step(...args((k) => (k % 2 ? -1 : 2))), depth + 1);
    out.transpose = trace(v.transpose(...args((k) => n - 1 - k)), depth + 1);
    out.pick = trace(v.pick(...args((k) => (k === 0 ? 1 : undefined))), depth + 1);
    out.pickAll = trace(v.pick(...args(() => 0)), depth + 1);
  }
  return out;
}

function exercise(ndarray: NdFactory): unknown[] {
  const results: unknown[] = [];
  const shapes = [[6], [3, 4], [2, 3, 4], [2, 2, 3, 2], [2, 1, 2, 2, 2]];
  const makers: Array<[string, (n: number) => unknown]> = [
    ['uint8', (n) => Uint8Array.from({ length: n }, (_, i) => (i * 7) % 256)],
    ['float32', (n) => Float32Array.from({ length: n }, (_, i) => i / 3)],
    ['int16', (n) => Int16Array.from({ length: n }, (_, i) => -i)],
    ['array', (n) => Array.from({ length: n }, (_, i) => i * i)],
    [
      'generic',
      (n) => {
        const store = Array.from({ length: n }, (_, i) => i + 100);
        return { length: n, get: (i: number) => store[i], set: (i: number, x: number) => (store[i] = x) };
      },
    ],
  ];
  for (const [name, make] of makers) {
    results.push([name, 'scalar', trace(ndarray(5))]);
    for (const shape of shapes) {
      const size = shape.reduce((a, b) => a * b, 1);
      const data = make(size + 3);
      results.push([name, shape, trace(ndarray(data, shape))]);
      // Explicit strides with a negative one (a flipped view, offset derived).
      const stride = shape.map((_, k) => (k === 0 ? -1 : 1) * shape.slice(k + 1).reduce((x, y) => x * y, 1));
      const b = ndarray(data, shape, stride);
      results.push([name, shape, 'flipped', trace(b)]);
      // set() writes through to the data.
      const idx = shape.map((s) => s - 1);
      const written = b.set(...idx, 42);
      results.push([name, shape, 'set', written, b.get(...idx), b.index(...idx)]);
    }
    const zero = ndarray(make(4), [2, 2]).pick(1, 1);
    zero.set(9);
    results.push([name, 'zero-d set', trace(zero)]);
  }
  return results;
}

describe('patchNdarrayNoEval', () => {
  it('upstream ndarray throws where eval is not allowed (the OHIF CSP): the SEG loader bug', () => {
    const upstream = loadNdarray(NDARRAY_SRC, false);
    expect(() => upstream(new Uint8Array(4), [2, 2])).toThrow(/Code generation from strings disallowed/);
  });

  it('builds the same views as upstream without compiling code', () => {
    const reference = exercise(loadNdarray(NDARRAY_SRC, true));
    for (const src of [NDARRAY_SRC, NDARRAY_ROLLUP]) {
      const patched = patchNdarrayNoEval(src);
      expect(patched).toContain(NDARRAY_NO_EVAL_MARKER);
      expect(patched).not.toMatch(/new Function/);
      expect(exercise(loadNdarray(patched, false))).toEqual(reference);
    }
  });

  it('patches every copy in a bundle and leaves other code alone', () => {
    const bundle = `var a = 1;\n${NDARRAY_SRC}\nvar b = 2;\n${NDARRAY_ROLLUP}\nvar c = new Function("return 3");`;
    const out = patchNdarrayNoEval(bundle);
    expect(out.split(NDARRAY_NO_EVAL_MARKER)).toHaveLength(3);
    expect(out).not.toMatch(/new Function\("(CTOR_LIST|TrivialArray)"/);
    expect(out).toContain('var b = 2;');
    expect(out).toContain('var c = new Function("return 3");');
    expect(patchNdarrayNoEval('var x = 1;')).toBe('var x = 1;');
  });

  it('stops the build when ndarray changed shape', () => {
    expect(() => patchNdarrayNoEval('function compileConstructor(dtype, dimension) {\n  return null\n}')).toThrow(
      /patchNdarrayNoEval/
    );
  });
});

describe('assertOhifNoEvalNdarray', () => {
  const segLoader = (nd: string) => `${nd}\nfunction alignPixelDataWithSourceData(a) {}\nconst px = ndarray(view, [Rows, Columns]);`;

  it('accepts patched bundles', () => {
    expect(() => assertOhifNoEvalNdarray([patchNdarrayNoEval(segLoader(NDARRAY_SRC)), 'other'])).not.toThrow();
  });

  it('refuses an unpatched ndarray, a missing ndarray or a SEG loader that moved', () => {
    expect(() => assertOhifNoEvalNdarray([segLoader(NDARRAY_SRC)])).toThrow(/not patched/);
    expect(() => assertOhifNoEvalNdarray(['other'])).toThrow(/no bundled ndarray/);
    expect(() => assertOhifNoEvalNdarray([patchNdarrayNoEval(NDARRAY_SRC)])).toThrow(/DICOM-SEG loader/);
    expect(() =>
      assertOhifNoEvalNdarray([
        patchNdarrayNoEval(NDARRAY_SRC),
        'function alignPixelDataWithSourceData() {}\nndarray(view, [1, 2])',
      ])
    ).toThrow(/unpatched/);
  });
});

describe('vendorOhif', () => {
  const repoRoot = join(dirname(new URL(import.meta.url).pathname), '..');
  const write = (root: string, rel: string, body: string) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), body);
  };
  const list = (dir: string, out: string[] = [], root = dir): string[] => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isDirectory()) list(p, out, root);
      else out.push(relative(root, p).split('\\').join('/'));
    }
    return out.sort();
  };
  const ORT_FILES = [
    'ort/ort-wasm-simd.jsep.wasm',
    'ort/ort-wasm-simd.wasm',
    'ort/ort-wasm.wasm',
    'ort/ort-wasm-threaded.wasm',
    'ort/ort-wasm-simd-threaded.wasm',
    'ort/ort-wasm-simd-threaded.jsep.wasm',
    'ort/ort-training-wasm-simd.wasm',
    'ort/ort.min.js',
    'ort/esm/ort.webgpu.min.js',
    'ort/cjs/package.json',
  ];

  const SEG_CHUNK = `${NDARRAY_SRC}\nfunction alignPixelDataWithSourceData(a) {}\nconst px = ndarray(view, [Rows, Columns]);`;

  it('ships ort/ with only the binary the AI tools load', async () => {
    const src = mkdtempSync(join(tmpdir(), 'ohif-src-'));
    const out = join(mkdtempSync(join(tmpdir(), 'ohif-out-')), 'ohif');
    write(src, 'index.html', '<html><head><meta charset="UTF-8"></head></html>');
    write(src, '2169.bundle.abc.js', OHIF_ORT_CHUNK);
    write(src, '4104.bundle.abc.js', SEG_CHUNK);
    for (const f of ORT_FILES) write(src, f, f);
    await vendorOhif({ repoRoot, outDir: out, srcDir: src, log: () => {} });
    expect(list(out).filter((f) => f.startsWith('ort/'))).toEqual(['ort/ort-wasm-simd.jsep.wasm']);
    expect(readFileSync(join(out, '2169.bundle.abc.js'), 'utf8')).toContain("wasmPaths = '/ohif/ort/'");
    expect(readFileSync(join(out, '4104.bundle.abc.js'), 'utf8')).toContain(NDARRAY_NO_EVAL_MARKER);
    expect(readFileSync(join(out, 'tamias-theme.css'), 'utf8')).toContain('--primary: 217 67% 51%');
  });

  it('stops when the DICOM-SEG loader would need eval', async () => {
    const src = mkdtempSync(join(tmpdir(), 'ohif-src-'));
    const out = join(mkdtempSync(join(tmpdir(), 'ohif-out-')), 'ohif');
    write(src, 'index.html', '<html><head><meta charset="UTF-8"></head></html>');
    write(src, '2169.bundle.abc.js', OHIF_ORT_CHUNK);
    write(src, '4104.bundle.abc.js', 'function alignPixelDataWithSourceData(a) {}\nconst px = ndarray(view, [Rows, Columns]);');
    for (const f of ORT_FILES) write(src, f, f);
    await expect(vendorOhif({ repoRoot, outDir: out, srcDir: src, log: () => {} })).rejects.toThrow(/patchNdarrayNoEval/);
  });

  it('stops when OHIF\'s onnxruntime would need a pruned file', async () => {
    const src = mkdtempSync(join(tmpdir(), 'ohif-src-'));
    const out = join(mkdtempSync(join(tmpdir(), 'ohif-out-')), 'ohif');
    write(src, 'index.html', '<html><head><meta charset="UTF-8"></head></html>');
    write(src, '2169.bundle.abc.js', OHIF_ORT_CHUNK.replace('"ort-wasm-simd.jsep.wasm"', '"ort-wasm-simd.jsep2.wasm"'));
    write(src, '4104.bundle.abc.js', SEG_CHUNK);
    for (const f of ORT_FILES) write(src, f, f);
    await expect(vendorOhif({ repoRoot, outDir: out, srcDir: src, log: () => {} })).rejects.toThrow(/shouldPrune/);
  });
});

describe('rebasing compiled assets', () => {
  it('points the webpack public path at /ohif/ (chunks, workers)', () => {
    const js = 'x;__webpack_require__.p = "/";y;';
    expect(rebaseWebpackPublicPath(js)).toBe('x;__webpack_require__.p = "/ohif/";y;');
    expect(rebaseWebpackPublicPath('no runtime here')).toBe('no runtime here');
  });
  it('rebases root-absolute url() in CSS', () => {
    expect(rebaseCss('a{src:url(/a34f.woff2)} b{background:url(data:x)}')).toBe(
      'a{src:url(/ohif/a34f.woff2)} b{background:url(data:x)}'
    );
  });
});

describe('rewriteOhifAiAssets', () => {
  it('serves onnxruntime from /ohif/ort/ and the SAM weights from a same-origin path', () => {
    const js =
      "Vw.env.wasm.wasmPaths = 'ort/';x={url:'https://huggingface.co/schmuell/sam-b-fp16/resolve/main/sam_vit_b_01ec64.encoder-fp16.onnx'}";
    const out = rewriteOhifAiAssets(js);
    expect(out).toContain("wasmPaths = '/ohif/ort/'");
    expect(out).toContain(`url:'${OHIF_AI_MODEL_BASE}sam_vit_b_01ec64.encoder-fp16.onnx'`);
    expect(out).not.toContain('huggingface.co');
    expect(OHIF_AI_MODEL_BASE.startsWith('/ohif/__tamias__/')).toBe(true);
  });

  it('runs onnxruntime single-threaded without a proxy worker (no importScripts(blob:) under the CSP)', () => {
    const js = "Vw.env.wasm.wasmPaths = 'ort/';\nVw.env.wasm.numThreads = config.threads;\nVw.env.wasm.proxy = config.provider == 'wasm';";
    const out = rewriteOhifAiAssets(js);
    expect(out).toContain('Vw.env.wasm.numThreads = 1;');
    expect(out).toContain('Vw.env.wasm.proxy = false;');
  });
});

/** Build a tar archive: ustar entries, a pax long path and a GNU long name. */
function tar(entries: Array<{ name: string; body: string; mode?: 'pax' | 'gnu' | 'prefix' }>): Buffer {
  const blocks: Buffer[] = [];
  const header = (name: string, size: number, type: string, prefix = '') => {
    const h = Buffer.alloc(512);
    h.write(name.slice(0, 100), 0);
    h.write('0000644\0', 100);
    h.write(size.toString(8).padStart(11, '0') + '\0', 124);
    h.write(type, 156);
    h.write('ustar\0', 257);
    h.write('00', 263);
    h.write(prefix, 345);
    h.write('        ', 148);
    let sum = 0;
    for (const b of h) sum += b;
    h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    return h;
  };
  const pad = (b: Buffer) => Buffer.concat([b, Buffer.alloc((512 - (b.length % 512)) % 512)]);
  for (const e of entries) {
    const body = Buffer.from(e.body);
    if (e.mode === 'pax') {
      const rec = ` path=${e.name}\n`;
      const len = rec.length + String(rec.length + 3).length;
      const pax = Buffer.from(`${len}${rec}`);
      blocks.push(header('PaxHeader/x', pax.length, 'x'), pad(pax));
      blocks.push(header('short', body.length, '0'), pad(body));
    } else if (e.mode === 'gnu') {
      const ln = Buffer.from(e.name + '\0');
      blocks.push(header('././@LongLink', ln.length, 'L'), pad(ln));
      blocks.push(header('short', body.length, '0'), pad(body));
    } else if (e.mode === 'prefix') {
      const cut = e.name.lastIndexOf('/');
      blocks.push(header(e.name.slice(cut + 1), body.length, '0', e.name.slice(0, cut)), pad(body));
    } else {
      blocks.push(header(e.name, body.length, '0'), pad(body));
    }
  }
  blocks.push(Buffer.alloc(1024));
  return Buffer.concat(blocks);
}

const integrityOf = (b: Buffer) => `sha512-${createHash('sha512').update(b).digest('base64')}`;
const LONG = `package/dist/${'deep/'.repeat(30)}chunk.js`;
const TGZ = gzipSync(
  tar([
    { name: 'package/package.json', body: '{"name":"@ohif/app"}' },
    { name: 'package/dist/index.html', body: '<html></html>' },
    { name: 'package/dist/ort/ort-wasm.wasm', body: 'wasm', mode: 'prefix' },
    { name: LONG, body: 'long', mode: 'pax' },
    { name: 'package/dist/assets/a-very-long-file-name.svg', body: '<svg/>', mode: 'gnu' },
    { name: 'package/dist/../../escape.js', body: 'x' },
  ])
);

describe('viewer tarball', () => {
  it('pins the viewer in package.json with an npm sha512 integrity', async () => {
    const pin = await readOhifPin(process.cwd());
    expect(pin).toEqual({ package: '@ohif/app', version: '3.13.18', integrity: expect.stringMatching(/^sha512-/) });
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
    expect(pkg.devDependencies['@ohif/app']).toBeUndefined();
    expect(pkg.dependencies['@ohif/app']).toBeUndefined();
  });

  it('verifies npm integrity strings', () => {
    expect(verifyIntegrity(TGZ, integrityOf(TGZ))).toBe(true);
    expect(verifyIntegrity(Buffer.from('other'), integrityOf(TGZ))).toBe(false);
    expect(() => verifyIntegrity(TGZ, 'sha1-abc')).toThrow(/sha512/);
  });

  it('reads ustar, pax and GNU long names', () => {
    const seen: Record<string, string> = {};
    extractTar(gunzipSync(TGZ), {
      onFile: (p: string, b: Uint8Array) => (seen[p] = Buffer.from(b).toString()),
    });
    expect(seen['package/dist/index.html']).toBe('<html></html>');
    expect(seen['package/dist/ort/ort-wasm.wasm']).toBe('wasm');
    expect(seen[LONG]).toBe('long');
    expect(seen['package/dist/assets/a-very-long-file-name.svg']).toBe('<svg/>');
  });

  it('extracts only dist/ from a verified tarball, then reuses the extraction', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ohif-'));
    const pin = { package: '@ohif/app', version: '9.9.9', integrity: integrityOf(TGZ) };
    let packs = 0;
    const pack = (spec: string, dest: string) => {
      packs++;
      expect(spec).toBe('@ohif/app@9.9.9');
      const f = join(dest, 'ohif-app-9.9.9.tgz');
      writeFileSync(f, TGZ);
      return f;
    };
    const dist = await ensureOhifDist({ pin, cacheDir: dir, pack, log: () => {}, tarballPath: undefined });
    expect(readFileSync(join(dist, 'index.html'), 'utf8')).toBe('<html></html>');
    expect(readFileSync(join(dist, 'ort', 'ort-wasm.wasm'), 'utf8')).toBe('wasm');
    expect(existsSync(join(dist, '..', 'package.json'))).toBe(false);
    expect(existsSync(join(dir, 'escape.js'))).toBe(false);
    await ensureOhifDist({ pin, cacheDir: dir, pack, log: () => {}, tarballPath: undefined });
    expect(packs).toBe(1);
  });

  it('refuses a tarball that does not match the pin (and drops the cached copy)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ohif-'));
    const pin = { package: '@ohif/app', version: '9.9.9', integrity: integrityOf(Buffer.from('something else')) };
    const pack = (_s: string, dest: string) => {
      const f = join(dest, 'ohif-app-9.9.9.tgz');
      writeFileSync(f, TGZ);
      return f;
    };
    await expect(ensureOhifDist({ pin, cacheDir: dir, pack, log: () => {}, tarballPath: undefined })).rejects.toThrow(
      /integrity/
    );
    expect(existsSync(join(dir, 'ohif-app-9.9.9.tgz'))).toBe(false);
  });

  it('takes an offline tarball from TAMIAS_OHIF_TARBALL without running npm', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ohif-'));
    const file = join(dir, 'offline.tgz');
    writeFileSync(file, TGZ);
    const pin = { package: '@ohif/app', version: '9.9.9', integrity: integrityOf(TGZ) };
    const pack = () => {
      throw new Error('must not pack');
    };
    const dist = await ensureOhifDist({ pin, cacheDir: join(dir, 'cache'), pack, log: () => {}, tarballPath: file });
    expect(readFileSync(join(dist, 'index.html'), 'utf8')).toBe('<html></html>');
  });
});
