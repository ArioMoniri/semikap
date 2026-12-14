/**
 * On-premise / no-upload invariant guard (watchdog).
 *
 * TAMIAS's core promise is that patient imaging bytes never leave the device.
 * The benchmarking feature is entirely local (file reads → local compute → OPFS/
 * localStorage → local Blob downloads). This test statically scans every
 * benchmarking source file and FAILS the build if any of them introduces a
 * network/egress primitive or embeds an external reference in a generated
 * artifact. It keeps the guarantee enforceable in CI, not just a one-time audit.
 *
 * Local-only primitives (allowed, NOT flagged): File.text/arrayBuffer, OPFS,
 * IndexedDB, localStorage, Blob + URL.createObjectURL downloads, Web Workers
 * (postMessage), crypto.subtle, DecompressionStream, performance timings.
 */

import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const ROOTS = [
  'src/lib/benchmark',
  'src/lib/datasets',
  'src/lib/metrics',
  'src/lib/plots',
  'src/lib/registry',
  'src/lib/workspace',
  'src/lib/stats',
  'src/lib/monitor',
  'src/lib/eval',
  'src/components/plots',
  'src/lib/foundation/eval',
];
const EXTRA_FILES = [
  'src/lib/state/benchmarkStore.ts',
  'src/lib/ui/download.ts',
  'src/workers/metrics.worker.ts',
  'src/components/BenchmarkWorkspace.tsx',
  'src/lib/ohif/series-source.ts',
  'src/components/BenchmarkAnalysisPanel.tsx',
  'src/components/BenchmarkGovernancePanel.tsx',
  'src/components/BenchmarkClassifyPanel.tsx',
  'src/components/BenchmarkDetectionPanel.tsx',
  'src/components/BenchmarkStatsPanel.tsx',
  'src/components/BenchmarkRocComparePanel.tsx',
  'src/components/BenchmarkBatchPanel.tsx',
  'src/components/BenchmarkResultsImportPanel.tsx',
  'src/components/BenchmarkGuide.tsx',
  'src/components/MonitoringPanel.tsx',
  'src/components/ModelComparePanel.tsx',
  'src/components/ComparisonAnswer.tsx',
  'src/components/usePairedComparison.ts',
  'src/components/ui/VerdictChip.tsx',
  'src/components/TraceEvalPanel.tsx',
  'src/components/MaskDiffCanvas.tsx',
  'src/components/WorkspacePicker.tsx',
  // Foundation models: everything except runtime.ts (explicit Hugging Face download)
  // and the Transformers.js engine's local-only fetch shim (engines/tjs-*.ts), which
  // foundation-egress.test.ts checks instead.
  'src/lib/foundation/store.ts',
  'src/lib/foundation/dataset.ts',
  'src/lib/foundation/image-source.ts',
  'src/lib/foundation/preprocess.ts',
  'src/lib/foundation/manifest.ts',
  'src/lib/foundation/engines/ort-engine.ts',
  'src/lib/foundation/hub.ts',
  'src/lib/foundation/cache.ts',
  'src/workers/foundation.worker.ts',
  'src/components/FoundationBenchmarkPanel.tsx',
  // Library (PR 13): the list, Details, the Add model sheet and Review's Run picker and runner.
  'src/components/library/LibraryWorkspace.tsx',
  'src/components/library/ModelDetails.tsx',
  'src/components/library/AddModelSheet.tsx',
  'src/components/library/RunModelPicker.tsx',
  'src/components/library/RadiologyRun.tsx',
  'src/components/library/PathologyModelSection.tsx',
  'src/components/library/FoundationRunner.tsx',
  // Catalogue datasets and batch runs (#192 S9): everything except idc-files.ts, the one
  // explicit download from the IDC open-data bucket, which catalogue-egress.test.ts checks.
  // Reading the series, scoring, the mask grid and the run sheet work on local bytes only.
  'src/lib/catalogue/datasets.ts',
  'src/lib/catalogue/dicom-series.ts',
  'src/lib/catalogue/case-loader.ts',
  'src/lib/catalogue/mask-grid.ts',
  'src/lib/catalogue/batch.ts',
  'src/lib/crypto/md5.ts',
  'src/components/library/AddPublicDatasetSheet.tsx',
  'src/components/library/CatalogueRunSheet.tsx',
  'src/components/library/MaskCompareGrid.tsx',
  'src/components/library/DatasetsPage.tsx',
  'src/components/library/DatasetDetails.tsx',
];

// Egress / non-offline primitives. Written to match CALLS, not the word
// "upload"/"fetch" in the auditor modules' comments.
const FORBIDDEN: { name: string; re: RegExp }[] = [
  { name: 'fetch() call', re: /\bfetch\s*\(/ },
  { name: 'XMLHttpRequest', re: /\bnew\s+XMLHttpRequest\b/ },
  { name: 'WebSocket', re: /\bnew\s+WebSocket\b/ },
  { name: 'EventSource', re: /\bnew\s+EventSource\b/ },
  { name: 'sendBeacon', re: /\.sendBeacon\s*\(/ },
  { name: 'axios', re: /\baxios\b/ },
  { name: 'remote dynamic import', re: /\bimport\s*\(\s*['"`]https?:\/\// },
  { name: 'external <script src>', re: /<script[^>]+src\s*=\s*["']https?:\/\//i },
  { name: 'external <link href>', re: /<link[^>]+href\s*=\s*["']https?:\/\//i },
  { name: 'external <img src>', re: /<img[^>]+src\s*=\s*["']https?:\/\//i },
  { name: 'external <iframe src>', re: /<iframe[^>]+src\s*=\s*["']https?:\/\//i },
];

function collect(dir: string, out: string[]): void {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) collect(p, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
}

function benchmarkingFiles(): string[] {
  const files: string[] = [];
  for (const r of ROOTS) collect(r, files);
  files.push(...EXTRA_FILES);
  // Exclude the test files themselves.
  return files.filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'));
}

describe('on-premise / no-upload invariant', () => {
  const files = benchmarkingFiles();

  it('scans a non-trivial number of benchmarking files', () => {
    // Guard against the glob silently matching nothing (which would make the
    // whole invariant vacuously pass).
    expect(files.length).toBeGreaterThan(25);
  });

  it('no benchmarking source contains a network/egress primitive', () => {
    const violations: string[] = [];
    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      for (const { name, re } of FORBIDDEN) {
        const idx = src.search(re);
        if (idx >= 0) {
          const line = src.slice(0, idx).split('\n').length;
          violations.push(`${file}:${line} — forbidden ${name}`);
        }
      }
    }
    expect(violations, `On-prem/no-upload violation(s):\n${violations.join('\n')}`).toEqual([]);
  });
});
