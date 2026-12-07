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
    // Copied into public/ohif/ by scripts/vendor-ohif.mjs and loaded by the
    // OHIF page, never imported.
    'ohif/app-config.js',
    'ohif/tamias-boot.js',
    // Target of the onnxruntime-node / sharp overrides in package.json.
    'tools/stubs/empty/index.js',
  ],
  // Exported types that are used in their own file are part of a module's
  // public signature (parameter and return types); only flag types nobody uses.
  ignoreExportsUsedInFile: { interface: true, type: true },
  ignore: [
    // Pending the UI merge: src/components/** is being restyled in parallel, so
    // these unused component exports are listed in the PR ("Deferred:
    // components") and removed after that lands. Remove each line with its fix.
    'src/components/FoundationPanel.tsx', // LicenseBadge, WorldModelTable: drop `export`
    'src/components/ui/Button.tsx', // buttonVariants: drop `export`
    'src/components/ui/Card.tsx', // CardFooter: delete
    'src/components/ui/Collapsible.tsx', // Collapsible, CollapsibleContent: delete
  ],
};

export default config;
