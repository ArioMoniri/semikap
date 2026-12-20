#!/usr/bin/env node
/**
 * Production static server for TAMIAS.
 *
 * - Serves the prebuilt `dist/` directory.
 * - Sets the COOP/COEP headers required for SharedArrayBuffer (multi-threaded
 *   WASM in onnxruntime-web).
 * - Picks a default port (5180); if it's already in use, walks upward to the
 *   next free one and prints the chosen port to stdout.
 * - SPA fallback: any path that doesn't match a file falls back to index.html.
 * - Sends the `.br` / `.gz` copy the build wrote beside a file when the
 *   request's Accept-Encoding allows it (scripts/static-encoding.mjs), and
 *   single byte ranges of the original file.
 *
 * Usage:
 *   node scripts/serve.mjs                # PORT=5180, HOST=0.0.0.0
 *   PORT=8080 HOST=127.0.0.1 node scripts/serve.mjs
 *
 * The chosen port is printed as the literal line:
 *   TAMIAS_PORT=<port>
 * to make it parseable from process supervisors (systemd, pm2, Docker logs).
 */

import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENCODINGS, copyChecker, isCompressible, parseRange, pickEncoding } from './static-encoding.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = resolve(__filename, '..');
// TAMIAS_DIST: another build folder (tests/static-encoding.test.ts serves a made-up one).
const ROOT = resolve(process.env.TAMIAS_DIST ?? resolve(__dirname, '..', 'dist'));

const HOST = process.env.HOST ?? '0.0.0.0';
const DEFAULT_PORT = Number.parseInt(process.env.PORT ?? '5180', 10);
const MAX_PORT_PROBES = 50;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.xml': 'application/xml; charset=utf-8',
  '.jsonc': 'application/json; charset=utf-8',
};

function setBaseHeaders(res) {
  // Required to enable SharedArrayBuffer / multi-threaded WASM.
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  // Sensible defaults; the in-page CSP is the authoritative one.
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'interest-cohort=()');
}

/** Whether a file's .br/.gz copies were made from its current content (the build's manifest). */
const copiesCurrent = copyChecker(ROOT);

/** The precompressed copies beside a file, if they are current: [{ name, path, size }]. */
async function variantsOf(filePath, fileStat) {
  if (!isCompressible(filePath)) return [];
  // A file changed after the build: its copies are out of date.
  if (!(await copiesCurrent(filePath, fileStat))) return [];
  const out = [];
  for (const { name, suffix } of ENCODINGS) {
    try {
      const s = await stat(filePath + suffix);
      if (s.isFile()) out.push({ name, path: filePath + suffix, size: s.size });
    } catch {
      // no copy for this encoding
    }
  }
  return out;
}

