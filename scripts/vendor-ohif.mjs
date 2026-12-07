#!/usr/bin/env node
/**
 * Vendor the prebuilt OHIF viewer into the TAMIAS build.
 *
 * TAMIAS embeds OHIF (the `@ohif/app` production `dist/`) in a same-origin
 * iframe at `/ohif/`. The package is NOT an npm dependency: installing it
 * pulls ~800 build-time packages into `npm ci`. Instead this script:
 *   1. fetches the published tarball once with `npm pack` (registry, proxy
 *      and cache settings of npm apply; `npm pack` goes through
 *      ~/.npm/_cacache, so a warm npm cache works offline), or takes it from
 *      the file named by TAMIAS_OHIF_TARBALL for air-gapped builds;
 *   2. verifies it against the sha512 integrity pinned in package.json
 *      (`ohifViewer`) and refuses anything else;
 *   3. extracts only `package/dist/` into .cache/ohif/<version>/
 *      (TAMIAS_OHIF_CACHE overrides the folder);
 *   4. copies that `dist/` into `public/ohif/` so `vite dev` serves it and
 *      `vite build` copies it to `dist/ohif/`.
 * `public/ohif/` and `.cache/` are gitignored: the viewer is never committed.
 *
 * What it changes on the way:
 *   - index.html: every root-absolute path is rebased to /ohif/, inline
 *     scripts are replaced by ohif/tamias-boot.js (strict CSP, no
 *     'unsafe-inline'; it also serves in-memory local-study manifests), OHIF's
 *     own PWA manifest/icons are dropped, and a CSP meta tag is injected that
 *     only allows self, blob:, data:, WASM and the IDC DICOMweb proxy.
 *   - init-service-worker.js is dropped: it unregisters EVERY service worker
 *     on the origin, which would kill the TAMIAS PWA worker.
 *   - app-config.js is replaced by the TAMIAS-owned ohif/app-config.js.
 *   - Payload TAMIAS never uses is pruned (see shouldPrune): source maps,
 *     OHIF's service worker, OIDC client and Google adapter, and every file of
 *     OHIF's onnxruntime folder (ort/) except the one WASM binary its
 *     AI-assisted labelmap tools (Marker Guided Labelmap, Labelmap Assist)
 *     load; see OHIF_ORT_WASM, rewriteOhifAiAssets and assertOhifOrtRuntime.
 *   - Every bundled copy of ndarray compiles its view classes with
 *     `new Function`, which the CSP forbids; the DICOM-SEG loader needs them.
 *     patchNdarrayNoEval swaps in an eval-free equivalent and
 *     assertOhifNoEvalNdarray fails the build if an upgrade moves it.
 *
 * Usage: node scripts/vendor-ohif.mjs [outDir]   (default: public/ohif)
 * Idempotent: the copy is skipped when the stamp matches the pinned version
 * and integrity; config + index.html are always rewritten (cheap).
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

export const OHIF_BASE = '/ohif/';
export const IDC_PROXY_ORIGIN = 'https://proxy.imaging.datacommons.cancer.gov';

/**
 * Content-Security-Policy for the OHIF document.
 *
 * - script-src 'self' 'wasm-unsafe-eval': OHIF's codecs (OpenJPEG, CharLS,
 *   libjpeg-turbo, HTJ2K), VTK and onnxruntime compile WebAssembly; no
 *   'unsafe-eval' and no 'unsafe-inline' — the two inline scripts in OHIF's
 *   index.html are moved into tamias-boot.js.
 * - style-src 'unsafe-inline': OHIF (React + Tailwind + VTK canvases) sets
 *   style attributes and injects <style> elements at runtime; there is no
 *   nonce mechanism in the prebuilt bundle. Styles cannot exfiltrate with
 *   connect/img/font locked to self.
 * - worker-src blob:: cornerstone and onnxruntime spin up workers, some via
 *   blob URLs.
 * - connect-src blob:: local studies are served to OHIF as same-origin blob:
 *   URLs created by the TAMIAS shell (nothing leaves the device). The IDC
 *   proxy is the only remote host (user-initiated DICOMweb reads).
 */
