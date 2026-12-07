import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { readFileSync } from 'node:fs';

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

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [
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
        // Foundation-model chunks (Transformers.js and the workers that import it) are
        // only needed on #/foundation; cache them on first use, not at install.
        globIgnores: ['**/transformers.web-*.js', '**/tjs-engine-*.js', '**/foundation.worker-*.js', '**/foundation-eval.worker-*.js'],
        // Some shell assets (sourcemaps in dev builds, large JS chunks) can
        // breach the default 2 MB cap; lift it to 8 MB so precache succeeds.
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        navigateFallback: 'index.html',
        runtimeCaching: [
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
    // ORT ships its own WASM/glue; pre-bundling breaks the worker imports.
    // Transformers.js carries its own (newer) onnxruntime-web; keep it un-prebundled
    // too so its `new URL('*.wasm', import.meta.url)` resolves to a same-origin asset.
    exclude: ['onnxruntime-web', '@huggingface/transformers'],
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    rollupOptions: {
      output: {
        manualChunks: {
          niivue: ['@niivue/niivue'],
          ort: ['onnxruntime-web'],
        },
      },
    },
  },
});