/** Send `path` (or its bytes start..end), or nothing for HEAD. */
function send(req, res, path, range) {
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(path, range ?? {});
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

async function tryServe(filePath, req, res) {
  try {
    const s = await stat(filePath);
    if (!s.isFile()) return false;
    const ext = extname(filePath).toLowerCase();
    res.setHeader('Content-Type', MIME[ext] ?? 'application/octet-stream');
    if (ext === '.wasm' || ext === '.js' || ext === '.css') {
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (ext === '.html' || ext === '.webmanifest') {
      res.setHeader('Cache-Control', 'no-cache');
    }
    const variants = await variantsOf(filePath, s);
    if (variants.length) res.setHeader('Vary', 'Accept-Encoding');
    // A range is of the file itself, never of a compressed copy. A Range
    // header it cannot use (several ranges, another unit) is ignored: the
    // whole response, compressed as usual.
    const range = parseRange(req.headers.range, s.size);
    const encoding = range ? null : pickEncoding(req.headers['accept-encoding'], variants.map((v) => v.name));
    if (encoding) {
      const v = variants.find((x) => x.name === encoding);
      res.statusCode = 200;
      res.setHeader('Content-Encoding', encoding);
      res.setHeader('Content-Length', v.size);
      send(req, res, v.path);
      return true;
    }
    res.setHeader('Accept-Ranges', 'bytes');
    if (range === 'unsatisfiable') {
      res.statusCode = 416;
      res.setHeader('Content-Range', `bytes */${s.size}`);
      res.end();
      return true;
    }
    if (range) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${s.size}`);
      res.setHeader('Content-Length', range.end - range.start + 1);
      send(req, res, filePath, range);
      return true;
    }
    res.statusCode = 200;
    res.setHeader('Content-Length', s.size);
    send(req, res, filePath);
    return true;
  } catch {
    return false;
  }
}

const server = createServer((req, res) => {
  handle(req, res).catch(() => {
    // Never let one request take the server down: answer 500 and go on.
    if (!res.headersSent) {
      res.statusCode = 500;
      res.end('Internal server error');
    } else res.destroy();
  });
});

async function handle(req, res) {
  setBaseHeaders(res);

  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);

  // Lightweight health endpoint for Kubernetes / Docker / load-balancer probes.
  // Cheap (no disk read) and bypasses the SPA fallback so a 200 here means the
  // process is alive and the event loop is responsive — not just that any path
  // returns the static index.html.
  if (url.pathname === '/healthz') {
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify({ status: 'ok', uptime: process.uptime() }));
    return;
  }

  // Defend against path traversal: resolve and require the result to start
  // with the dist root + separator.
  let requested;
  try {
    requested = decodeURIComponent(url.pathname);
  } catch {
    // Not valid percent-encoding (`/%E0%A4%A`): no file has that name.
    res.statusCode = 400;
    res.end('Bad request');
    return;
  }
  const safe = normalize(requested).replace(/^[\\/]+/, '');
  const candidate = resolve(ROOT, safe);
  if (!candidate.startsWith(ROOT + sep) && candidate !== ROOT) {
    res.statusCode = 400;
    res.end('Bad request');
    return;
  }

  // Try the exact file, then index.html for directories, then SPA fallback.
  // The embedded OHIF viewer (/ohif/…, vendored by scripts/vendor-ohif.mjs)
  // is its own SPA with its own index.html.
  // /ohif/__tamias__/ is the shell's in-memory namespace (local-study
  // manifests, OHIF AI model URLs held in Cache Storage): always 404 here, so
  // a cache miss can never be filled with an HTML page.
  if (requested.startsWith('/ohif/__tamias__/')) {
    res.statusCode = 404;
    res.end('Not found');
    return;
  }
  if (await tryServe(candidate, req, res)) return;
  if (await tryServe(join(candidate, 'index.html'), req, res)) return;
  if (requested === '/ohif' || requested.startsWith('/ohif/')) {
    if (await tryServe(join(ROOT, 'ohif', 'index.html'), req, res)) return;
  }
  if (await tryServe(join(ROOT, 'index.html'), req, res)) return;

  res.statusCode = 404;
  res.end('Not found');
}

function listenOn(port, attempts) {
  return new Promise((resolveListen, rejectListen) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      if (err.code === 'EADDRINUSE' && attempts > 0) {
        const next = port + 1;
        process.stderr.write(`port ${port} in use, trying ${next}…\n`);
        listenOn(next, attempts - 1).then(resolveListen, rejectListen);
      } else {
        rejectListen(err);
      }
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolveListen(port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

(async () => {
  try {
    await stat(join(ROOT, 'index.html'));
  } catch {
    process.stderr.write(
      `error: dist/index.html not found at ${ROOT}\n` +
        `       run "npm run build" before "npm start".\n`
    );
    process.exit(2);
  }

  try {
    const port = await listenOn(DEFAULT_PORT, MAX_PORT_PROBES);
    const host = HOST === '0.0.0.0' ? 'localhost' : HOST;
    process.stdout.write(`TAMIAS_PORT=${port}\n`);
    process.stdout.write(`Serving dist/ on http://${host}:${port}\n`);
    process.stdout.write(`(bind: ${HOST}:${port}, COOP/COEP enabled)\n`);
  } catch (err) {
    process.stderr.write(
      `error: could not bind any port in [${DEFAULT_PORT}, ${DEFAULT_PORT + MAX_PORT_PROBES}]: ${err.message}\n`
    );
    process.exit(1);
  }
})();

const shutdown = (sig) => () => {
  process.stderr.write(`\nreceived ${sig}, shutting down\n`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
};
process.on('SIGINT', shutdown('SIGINT'));
process.on('SIGTERM', shutdown('SIGTERM'));