export function buildOhifCsp() {
  return [
    "default-src 'self'",
    "script-src 'self' 'wasm-unsafe-eval'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    `connect-src 'self' blob: data: ${IDC_PROXY_ORIGIN}`,
    "media-src 'self' blob: data:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * The only file of OHIF's ort/ folder the viewer loads.
 *
 * OHIF compiles onnxruntime-web 1.17.1 (its WebGPU build, ort.webgpu.min.js)
 * into the chunk of @cornerstonejs/ai's ONNXSegmentationController; nothing
 * loads the JS builds in ort/ (ort*.js, esm/, cjs/). From ort/ the runtime
 * fetches one WASM binary, chosen by its locateFile from wasmPaths, threads
 * and SIMD:
 *   - threads: off. rewriteOhifAiAssets pins numThreads to 1 (and the proxy
 *     worker off), so no *-threaded binary is requested;
 *   - SIMD on (every browser with WebGPU has WASM SIMD): the runtime picks
 *     ort-wasm-simd.wasm and the WebGPU build maps that to
 *     ort-wasm-simd.jsep.wasm;
 *   - SIMD off: it asks for ort-wasm.wasm, which the WebGPU build's glue
 *     cannot run ("RuntimeError: null function", checked in Chromium with
 *     env.wasm.simd = false), so that file is of no use either;
 *   - the training binary is never selected by the inference build.
 * assertOhifOrtRuntime checks these assumptions against the bundle each time
 * the viewer is vendored.
 */
export const OHIF_ORT_WASM = 'ort-wasm-simd.jsep.wasm';

/** Files and folders of @ohif/app/dist that TAMIAS does not ship. */
export function shouldPrune(relPath) {
  const p = relPath.split(sep).join('/');
  if (p.endsWith('.map')) return true;
  if (p.startsWith('ort/')) return p !== `ort/${OHIF_ORT_WASM}`;
  return [
    'sw.js',
    'init-service-worker.js',
    'oidc-client.min.js',
    'silent-refresh.html',
    'google.js',
    'manifest.json',
    '_headers',
    '_redirects',
    'serve.json',
    // Replaced by ohif/app-config.js.
    'app-config.js',
  ].includes(p);
}

/**
 * Rewrite OHIF's index.html for hosting under /ohif/ with a strict CSP.
 * Pure string transform so it can be unit-tested.
 */
export function rewriteOhifIndexHtml(html, { csp }) {
  let out = html;
  // Inline scripts: PUBLIC_URL + browserImportFunction move to tamias-boot.js.
  out = out.replace(/<script>[\s\S]*?<\/script>/g, '');
  // OHIF's own service-worker bootstrap and PWA chrome.
  out = out.replace(/<script[^>]*init-service-worker\.js[^>]*><\/script>/g, '');
  out = out.replace(/<link[^>]+rel="(manifest|apple-touch-icon|apple-touch-startup-image|yandex-tableau-widget)"[^>]*>/g, '');
  out = out.replace(/<meta[^>]+name="msapplication-[^"]*"[^>]*>/g, '');
  // Rebase root-absolute src/href/content paths onto /ohif/.
  out = out.replace(/(src|href)="\/(?!ohif\/)/g, `$1="${OHIF_BASE}`);
  // Boot shim must run before app-config.js and the bundle.
  const boot = `<script src="${OHIF_BASE}tamias-boot.js"></script>`;
  out = out.replace(/<script[^>]*src="\/ohif\/app-config\.js"[^>]*><\/script>/, (m) => `${boot}${m}`);
  if (!out.includes('tamias-boot.js')) {
    out = out.replace('</head>', `${boot}</head>`);
  }
  // TAMIAS accent and wordmark (ohif/tamias-theme.css), after OHIF's styles.
  out = out.replace('</head>', `<link rel="stylesheet" href="${OHIF_BASE}tamias-theme.css"></head>`);
  const meta = `<meta http-equiv="Content-Security-Policy" content="${csp}">`;
  out = out.replace(/<meta charset="UTF-8">/i, (m) => `${m}${meta}`);
  out = out.replace('<title>OHIF Viewer</title>', '<title>TAMIAS viewer</title>');
  return out;
}

/**
 * The prebuilt bundles hard-code the webpack public path to "/"; chunks and
 * worker bundles must load from /ohif/ instead.
 */
export function rebaseWebpackPublicPath(js) {
  return js.split('__webpack_require__.p = "/";').join(`__webpack_require__.p = "${OHIF_BASE}";`);
}

/**
 * Same-origin path OHIF's AI-assisted labelmap tools load their SAM ViT-B
 * model from. The servers answer 404 there; the TAMIAS shell installs the two
 * ONNX files into the browser's Cache Storage ("onnx") under these URLs
 * (src/lib/ohif/ai-models.ts), which is where OHIF's ONNXSegmentationController
 * looks first.
 */
export const OHIF_AI_MODEL_BASE = `${OHIF_BASE}__tamias__/ai/sam-b/`;
const HF_SAM_B = 'https://huggingface.co/schmuell/sam-b-fp16/resolve/main/';

/**
 * OHIF's AI-assisted labelmap tools (@cornerstonejs/ai) hard-code
 *   - `ort.env.wasm.wasmPaths = 'ort/'`, relative to the page, which under
 *     /ohif/<mode>/<dataSource> resolves to the wrong folder;
 *   - SAM ViT-B weights on huggingface.co, a host the CSP (and the on-prem
 *     invariant) does not allow;
 *   - 4 wasm threads (and a proxy worker for the wasm provider). onnxruntime
 *     starts those workers from blob: URLs that call importScripts(blob:),
 *     which `script-src 'self'` forbids; with threads the tool crashes the
 *     OHIF route. One thread, no proxy: the WebGPU provider does the heavy
 *     work and nothing needs a weaker CSP.
 * Point the first two at same-origin locations and pin the runtime to one
 * thread. Upstream also hard-codes the WebGPU execution provider: without a
 * WebGPU adapter the tool reports "no available backend". Adding the wasm
 * provider as a fallback does not help (the WebGPU build of the runtime
 * cannot fall back once its GPU init failed), so that is left as upstream.
 */
export function rewriteOhifAiAssets(js) {
  return js
    .split("wasmPaths = 'ort/'")
    .join(`wasmPaths = '${OHIF_BASE}ort/'`)
    .split(HF_SAM_B)
    .join(OHIF_AI_MODEL_BASE)
    .replace(/(\.env\.wasm\.numThreads = )config\.threads;/g, (_, lhs) => `${lhs}1;`)
    .replace(/(\.env\.wasm\.proxy = )config\.provider == 'wasm';/g, '$1false;');
}

/**
 * Check the vendored (rewritten) OHIF bundles against what shouldPrune keeps
 * in ort/: a bundle that sets wasmPaths to /ohif/ort/, pins one thread and no
 * proxy worker, and whose onnxruntime maps its SIMD binary to OHIF_ORT_WASM.
 * Throws when an OHIF upgrade breaks one of them, so the pruning is revisited
 * instead of silently breaking the AI tools.
 */
export function assertOhifOrtRuntime(bundles) {
  const fail = (why) => {
    throw new Error(`vendor-ohif: OHIF's onnxruntime ${why}; revisit OHIF_ORT_WASM / shouldPrune before shipping ort/.`);
  };
  const ai = bundles.filter((js) => js.includes(`.env.wasm.wasmPaths = '${OHIF_BASE}ort/'`));
  if (ai.length === 0) fail(`is no longer configured with wasmPaths = '${OHIF_BASE}ort/'`);
  for (const js of ai) {
    if (!/\.env\.wasm\.numThreads = 1;/.test(js)) fail('is not pinned to numThreads = 1 (threaded binaries would load)');
    if (!/\.env\.wasm\.proxy = false;/.test(js)) fail('runs with a proxy worker');
    const simd = new RegExp(`"ort-wasm-simd\\.wasm"\\?\\w+\\+"${OHIF_ORT_WASM.replace(/\./g, '\\.')}"`);
    if (!simd.test(js)) fail(`no longer loads ${OHIF_ORT_WASM} for its SIMD build`);
  }
}

/**
 * Marker left in every ndarray copy patchNdarrayNoEval rewrote (checked by
 * assertOhifNoEvalNdarray).
 */
export const NDARRAY_NO_EVAL_MARKER = 'TAMIAS: ndarray views without eval';

/**
 * Drop-in replacement for ndarray 1.0.x `compileConstructor(dtype, dimension)`.
 *
 * Upstream generates each view class (one per dtype and dimension) as source
 * text and compiles it with `new Function`. The OHIF document's CSP has no
 * 'unsafe-eval', so that throws an EvalError the first time anything builds
 * an ndarray: @cornerstonejs/adapters does, for every frame of a DICOM-SEG it
 * loads (`ndarray(view, [Rows, Columns])` before aligning the frame with its
 * source image), and so do the dcmjs copies in the app chunk. "Loading SEG…"
 * then never finishes. This version builds the same views from closures:
 * same constructor signatures (`(a)` for the trivial view, `(a,b,c,d)` for
 * 0-d, `(data, shape, stride, offset)` otherwise), same prototype members
 * (dtype, dimension, size, order, get, set, index, hi, lo, step, transpose,
 * pick, valueOf for 0-d) and the same arithmetic. Fixed-arity fast paths
 * cover the 1-3 dimensional views the SEG loader uses per pixel.
 * `CACHED_CONSTRUCTORS` and `order` are the module's own bindings.
 */
const NDARRAY_NO_EVAL_CONSTRUCTOR = `function compileConstructor(dtype, dimension) {
  /* ${NDARRAY_NO_EVAL_MARKER} (scripts/vendor-ohif.mjs) */
  var useGetters = dtype === "generic";
  if (dimension === -1) {
    var Nil = function (a) { this.data = a; };
    var np = Nil.prototype;
    np.dtype = dtype;
    np.index = function () { return -1; };
    np.size = 0;
    np.dimension = -1;
    np.shape = np.stride = np.order = [];
    np.lo = np.hi = np.transpose = np.step = function () { return new Nil(this.data); };
    np.get = np.set = function () {};
    np.pick = function () { return null; };
    return function (a) { return new Nil(a); };
  }
  if (dimension === 0) {
    var Zero = function (a, d) { this.data = a; this.offset = d; };
    var zp = Zero.prototype;
    var trivial = CACHED_CONSTRUCTORS[dtype][0];
    zp.dtype = dtype;
    zp.index = function () { return this.offset; };
    zp.dimension = 0;
    zp.size = 1;
    zp.shape = zp.stride = zp.order = [];
    zp.lo = zp.hi = zp.transpose = zp.step = function () { return new Zero(this.data, this.offset); };
    zp.pick = function () { return trivial(this.data); };
    zp.valueOf = zp.get = useGetters
      ? function () { return this.data.get(this.offset); }
      : function () { return this.data[this.offset]; };
    zp.set = useGetters
      ? function (v) { return this.data.set(this.offset, v); }
      : function (v) { return (this.data[this.offset] = v); };
    return function (a, b, c, d) { return new Zero(a, d); };
  }
  var n = dimension;
  var ctorList = CACHED_CONSTRUCTORS[dtype];
  var View = function (a, shape, stride, d) {
    this.data = a;
    this.shape = shape;
    this.stride = stride;
    this.offset = d | 0;
  };
  var proto = View.prototype;
  proto.dtype = dtype;
  proto.dimension = n;
  Object.defineProperty(proto, "size", {
    get: function () {
      var s = 1;
      for (var k = 0; k < n; ++k) s *= this.shape[k];
      return s;
    }
  });
  if (n === 1) {
    proto.order = [0];
  } else if (n === 2) {
    Object.defineProperty(proto, "order", {
      get: function () { return Math.abs(this.stride[0]) > Math.abs(this.stride[1]) ? [1, 0] : [0, 1]; }
    });
  } else if (n === 3) {
    Object.defineProperty(proto, "order", {
      get: function () {
        var s0 = Math.abs(this.stride[0]), s1 = Math.abs(this.stride[1]), s2 = Math.abs(this.stride[2]);
        if (s0 > s1) {
          if (s1 > s2) return [2, 1, 0];
          if (s0 > s2) return [1, 2, 0];
          return [1, 0, 2];
        }
        if (s0 > s2) return [2, 0, 1];
        if (s2 > s1) return [0, 1, 2];
        return [0, 2, 1];
      }
    });
  } else {
    Object.defineProperty(proto, "order", { get: order });
  }
  var index;
  if (n === 1) {
    index = function (i0) { return this.offset + this.stride[0] * i0; };
  } else if (n === 2) {
    index = function (i0, i1) { return this.offset + this.stride[0] * i0 + this.stride[1] * i1; };
  } else if (n === 3) {
    index = function (i0, i1, i2) {
      return this.offset + this.stride[0] * i0 + this.stride[1] * i1 + this.stride[2] * i2;
    };
  } else {
    index = function () {
      var x = this.offset;
      for (var k = 0; k < n; ++k) x += this.stride[k] * arguments[k];
      return x;
    };
  }
  proto.index = index;
  if (n === 1) {
    proto.get = useGetters
      ? function (i0) { return this.data.get(this.offset + this.stride[0] * i0); }
      : function (i0) { return this.data[this.offset + this.stride[0] * i0]; };
    proto.set = useGetters
      ? function (i0, v) { return this.data.set(this.offset + this.stride[0] * i0, v); }
      : function (i0, v) { return (this.data[this.offset + this.stride[0] * i0] = v); };
  } else if (n === 2) {
    proto.get = useGetters
      ? function (i0, i1) { return this.data.get(this.offset + this.stride[0] * i0 + this.stride[1] * i1); }
      : function (i0, i1) { return this.data[this.offset + this.stride[0] * i0 + this.stride[1] * i1]; };
    proto.set = useGetters
      ? function (i0, i1, v) { return this.data.set(this.offset + this.stride[0] * i0 + this.stride[1] * i1, v); }
      : function (i0, i1, v) { return (this.data[this.offset + this.stride[0] * i0 + this.stride[1] * i1] = v); };
  } else {
    proto.get = function () {
      var x = index.apply(this, arguments);
      return useGetters ? this.data.get(x) : this.data[x];
    };
    proto.set = function () {
      var x = index.apply(this, arguments);
      var v = arguments[n];
      return useGetters ? this.data.set(x, v) : (this.data[x] = v);
    };
  }
  proto.hi = function () {
    var a = new Array(n);
    for (var k = 0; k < n; ++k) {
      var i = arguments[k];
      a[k] = typeof i !== "number" || i < 0 ? this.shape[k] : i | 0;
    }
    return new View(this.data, a, this.stride.slice(0, n), this.offset);
  };
  proto.lo = function () {
    var b = this.offset, a = this.shape.slice(0, n), c = this.stride.slice(0, n);
    for (var k = 0; k < n; ++k) {
      var i = arguments[k];
      if (typeof i === "number" && i >= 0) {
        var d = i | 0;
        b += c[k] * d;
        a[k] -= d;
      }
    }
    return new View(this.data, a, c, b);
  };
  proto.step = function () {
    var a = this.shape.slice(0, n), b = this.stride.slice(0, n), c = this.offset;
    for (var k = 0; k < n; ++k) {
      var i = arguments[k];
      if (typeof i === "number") {
        var d = i | 0;
        if (d < 0) {
          c += b[k] * (a[k] - 1);
          a[k] = Math.ceil(-a[k] / d);
        } else {
          a[k] = Math.ceil(a[k] / d);
        }
        b[k] *= d;
      }
    }
    return new View(this.data, a, b, c);
  };
  proto.transpose = function () {
    var a = new Array(n), b = new Array(n);
    for (var k = 0; k < n; ++k) {
      var i = arguments[k];
      i = i === undefined ? k : i | 0;
      a[k] = this.shape[i];
      b[k] = this.stride[i];
    }
    return new View(this.data, a, b, this.offset);
  };
  proto.pick = function () {
    var a = [], b = [], c = this.offset;
    for (var k = 0; k < n; ++k) {
      var i = arguments[k];
      if (typeof i === "number" && i >= 0) {
        c = (c + this.stride[k] * i) | 0;
      } else {
        a.push(this.shape[k]);
        b.push(this.stride[k]);
      }
    }
    return ctorList[a.length + 1](this.data, a, b, c);
  };
  return function (data, shape, stride, offset) {
    return new View(data, Array.prototype.slice.call(shape, 0, n), Array.prototype.slice.call(stride, 0, n), offset);
  };
}`;

const NDARRAY_COMPILE_START = 'function compileConstructor(dtype, dimension) {';
const NDARRAY_COMPILE_END = /return procedure\(CACHED_CONSTRUCTORS\[dtype\], order\);?\s*\n[ \t]*\}/;

/**
 * Replace every bundled copy of ndarray's eval-based compileConstructor with
 * NDARRAY_NO_EVAL_CONSTRUCTOR. Throws when a copy is found whose end cannot
 * be located (an ndarray upgrade changed the function), so the build stops
 * instead of shipping a SEG loader that fails at run time.
 */
export function patchNdarrayNoEval(js) {
  if (!js.includes(NDARRAY_COMPILE_START)) return js;
  let out = '';
  let rest = js;
  for (;;) {
    const start = rest.indexOf(NDARRAY_COMPILE_START);
    if (start < 0) break;
    const tail = rest.slice(start);
    const end = NDARRAY_COMPILE_END.exec(tail);
    if (!end || !tail.slice(0, end.index).includes('new Function("CTOR_LIST", "ORDER"')) {
      throw new Error(
        'vendor-ohif: found ndarray compileConstructor but not its upstream body; revisit patchNdarrayNoEval for this OHIF version.'
      );
    }
    out += rest.slice(0, start) + NDARRAY_NO_EVAL_CONSTRUCTOR;
    rest = tail.slice(end.index + end[0].length);
  }
  return out + rest;
}

/**
 * Check the vendored bundles: ndarray is still bundled where the DICOM-SEG
 * loader needs it, and no copy of it compiles code at run time (the OHIF
 * CSP forbids eval). Throws when an OHIF upgrade moved or changed it.
 */
export function assertOhifNoEvalNdarray(bundles) {
  const fail = (why) => {
    throw new Error(`vendor-ohif: ${why}; revisit patchNdarrayNoEval before shipping (DICOM-SEG would fail to load).`);
  };
  const copies = bundles.filter((js) => js.includes('function compileConstructor(dtype, dimension)'));
  if (copies.length === 0) fail('no bundled ndarray found');
  for (const js of copies) {
    if (!js.includes(NDARRAY_NO_EVAL_MARKER)) fail('an ndarray copy was not patched');
    if (/new Function\("(CTOR_LIST|TrivialArray)"/.test(js)) fail('an ndarray copy still compiles views with new Function');
  }
  const segLoader = bundles.filter((js) => js.includes('alignPixelDataWithSourceData') && /\bndarray\(/.test(js));
  if (segLoader.length === 0) fail('the DICOM-SEG loader (@cornerstonejs/adapters) no longer builds ndarrays where expected');
  for (const js of segLoader) if (!js.includes(NDARRAY_NO_EVAL_MARKER)) fail('the DICOM-SEG loader bundle has an unpatched ndarray');
}

/** Rebase root-absolute url(/…) references (fonts) in CSS onto /ohif/. */
export function rebaseCss(css) {
  return css.replace(/url\(\/(?!ohif\/)/g, `url(${OHIF_BASE}`);
}

/* ------------------------------ Tarball fetch ----------------------------- */

/** True when `bytes` matches an npm `sha512-<base64>` integrity string. */
export function verifyIntegrity(bytes, integrity) {
  const m = /^sha512-([A-Za-z0-9+/=]+)$/.exec(String(integrity ?? '').trim());
  if (!m) throw new Error(`Unsupported integrity "${integrity}" (expected sha512-…)`);
  return createHash('sha512').update(bytes).digest('base64') === m[1];
}

function tarString(buf, start, len) {
  const field = buf.subarray(start, start + len);
  const nul = field.indexOf(0);
  return Buffer.from(nul >= 0 ? field.subarray(0, nul) : field).toString('utf8');
}

function tarOctal(buf, start, len) {
  const s = tarString(buf, start, len).trim();
  return s ? parseInt(s, 8) : 0;
}

/**
 * Minimal tar reader (ustar, pax and GNU long names), enough for npm
 * tarballs. Calls `onFile(path, bytes)` for regular files whose path passes
 * `filter`; links and other entry types are skipped.
 */
export function extractTar(tar, { filter = () => true, onFile }) {
  let off = 0;
  let longName = null;
  let paxPath = null;
  while (off + 512 <= tar.length) {
    const header = tar.subarray(off, off + 512);
    if (header.every((b) => b === 0)) break;
    const size = tarOctal(header, 124, 12);
    const type = header[156] === 0 ? '0' : String.fromCharCode(header[156]);
    const prefix = tarString(header, 257, 6).startsWith('ustar') ? tarString(header, 345, 155) : '';
    const name = tarString(header, 0, 100);
    const body = tar.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') {
      const m = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(Buffer.from(body).toString('utf8'));
      paxPath = m ? m[1] : null;
      continue;
    }
    if (type === 'g') continue;
    if (type === 'L') {
      longName = Buffer.from(body).toString('utf8').replace(/\0+$/, '');
      continue;
    }
    const path = paxPath ?? longName ?? (prefix ? `${prefix}/${name}` : name);
    paxPath = null;
    longName = null;
    if ((type === '0' || type === '7') && filter(path)) onFile(path, body);
  }
}

/** Where fetched viewer tarballs and extracted dist/ folders live. */
export function ohifCacheDir(repoRoot) {
  return resolve(process.env.TAMIAS_OHIF_CACHE || join(repoRoot, '.cache', 'ohif'));
}

function npmPack(spec, destDir) {
  const out = execFileSync('npm', ['pack', spec, '--pack-destination', destDir, '--json', '--silent'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    shell: process.platform === 'win32',
  });
  const info = JSON.parse(out);
  return join(destDir, (Array.isArray(info) ? info[0] : info).filename);
}

/**
 * Make sure `<cacheDir>/<version>/dist` holds the verified viewer; return it.
 * Sources, in order: a copy already extracted for this integrity; the
 * `tarballPath` file (TAMIAS_OHIF_TARBALL); a cached tarball; `npm pack`.
 * Every tarball is checked against `pin.integrity` before extraction.
 */
export async function ensureOhifDist({
  pin,
  cacheDir,
  log = console.log,
  pack = npmPack,
  tarballPath = process.env.TAMIAS_OHIF_TARBALL,
}) {
  const versionDir = join(cacheDir, pin.version);
  const distDir = join(versionDir, 'dist');
  const marker = join(versionDir, '.integrity');
  if ((await exists(marker)) && (await readFile(marker, 'utf8')).trim() === pin.integrity && (await exists(distDir))) {
    return distDir;
  }
  await mkdir(cacheDir, { recursive: true });
  const cachedTgz = join(cacheDir, `${pin.package.replace(/^@/, '').replace('/', '-')}-${pin.version}.tgz`);
  let tgzPath = tarballPath ? resolve(tarballPath) : cachedTgz;
  if (!tarballPath && !(await exists(cachedTgz))) {
    log(`vendor-ohif: fetching ${pin.package}@${pin.version} with npm pack`);
    const packed = pack(`${pin.package}@${pin.version}`, cacheDir);
    if (resolve(packed) !== cachedTgz) await rename(packed, cachedTgz);
    tgzPath = cachedTgz;
  }
  const tgz = await readFile(tgzPath);
  if (!verifyIntegrity(tgz, pin.integrity)) {
    if (!tarballPath) await rm(cachedTgz, { force: true });
    throw new Error(`${tgzPath} does not match the pinned integrity of ${pin.package}@${pin.version}`);
  }
  log(`vendor-ohif: extracting dist/ from ${tgzPath}`);
  const staging = `${versionDir}.tmp-${process.pid}`;
  await rm(staging, { recursive: true, force: true });
  const files = [];
  extractTar(gunzipSync(tgz), {
    filter: (p) => p.startsWith('package/dist/') && !p.split('/').includes('..'),
    onFile: (p, bytes) => files.push([p.slice('package/'.length), bytes]),
  });
  if (!files.some(([p]) => p === 'dist/index.html')) throw new Error('The viewer tarball has no dist/index.html');
  for (const [p, bytes] of files) {
    const dest = join(staging, p);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, bytes);
  }
  await writeFile(join(staging, '.integrity'), pin.integrity);
  await rm(versionDir, { recursive: true, force: true });
  await rename(staging, versionDir);
  return distDir;
}

/* -------------------------------- Vendoring ------------------------------- */

async function walk(dir, root, out) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const abs = join(dir, entry.name);
    if (entry.isDirectory()) await walk(abs, root, out);
    else out.push(relative(root, abs));
  }
  return out;
}

