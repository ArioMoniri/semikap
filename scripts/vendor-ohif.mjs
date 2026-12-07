#!/usr/bin/env node
/**
 * Vendor the prebuilt OHIF viewer into the TAMIAS build.
 *
 * TAMIAS embeds OHIF (the `@ohif/app` production `dist/`) in a same-origin
 * iframe at `/ohif/`. The package is a pinned devDependency; this script copies
 * its `dist/` into `public/ohif/` so that:
 *   - `vite dev` serves it from the public dir, and
 *   - `vite build` copies it to `dist/ohif/`.
 * `public/ohif/` is gitignored — the ~30 MB viewer is never committed.
 *
 * What it changes on the way:
 *   - index.html: every root-absolute path is rebased to /ohif/, inline
 *     scripts are replaced by ohif/tamias-boot.js (strict CSP, no
 *     'unsafe-inline'; it also serves in-memory local-study manifests), OHIF's own PWA manifest/icons are dropped, and a CSP
 *     meta tag is injected that only allows self, blob:, data:, WASM and the
 *     IDC DICOMweb proxy.
 *   - init-service-worker.js is dropped: it unregisters EVERY service worker
 *     on the origin, which would kill the TAMIAS PWA worker.
 *   - app-config.js is replaced by the TAMIAS-owned ohif/app-config.js.
 *   - Payload TAMIAS never uses is pruned (see shouldPrune): source maps,
 *     OHIF's service worker, OIDC client, Google adapter, and the 136 MB
 *     onnxruntime copy behind OHIF's optional AI-assisted labelmap tool
 *     (TAMIAS runs its own models with its own onnxruntime-web).
 *
 * Usage: node scripts/vendor-ohif.mjs [outDir]   (default: public/ohif)
 * Idempotent: the copy is skipped when the stamp matches the installed
 * @ohif/app version; config + index.html are always rewritten (cheap).
 */

import { cp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const OHIF_BASE = '/ohif/';
export const IDC_PROXY_ORIGIN = 'https://proxy.imaging.datacommons.cancer.gov';

/**
 * Content-Security-Policy for the OHIF document.
 *
 * - script-src 'self' 'wasm-unsafe-eval': OHIF's codecs (OpenJPEG, CharLS,
 *   libjpeg-turbo, HTJ2K) and VTK compile WebAssembly; no 'unsafe-eval' and no
 *   'unsafe-inline' — the two inline scripts in OHIF's index.html are moved
 *   into tamias-boot.js.
 * - style-src 'unsafe-inline': OHIF (React + Tailwind + VTK canvases) sets
 *   style attributes and injects <style> elements at runtime; there is no
 *   nonce mechanism in the prebuilt bundle. Styles cannot exfiltrate with
 *   connect/img/font locked to self.
 * - worker-src blob:: cornerstone spins up decode/compute workers, some via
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

/** Files and folders of @ohif/app/dist that TAMIAS does not ship. */
export function shouldPrune(relPath) {
  const p = relPath.split(sep).join('/');
  if (p.endsWith('.map')) return true;
  if (p.startsWith('ort/')) return true;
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

/** Rebase root-absolute url(/…) references (fonts) in CSS onto /ohif/. */
export function rebaseCss(css) {
  return css.replace(/url\(\/(?!ohif\/)/g, `url(${OHIF_BASE}`);
}

async function walk(dir, root, out) {
  const { readdir } = await import('node:fs/promises');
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

export async function vendorOhif({ repoRoot, outDir, log = console.log }) {
  const require = createRequire(join(repoRoot, 'package.json'));
  const pkgJsonPath = require.resolve('@ohif/app/package.json');
  const pkg = JSON.parse(await readFile(pkgJsonPath, 'utf8'));
  const srcDir = join(dirname(pkgJsonPath), 'dist');
  const stampPath = join(outDir, '.tamias-vendor.json');
  const stamp = { ohifVersion: pkg.version, vendorScript: 3 };

  let upToDate = false;
  if (await exists(stampPath)) {
    try {
      const prev = JSON.parse(await readFile(stampPath, 'utf8'));
      upToDate = prev.ohifVersion === stamp.ohifVersion && prev.vendorScript === stamp.vendorScript;
    } catch {
      upToDate = false;
    }
  }

  if (!upToDate) {
    log(`vendor-ohif: copying @ohif/app@${pkg.version} → ${relative(repoRoot, outDir)}/`);
    await rm(outDir, { recursive: true, force: true });
    await mkdir(outDir, { recursive: true });
    const files = await walk(srcDir, srcDir, []);
    let kept = 0;
    for (const rel of files) {
      if (shouldPrune(rel) || rel === 'index.html') continue;
      const dest = join(outDir, rel);
      await mkdir(dirname(dest), { recursive: true });
      if (rel.endsWith('.js') && !rel.includes('/')) {
        const js = await readFile(join(srcDir, rel), 'utf8');
        await writeFile(dest, rebaseWebpackPublicPath(js));
      } else if (rel.endsWith('.css')) {
        await writeFile(dest, rebaseCss(await readFile(join(srcDir, rel), 'utf8')));
      } else {
        await cp(join(srcDir, rel), dest);
      }
      kept++;
    }
    log(`vendor-ohif: ${kept} files kept, ${files.length - kept} pruned`);
  }

  const html = await readFile(join(srcDir, 'index.html'), 'utf8');
  await writeFile(join(outDir, 'index.html'), rewriteOhifIndexHtml(html, { csp: buildOhifCsp() }));
  await cp(join(repoRoot, 'ohif', 'tamias-boot.js'), join(outDir, 'tamias-boot.js'));
  await cp(join(repoRoot, 'ohif', 'app-config.js'), join(outDir, 'app-config.js'));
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
