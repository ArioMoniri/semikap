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
