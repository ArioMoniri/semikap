#!/usr/bin/env node
/**
 * Write `.br` and `.gz` copies beside the compressible files of dist/ (#163),
 * for scripts/serve.mjs to send by Accept-Encoding (scripts/static-encoding.mjs).
 * Runs after `vite build` in `npm run build`.
 *
 * Skipped in the desktop build (Tauri sets TAURI_ENV_PLATFORM for its
 * beforeBuildCommand): the app embeds every file of dist/ and serves them
 * itself, so the copies would only make it bigger.
 *
 * Usage: node scripts/precompress.mjs [dir]   (default: dist)
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { precompressDir } from './static-encoding.mjs';

if (process.env.TAURI_ENV_PLATFORM) {
  process.stdout.write('precompress: skipped for the desktop build\n');
} else {
  const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
  const dir = resolve(root, process.argv[2] ?? 'dist');
  const t0 = Date.now();
  const t = await precompressDir(dir);
  const mb = (n) => `${(n / 1024 / 1024).toFixed(2)} MB`;
  process.stdout.write(
    `precompress: ${t.files} files, ${mb(t.bytes)} -> br ${mb(t.br)}, gzip ${mb(t.gzip)} (${((Date.now() - t0) / 1000).toFixed(1)} s)\n`
  );
}
