import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Connect, Plugin } from 'vite';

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

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
    ohifSpaFallback(),
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      strategies: 'generateSW',
      includeAssets: ['favicon.svg', 'coi-serviceworker.min.js'],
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
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any maskable',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      workbox: {
        // Precache only the small, always-needed shell. WASM (25+ MB ORT
        // bundle) and large model files are deliberately fetched on demand
        // via runtimeCaching, so the first install pays only ~1 MB.
        globPatterns: ['**/*.{js,css,html,ico,png,svg,json,webmanifest}'],
        // The vendored OHIF viewer (~30 MB) is not precached; it is cached at
        // runtime on first use (see runtimeCaching below) so the shell install
        // stays small and the viewer still works offline afterwards.
        globIgnores: ['ohif/**'],
        navigateFallbackDenylist: [/^\/ohif(\/|$)/],
        // Some shell assets (sourcemaps in dev builds, large JS chunks) can
        // breach the default 2 MB cap; lift it to 8 MB so precache succeeds.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
          {
            // OHIF entry points (index.html, config, boot shim): prefer the
            // network so an update is picked up, fall back to cache offline.
            urlPattern: ({ url }) =>
              url.pathname === '/ohif' ||
              url.pathname === '/ohif/' ||
              /^\/ohif\/(index\.html|app-config\.js|tamias-boot\.js)$/.test(url.pathname),
            handler: 'NetworkFirst',
            options: {
              cacheName: 'ohif-shell',
              networkTimeoutSeconds: 3,
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // OHIF bundles, codecs and assets are content-hashed or static.
            urlPattern: ({ url }) =>
              url.pathname.startsWith('/ohif/') &&
              !url.pathname.startsWith('/ohif/__tamias__/') &&
              !/^\/ohif\/(index\.html|app-config\.js|tamias-boot\.js)?$/.test(url.pathname),
            handler: 'CacheFirst',
            options: {
              cacheName: 'ohif-assets',
              expiration: { maxEntries: 400, maxAgeSeconds: 60 * 60 * 24 * 90 },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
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
    // ORT ships its own WASM/glue; pre-bundling breaks the worker imports.
    exclude: ['onnxruntime-web'],
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          ort: ['onnxruntime-web'],
        },
      },
    },
  },
});
