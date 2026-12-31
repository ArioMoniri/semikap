import type { KnipConfig } from 'knip';

/**
 * Dead-code check (roadmap G8): `npm run knip` must report nothing.
 *
 * The Vite, Vitest, Playwright and ESLint plugins pick up their own configs,
 * tests (tests/**), e2e specs (e2e/**) and package.json scripts. Listed here
 * are the entry points those plugins cannot see.
 */
const config: KnipConfig = {
  entry: [
    // index.html loads this with <script type="module" src="/src/main.tsx">.
    'src/main.tsx',
    // Loaded with new Worker(new URL('…worker.ts', import.meta.url)).
    'src/workers/*.worker.ts',
    // Maintainer and build scripts, run with `node scripts/<name>.mjs`
    // (package.json scripts, Dockerfile, docs/UPDATER.md, docs/MONITORING.md).
    'scripts/*.mjs',
    // Type declarations for scripts/ohif-sw-routes.mjs (imported by vite.config.ts).
    'scripts/ohif-sw-routes.d.mts',
    // Type declarations for scripts/offline-pack.mjs (imported by vite.config.ts and a test).
    'scripts/offline-pack.d.mts',
    // Type declarations for scripts/static-encoding.mjs (imported by a test).
    'scripts/static-encoding.d.mts',
    // Type declarations for scripts/pin-idc-series.mjs (imported by a test).
    'scripts/pin-idc-series.d.mts',
    // Type declarations for scripts/check-dicom-seg.mjs (imported by an e2e spec).
    'scripts/check-dicom-seg.d.mts',
    // Type declarations for scripts/build-site.mjs and scripts/check-downloads.mjs (imported by tests).
    'scripts/build-site.d.mts',
    'scripts/check-downloads.d.mts',
    // Type declarations for scripts/dicomweb-servers.mjs (imported by vite.config.ts and a test).
    'scripts/dicomweb-servers.d.mts',
    // Copied into public/ohif/ by scripts/vendor-ohif.mjs and loaded by the
    // OHIF page, never imported.
    'ohif/app-config.js',
    'ohif/tamias-boot.js',
    'ohif/tamias-theme.css',
    // Target of the onnxruntime-node / sharp overrides in package.json.
    'tools/stubs/empty/index.js',
  ],
  // System tools scripts/build-dmg-background.mjs calls (macOS tiffutil, else ImageMagick),
  // and poppler's pdfinfo and pdftotext, which the PDF report tests read the report back with when installed.
  ignoreBinaries: ['tiffutil', 'convert', 'pdfinfo', 'pdftotext'],
  // Static design mockups (docs/design/mockups/*.html link their own CSS), the
  // Pages site (a static page whose index.html loads its own CSS and scripts), and
  // the README launch video: video/ is its own package (Remotion), outside the app build.
  ignore: ['docs/**', 'site/**', 'video/**'],
  // Exported types that are used in their own file are part of a module's
  // public signature (parameter and return types); only flag types nobody uses.
  ignoreExportsUsedInFile: { interface: true, type: true },
};

export default config;
