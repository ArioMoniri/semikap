/**
 * Precompressed static files (#163), shared by scripts/precompress.mjs (writes
 * them after `vite build`) and scripts/serve.mjs (serves them).
 *
 * Beside each compressible file of dist/ the build writes `<file>.br` and
 * `<file>.gz` when they are smaller. The server sends one of them when the
 * request's Accept-Encoding allows it, with the original file's Content-Type,
 * `Content-Encoding` and `Vary: Accept-Encoding`. A request with a Range
 * header always gets the original bytes: a range is of the file, not of a
 * compressed copy. Files that are already compressed (images, the `.gz`
 * examples, fonts) are left alone.
 *
 * The service worker never lists the copies: its precache globs match the
 * original extensions only, and it is generated before they are written.
 *
 * Which copies are current is told by content, not by file times: the build
 * writes MANIFEST (each compressed file's size and SHA-256 when its copies
 * were made), and the server sends a copy only while its file still has that
 * size and hash. Copying dist/ in a way that resets times (a CI artifact,
 * `cp -r`) keeps the copies in use; a file edited after the build does not.
 */

/** Written at the root of the folder by precompressDir. */
export const MANIFEST = 'precompressed.json';
const MANIFEST_SCHEMA = 'tamias.precompressed.v1';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const relKey = (root, path) => relative(root, path).split(sep).join('/');

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { extname, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants as zlib, gzip } from 'node:zlib';

/** Text and code that compress well. WASM too: kept only where the copy is smaller. */
export const COMPRESSIBLE = new Set([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.json',
  '.webmanifest',
  '.svg',
  '.txt',
  '.xml',
  '.jsonc',
  '.wasm',
  '.ico',
  '.ttf',
]);

/** The encodings written, in the order the server prefers them, with their file suffix. */
export const ENCODINGS = /** @type {const} */ ([
  { name: 'br', suffix: '.br' },
  { name: 'gzip', suffix: '.gz' },
]);

/** Smaller than this, a file is sent as it is. */
export const MIN_BYTES = 1024;

/** A copy is kept only when it saves at least this share of the bytes. */
const MIN_SAVING = 0.1;

/** Whether a dist/ path is one the build compresses (source maps are not sent to users). */
export function isCompressible(path) {
  return COMPRESSIBLE.has(extname(path).toLowerCase());
}

/**
 * The encoding to send, from a request's Accept-Encoding and the encodings
 * that exist for the file: the server's order (br, then gzip) among those
 * the client accepts with q > 0, `*` included. null: send the file as it is.
 */
export function pickEncoding(acceptEncoding, available) {
  if (!acceptEncoding || available.length === 0) return null;
  const q = new Map();
  for (const part of String(acceptEncoding).split(',')) {
    const [raw, ...params] = part.toLowerCase().split(';');
    const token = raw.trim();
    if (!token) continue;
    let weight = 1;
    for (const p of params) {
      const m = /^\s*q\s*=\s*([0-9.]+)\s*$/.exec(p);
      if (m) weight = Number.parseFloat(m[1]);
    }
    q.set(token, Number.isFinite(weight) ? weight : 0);
  }
  const accepted = (name) => (q.has(name) ? q.get(name) > 0 : q.has('*') && q.get('*') > 0);
  return ENCODINGS.map((e) => e.name).find((name) => available.includes(name) && accepted(name)) ?? null;
}

/**
 * A Range header for a file of `size` bytes: one satisfiable range
 * ({start, end}, end inclusive), 'unsatisfiable' (send 416), or null (no
 * usable range: send the whole file, as RFC 9110 allows for several ranges
 * or a header it does not understand).
 */
export function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = Number.parseInt(m[2], 10);
    if (n === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number.parseInt(m[1], 10);
  const end = m[2] === '' ? size - 1 : Math.min(Number.parseInt(m[2], 10), size - 1);
  if (start >= size) return 'unsatisfiable';
  if (end < start) return null;
  return { start, end };
}

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);

/**
 * Brotli's best quality costs about a second per MB; the few multi-MB files
 * (the viewer's main bundle, the ONNX Runtime binary) get quality 9, which is
 * within a few percent of it at a fraction of the build time.
 */
const BEST_QUALITY_UP_TO = 1024 * 1024;

/** The compressed bytes of one file, per encoding. */
function compress(name, bytes) {
  if (name === 'br') {
    return brotli(bytes, {
      params: {
        [zlib.BROTLI_PARAM_QUALITY]: bytes.length <= BEST_QUALITY_UP_TO ? zlib.BROTLI_MAX_QUALITY : 9,
        [zlib.BROTLI_PARAM_LGWIN]: 24,
        [zlib.BROTLI_PARAM_SIZE_HINT]: bytes.length,
      },
    });
  }
  return gz(bytes, { level: zlib.Z_BEST_COMPRESSION });
}

async function* filesUnder(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* filesUnder(path);
    else if (entry.isFile()) yield path;
  }
}

/**
 * Write `.br` and `.gz` beside every compressible file under `dir` that is at
 * least MIN_BYTES, keeping a copy only when it is at least 10% smaller.
 * Returns the totals, for the build log.
 */
export async function precompressDir(dir, { concurrency = 8 } = {}) {
  const files = [];
  for await (const path of filesUnder(dir)) if (isCompressible(path)) files.push(path);
  const totals = { files: 0, bytes: 0, br: 0, gzip: 0 };
  /** For MANIFEST: the files that got a copy, as they were when it was made. */
  const made = {};
  let next = 0;
  const worker = async () => {
    while (next < files.length) {
      const path = files[next++];
      const { size } = await stat(path);
      if (size < MIN_BYTES) continue;
      const bytes = await readFile(path);
      totals.files++;
      totals.bytes += size;
      let kept = false;
      for (const { name, suffix } of ENCODINGS) {
        const out = await compress(name, bytes);
        if (out.length <= size * (1 - MIN_SAVING)) {
          await writeFile(path + suffix, out);
          totals[name] += out.length;
          kept = true;
        } else totals[name] += size;
      }
      if (kept) made[relKey(dir, path)] = { size, sha256: sha256(bytes) };
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  const sorted = Object.fromEntries(Object.keys(made).sort().map((k) => [k, made[k]]));
  await writeFile(join(dir, MANIFEST), JSON.stringify({ schema: MANIFEST_SCHEMA, files: sorted }));
  return totals;
}

/**
 * For the server: whether the copies beside a file of `root` are current,
 * that is, the file still has the size and SHA-256 MANIFEST recorded. The
 * hash is worked out once per file (again only if its size or time changes).
 * Without a MANIFEST no copy is sent.
 */
export function copyChecker(root) {
  let files = {};
  try {
    const m = JSON.parse(readFileSync(join(root, MANIFEST), 'utf8'));
    if (m?.schema === MANIFEST_SCHEMA && m.files && typeof m.files === 'object') files = m.files;
  } catch {
    // no manifest: no copies
  }
  const known = new Map();
  return async function copiesCurrent(path, fileStat) {
    const want = files[relKey(root, path)];
    if (!want || want.size !== fileStat.size) return false;
    const seen = known.get(path);
    if (seen && seen.size === fileStat.size && seen.mtimeMs === fileStat.mtimeMs) return seen.hash === want.sha256;
    const hash = sha256(await readFile(path));
    known.set(path, { size: fileStat.size, mtimeMs: fileStat.mtimeMs, hash });
    return hash === want.sha256;
  };
}