async function exists(p) {
  try {
    await stat(p);
    return true;
  } catch {
    return false;
  }
}

/** The viewer pin from package.json: `{ package, version, integrity }`. */
export async function readOhifPin(repoRoot) {
  const pkg = JSON.parse(await readFile(join(repoRoot, 'package.json'), 'utf8'));
  const pin = pkg.ohifViewer;
  if (!pin?.package || !pin.version || !pin.integrity) throw new Error('package.json has no "ohifViewer" pin');
  return pin;
}

export async function vendorOhif({ repoRoot, outDir, log = console.log, srcDir: givenSrcDir }) {
  const pin = await readOhifPin(repoRoot);
  const srcDir = givenSrcDir ?? (await ensureOhifDist({ pin, cacheDir: ohifCacheDir(repoRoot), log }));
  const stampPath = join(outDir, '.tamias-vendor.json');
  // The copy is redone whenever the pin or this script changes.
  const scriptHash = createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex').slice(0, 16);
  const stamp = { ohifVersion: pin.version, integrity: pin.integrity, vendorScript: scriptHash };

  let upToDate = false;
  if (await exists(stampPath)) {
    try {
      const prev = JSON.parse(await readFile(stampPath, 'utf8'));
      upToDate = ['ohifVersion', 'integrity', 'vendorScript'].every((k) => prev[k] === stamp[k]);
    } catch {
      upToDate = false;
    }
  }

  if (!upToDate) {
    log(`vendor-ohif: copying ${pin.package}@${pin.version} → ${relative(repoRoot, outDir)}/`);
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    const files = await walk(srcDir, srcDir, []);
    const bundles = [];
    let kept = 0;
    for (const rel of files) {
      if (shouldPrune(rel) || rel === 'index.html') continue;
      const dest = join(outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      if (rel.endsWith('.js') && !rel.includes(sep)) {
        const js = patchNdarrayNoEval(rewriteOhifAiAssets(rebaseWebpackPublicPath(await readFile(join(srcDir, rel), 'utf8'))));
        bundles.push(js);
        await writeFile(dest, js);
      } else if (rel.endsWith('.css')) {
        await writeFile(dest, rebaseCss(await readFile(join(srcDir, rel), 'utf8')));
      } else {
        await cp(join(srcDir, rel), dest);
      }
      kept++;
    }
    assertOhifOrtRuntime(bundles);
    assertOhifNoEvalNdarray(bundles);
    log(`vendor-ohif: ${kept} files kept, ${files.length - kept} pruned`);
  }

  const html = await readFile(join(srcDir, 'index.html'), 'utf8');
  await writeFile(join(outDir, 'index.html'), rewriteOhifIndexHtml(html, { csp: buildOhifCsp() }));
  await cp(join(repoRoot, 'ohif', 'tamias-boot.js'), join(outDir, 'tamias-boot.js'));
  await cp(join(repoRoot, 'ohif', 'app-config.js'), join(outDir, 'app-config.js'));
  await cp(join(repoRoot, 'ohif', 'tamias-theme.css'), join(outDir, 'tamias-theme.css'));
  await writeFile(stampPath, JSON.stringify(stamp, null, 2));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const outDir = resolve(repoRoot, process.argv[2] ?? join('public', 'ohif'));
  vendorOhif({ repoRoot, outDir }).catch((err) => {
    process.stderr.write(`vendor-ohif: ${err.stack ?? err}\n`);
    process.exit(1);
  });
}
