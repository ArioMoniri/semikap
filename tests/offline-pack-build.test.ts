/**
 * The build writes offline-pack.json: the files "Make available offline" fetches
 * (viewer, model runtime, foundation chunks) with their sizes, so Settings can say
 * the download size up front and check what is cached.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PACK_BUDGET, buildOfflinePack, packBudgetProblems, type OfflinePack } from '../scripts/offline-pack.mjs';

function fixture(): { ohifDir: string; assetsDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'offline-pack-'));
  const ohifDir = join(root, 'ohif');
  const assetsDir = join(root, 'assets');
  for (const d of [ohifDir, join(ohifDir, 'ort'), join(ohifDir, 'dicom-microscopy-viewer'), join(ohifDir, 'assets'), assetsDir]) {
    mkdirSync(d, { recursive: true });
  }
  const put = (p: string, n: number) => writeFileSync(p, Buffer.alloc(n));
  put(join(ohifDir, 'index.html'), 10);
  put(join(ohifDir, 'app.bundle.0123456789abcdef.js'), 100);
  put(join(ohifDir, 'app.bundle.0123456789abcdef.js.map'), 1000);
  put(join(ohifDir, '0123456789abcdef.wasm'), 50);
  put(join(ohifDir, 'assets', 'logo.png'), 5);
  put(join(ohifDir, 'ort', 'ort-wasm-simd.jsep.wasm'), 5000);
  put(join(ohifDir, 'dicom-microscopy-viewer', 'dicomMicroscopyViewer.min.js'), 5000);
  put(join(assetsDir, 'ort-wasm-simd-threaded.asyncify-AbC123.wasm'), 2000);
  put(join(assetsDir, 'openjpegwasm_decode-X1.wasm'), 7);
  put(join(assetsDir, 'transformers.web-Q1.js'), 300);
  put(join(assetsDir, 'transformers.web-Q1.js.map'), 3000);
  put(join(assetsDir, 'tjs-engine-Z9.js'), 30);
  put(join(assetsDir, 'foundation.worker-W1.js'), 40);
  put(join(assetsDir, 'index-I1.js'), 40);
  return { ohifDir, assetsDir };
}

describe('buildOfflinePack', () => {
  it('lists the viewer, the model runtime and the foundation chunks with sizes', () => {
    const pack = buildOfflinePack(fixture());
    expect(pack.viewer.map((f) => f.url).sort()).toEqual([
      'ohif/0123456789abcdef.wasm',
      'ohif/app.bundle.0123456789abcdef.js',
      'ohif/assets/logo.png',
      'ohif/index.html',
    ]);
    expect(pack.viewer.find((f) => f.url === 'ohif/app.bundle.0123456789abcdef.js')?.size).toBe(100);
    expect(pack.runtime).toEqual([{ url: 'assets/ort-wasm-simd-threaded.asyncify-AbC123.wasm', size: 2000 }]);
    expect(pack.foundation.map((f) => f.url).sort()).toEqual(['assets/tjs-engine-Z9.js', 'assets/transformers.web-Q1.js']);
  });

  it("leaves out source maps, OHIF's own AI runtime and the microscopy viewer", () => {
    const urls = Object.values(buildOfflinePack(fixture()))
      .flat()
      .map((f) => f.url);
    expect(urls.some((u) => u.endsWith('.map'))).toBe(false);
    expect(urls.some((u) => u.startsWith('ohif/ort/'))).toBe(false);
    expect(urls.some((u) => u.includes('dicom-microscopy-viewer'))).toBe(false);
  });

  it('is empty, not an error, when the viewer was not vendored', () => {
    const { assetsDir } = fixture();
    const pack = buildOfflinePack({ ohifDir: join(assetsDir, 'nope'), assetsDir });
    expect(pack.viewer).toEqual([]);
    expect(pack.runtime).toHaveLength(1);
  });
});

describe('offline pack budget', () => {
  const file = (url: string, size: number) => ({ url, size });
  const pack = (runtime: OfflinePack['runtime'], viewerBytes = 50_000_000): OfflinePack => ({
    viewer: [file('ohif/app.bundle.js', viewerBytes)],
    runtime,
    foundation: [file('assets/transformers.web-Q1.js', 500_000)],
  });

  it('allows today\'s pack: about 77 MB with one ONNX Runtime binary', () => {
    expect(packBudgetProblems(pack([file('assets/ort-wasm-simd-threaded.asyncify-A.wasm', 26_900_000)]))).toEqual([]);
  });

  it('flags a second ONNX Runtime binary, such as a WebGPU build', () => {
    const problems = packBudgetProblems(
      pack([file('assets/ort-wasm-simd-threaded.asyncify-A.wasm', 26_900_000), file('assets/ort-wasm-simd-threaded.jsep-B.wasm', 1_000_000)]),
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('2 ONNX Runtime binaries');
  });

  it(`flags a pack over ${PACK_BUDGET.maxBytes / 1_000_000} MB`, () => {
    const problems = packBudgetProblems(pack([file('assets/ort-wasm-simd-threaded.asyncify-A.wasm', 26_900_000)], 70_000_000));
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('over the 90.0 MB budget');
  });

  const built = join(__dirname, '..', 'dist', 'offline-pack.json');
  it.skipIf(!existsSync(built))('the last build is within budget', () => {
    expect(packBudgetProblems(JSON.parse(readFileSync(built, 'utf-8')) as OfflinePack)).toEqual([]);
  });
});
