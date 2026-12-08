/**
 * The list behind Settings › Storage › "Make available offline": the files the
 * service worker only caches on first use (the OHIF viewer, the ONNX Runtime
 * WebAssembly binary and the Transformers.js chunks), with their sizes. The
 * build writes it to dist/offline-pack.json (vite.config.ts) and the shell
 * precaches that small file, so Settings can show the size and what is cached
 * while offline. Paths are relative to the app base; every file is on the
 * app's own origin.
 *
 * Left out: source maps, OHIF's own ONNX Runtime (ohif/ort/, only for the
 * viewer's optional AI tools, which need their own model files anyway) and the
 * DICOM microscopy viewer (pathology uses TAMIAS's own slide viewer).
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/** @typedef {{ url: string, size: number }} PackFile */
/** @typedef {{ viewer: PackFile[], runtime: PackFile[], foundation: PackFile[] }} OfflinePack */

const VIEWER_SKIP = [/\.map$/, /^ort\//, /^dicom-microscopy-viewer\//];
const RUNTIME = /^ort-wasm[\w.-]*\.wasm$/;
const FOUNDATION = /^(transformers\.web|tjs-engine)-[\w-]+\.js$/;

/** @param {string} dir @returns {string[]} paths relative to dir, with forward slashes */
function walk(dir) {
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const out = [];
  const visit = (/** @type {string} */ d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) visit(p);
      else out.push(relative(dir, p).split(sep).join('/'));
    }
  };
  visit(dir);
  return out.sort();
}

/**
 * @param {{ ohifDir: string, assetsDir: string }} dirs
 * @returns {OfflinePack}
 */
export function buildOfflinePack({ ohifDir, assetsDir }) {
  const size = (/** @type {string} */ p) => statSync(p).size;
  const viewer = walk(ohifDir)
    .filter((rel) => !VIEWER_SKIP.some((re) => re.test(rel)))
    .map((rel) => ({ url: `ohif/${rel}`, size: size(join(ohifDir, rel)) }));
  const assets = walk(assetsDir).filter((rel) => !rel.includes('/'));
  const pick = (/** @type {RegExp} */ re) =>
    assets.filter((name) => re.test(name)).map((name) => ({ url: `assets/${name}`, size: size(join(assetsDir, name)) }));
  return { viewer, runtime: pick(RUNTIME), foundation: pick(FOUNDATION) };
}

/** What "Make available offline" may download at most: about 77 MB today. */
export const PACK_BUDGET = { maxBytes: 90_000_000, maxRuntimeWasm: 1 };

/**
 * Why the pack is over budget, or [] when it is not. The build fails on any,
 * so a second ONNX Runtime binary (a WebGPU build, say) cannot slip in unnoticed.
 * @param {OfflinePack} pack
 * @returns {string[]}
 */
export function packBudgetProblems(pack, budget = PACK_BUDGET) {
  /** @type {string[]} */
  const problems = [];
  const total = [...pack.viewer, ...pack.runtime, ...pack.foundation].reduce((s, f) => s + f.size, 0);
  const mb = (/** @type {number} */ n) => `${(n / 1_000_000).toFixed(1)} MB`;
  if (total > budget.maxBytes) problems.push(`The offline download is ${mb(total)}, over the ${mb(budget.maxBytes)} budget.`);
  const wasm = pack.runtime.filter((f) => /(^|\/)ort-wasm[^/]*\.wasm$/.test(f.url));
  if (wasm.length > budget.maxRuntimeWasm) {
    problems.push(`The offline download has ${wasm.length} ONNX Runtime binaries (${wasm.map((f) => f.url).join(', ')}); expected at most ${budget.maxRuntimeWasm}.`);
  }
  return problems;
}
