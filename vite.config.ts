import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connect, Plugin } from 'vite';
import { ohifRuntimeCaching } from './scripts/ohif-sw-routes.mjs';
import { buildOfflinePack, packBudgetProblems } from './scripts/offline-pack.mjs';
import { configuredDicomwebServers, withDicomwebConnectSources } from './scripts/dicomweb-servers.mjs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf-8')) as {
  version: string;
};

// COOP/COEP headers are required for SharedArrayBuffer (multi-threaded WASM in
// onnxruntime-web). They're set during dev/preview here. For static hosting
// (e.g. GitHub Pages) we additionally ship coi-serviceworker as a fallback so
// the app can self-promote to a cross-origin-isolated context.
const crossOriginIsolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

/**
 * The embedded OHIF viewer (public/ohif/, vendored by scripts/vendor-ohif.mjs)
 * is its own single-page app: any /ohif/<route> that is not a file must serve
 * /ohif/index.html instead of the TAMIAS index.html. /ohif/__tamias__/ is the
 * shell's in-memory namespace (local-study manifests, OHIF AI model URLs in
 * Cache Storage): never a file, never the SPA page, always 404 on the wire.
 */
function ohifSpaFallback(): Plugin {
  const publicOhif = join(process.cwd(), 'public', 'ohif');
  const middleware: Connect.NextHandleFunction = (req, res, next) => {
    const url = req.url ?? '';
    const path = url.split('?')[0] ?? '';
    if (path.startsWith('/ohif/__tamias__/')) {
      res.statusCode = 404;
      res.end('Not found');
      return;
    }
    if (path === '/ohif' || path.startsWith('/ohif/')) {
      const rel = decodeURIComponent(path.slice('/ohif'.length)).replace(/^\/+/, '');
      const file = join(publicOhif, rel);
      const isFile = rel !== '' && file.startsWith(publicOhif) && existsSync(file) && statSync(file).isFile();
      if (!isFile) req.url = '/ohif/index.html';
    }
    next();
  };
  return {
    name: 'tamias-ohif-spa-fallback',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

/**
 * dist/offline-pack.json: the files Settings › Storage › "Make available
 * offline" fetches (scripts/offline-pack.mjs). Written in writeBundle, before
 * the PWA plugin's closeBundle generates the service worker, so the list
 * itself is precached.
 */
function offlinePack(): Plugin {
  let outDir = 'dist';
  return {
    name: 'tamias-offline-pack',
    apply: 'build',
    configResolved(config) {
      outDir = config.build.outDir;
    },
    writeBundle() {
      const pack = buildOfflinePack({ ohifDir: join(outDir, 'ohif'), assetsDir: join(outDir, 'assets') });
      const problems = packBudgetProblems(pack);
      if (problems.length) this.error(problems.join(' '));
      writeFileSync(join(outDir, 'offline-pack.json'), JSON.stringify(pack));
    },
  };
}

// DICOMweb servers of a self-hosted deployment (A3, docs/DEPLOY.md); none in the public build.
const dicomwebServers = configuredDicomwebServers(process.env, (f) => readFileSync(f, 'utf-8'));

/** Adds the configured servers' origins to connect-src of index.html's CSP. */
function dicomwebCsp(): Plugin {
  return {
    name: 'tamias-dicomweb-csp',
    transformIndexHtml: { order: 'pre', handler: (html) => withDicomwebConnectSources(html, dicomwebServers) },
  };
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
    __TAMIAS_DICOMWEB_SERVERS__: JSON.stringify(dicomwebServers),
  },
  plugins: [
    dicomwebCsp(),
    ohifSpaFallback(),
    react(),
    offlinePack(),
    VitePWA({
      // "prompt": a new version's service worker installs and then waits. The
      // app shows "Update ready" in the status bar and only "Reload now" lets
      // it take over (src/lib/offline/sw-update.ts). With "autoUpdate" the page
      // reloaded by itself 1 to 2 s after a new build was found, and the open
      // study was gone (issue #138, B-05).
      registerType: 'prompt',
      // The app registers the worker itself (src/components/UpdatePrompt.tsx).
      injectRegister: false,
      strategies: 'generateSW',
      // The icons and coi-serviceworker.min.js in public/ are precached by
      // workbox.globPatterns below; listing them here too (or the manifest
      // icons) put each in the precache twice.
      includeManifestIcons: false,
      manifest: {
        name: 'TAMIAS — Transparent locAl Medical Image AnalysiS',
        short_name: 'TAMIAS',
        description:
          'Browser-only medical image analysis. Runs ONNX models on local DICOM/NIfTI files via WebGPU. No upload.',
        theme_color: '#0b1d3a',
        background_color: '#ffffff',
        display: 'standalone',
        start_url: '/',
        scope: '/',
        // The vector favicon scales to every size; the PNGs are for launchers
        // that need bitmaps, and the maskable one keeps the mark in the safe zone.
        icons: [
          { src: 'favicon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' },
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          { src: 'pwa-maskable-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // A first install takes control of the page that installed it, so the
        // viewer and model runtime it fetches are cached from the first visit.
        // (autoUpdate used to turn this on; an update still waits, see above.)
        clientsClaim: true,
        skipWaiting: false,
        // The `.br` / `.gz` copies scripts/precompress.mjs writes are never listed:
        // they are written after this worker, and no pattern here matches them.
        // Precache only the small, always-needed shell. WASM (25+ MB ORT
        // bundle) and large model files are deliberately fetched on demand
        // via runtimeCaching, so the first install pays only ~1 MB.
        // The JPEG 2000 decoder (OpenJPEG, about 260 KB) and LittleCMS (about
        // 316 KB) are the WASM files precached, so JPEG 2000 slides open and
        // slide colour profiles work offline from the first visit.
        // The example study that ships with the app (the NIfTI named in
        // src/lib/fs/shipped-example.ts; today examples/real/chest_ct.nii.gz,
        // about 2.4 MB) is precached, whatever its name, and the example tissue
        // slide by its name; the example models and toy-demo files are inside JS
        // chunks or PNGs. The study still needs the viewer,
        // and the models the ORT binary: Settings › "Make available offline"
        // fetches those (the list is offline-pack.json, written above).
        globPatterns: [
          '**/*.{js,css,html,ico,png,svg,json,webmanifest}',
          // The Inter font files (about 220 KB), so text keeps its face offline (#163).
          'assets/*.woff2',
          'assets/colon_he_cptac_coad-*.jpg', // the example tissue slide (about 490 KB)
          '**/openjpegwasm_decode-*.wasm',
          // CharLS (about 145 KB), for JPEG-LS DICOM whole-slide images. The
          // JPEG XL decoder (about 850 KB) is cached on first use instead.
          '**/charlswasm_decode-*.wasm',
          // LittleCMS (about 316 KB) for the slide's colour profile (#286).
          '**/lcms-*.wasm',
          'assets/*.nii-*.gz',
        ],
        // Not precached, cached at runtime on first use (see runtimeCaching below) so
        // the shell install stays small and both still work offline afterwards:
        //  - the vendored OHIF viewer (~50 MB);
        //  - Transformers.js and the chunk that loads it (~480 KB), only needed for
        //    Hugging Face model folders. The foundation workers themselves are small
        //    and precached, so the toy demo's worker always starts.
        globIgnores: ['ohif/**', '**/transformers.web-*.js', '**/tjs-engine-*.js'],
        navigateFallbackDenylist: [/^\/ohif(\/|$)/],
        // Some shell assets (sourcemaps in dev builds, large JS chunks) can
        // breach the default 2 MB cap; lift it to 8 MB so precache succeeds.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          // OHIF viewer under /ohif/: see scripts/ohif-sw-routes.mjs.
          ...ohifRuntimeCaching(),
          {
            // Lazily cache ORT WASM/JSEP on first inference run.
            urlPattern: ({ url }) => url.pathname.endsWith('.wasm'),
            handler: 'CacheFirst',
            options: {
              cacheName: 'wasm-cache',
              expiration: { maxEntries: 32, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // Content-hashed foundation chunks left out of the precache above.
            urlPattern: ({ url }) => /\/(transformers\.web|tjs-engine|foundation\.worker|foundation-eval\.worker)-[\w-]+\.js$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'foundation-chunks',
              expiration: { maxEntries: 16, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
        ],
      },
    }),
  ],
  server: {
    headers: crossOriginIsolationHeaders,
    fs: { strict: true },
  },
  preview: {
    headers: crossOriginIsolationHeaders,
  },
  worker: {
    format: 'es',
  },
  optimizeDeps: {
    // ORT ships its own WASM/glue; pre-bundling breaks the worker imports. Covers
    // every subpath (onnxruntime-web/webgpu, the one entry the app and Transformers.js
    // share: src/lib/inference/ort-runtime.ts). Transformers.js stays un-prebundled too
    // so it resolves the same deduplicated onnxruntime-web.
    exclude: ['onnxruntime-web', '@huggingface/transformers'],
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    // No manualChunks for ORT: only the workers import it (each worker is its own
    // bundle), so a main-build `ort` chunk would always be empty.
  },
});
