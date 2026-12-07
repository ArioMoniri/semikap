/**
 * Network rules for foundation models (static checks on the sources):
 *
 *  - Only src/lib/foundation/runtime.ts fetches model files, from Hugging Face hosts,
 *    without cookies; it is called from explicit button handlers only.
 *  - The Transformers.js engine runs with remote models off and a local-only fetch.
 *  - No CDN at runtime: no jsDelivr/unpkg/cdnjs reference in the foundation sources, and
 *    neither Content-Security-Policy (web or desktop) allows jsDelivr.
 */
import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function collect(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    if (statSync(p).isDirectory()) collect(p, out);
    else if (/\.(ts|tsx)$/.test(entry)) out.push(p);
  }
  return out;
}

const foundationSources = [
  ...collect('src/lib/foundation'),
  'src/workers/foundation.worker.ts',
  'src/components/FoundationPanel.tsx',
  'src/components/FoundationBenchmarkPanel.tsx',
  'src/components/FoundationWorkbench.tsx',
];
const read = (f: string) => readFileSync(f, 'utf8');
const FETCH = /\bfetch\s*\(/g;

describe('foundation-model egress', () => {
  it('only runtime.ts and the Transformers.js local fetch shim call fetch()', () => {
    const callers = foundationSources.filter((f) => FETCH.test(read(f))).sort();
    FETCH.lastIndex = 0;
    expect(callers).toEqual([
      'src/lib/foundation/engines/tjs-engine.ts',
      'src/lib/foundation/engines/tjs-local.ts',
      'src/lib/foundation/runtime.ts',
    ]);
  });

  it('runtime.ts fetches Hugging Face URLs without credentials and checks the final host', () => {
    const src = read('src/lib/foundation/runtime.ts');
    const calls = src.match(/\bfetch\s*\([^;]*/g) ?? [];
    expect(calls).toHaveLength(2);
    for (const c of calls) expect(c).toMatch(/credentials: 'omit'/);
    expect(src).toMatch(/fetch\(hfApiUrl\(/);
    expect(src).toMatch(/const url = hfResolveUrl\(/);
    expect(src).toMatch(/HF_HOSTS\.includes\(new URL\(res\.url \|\| url\)\.host\)/);
  });

  it('the Hugging Face download runs from button handlers only', () => {
    const users = foundationSources.filter((f) => !f.endsWith('runtime.ts') && /\bdownloadFromHub\b/.test(read(f)));
    expect(users).toEqual(['src/components/FoundationPanel.tsx']);
    const panel = read('src/components/FoundationPanel.tsx');
    expect(panel).not.toMatch(/useEffect\([^)]*downloadFromHub/s);
    expect(panel).toMatch(/onClick=\{\(\) => void fromHub\(\)\}/);
  });

  it('Transformers.js runs with remote models disabled and local files only', () => {
    const src = read('src/lib/foundation/engines/tjs-engine.ts');
    expect(src).toMatch(/env\.allowRemoteModels = false/);
    expect(src).toMatch(/local_files_only: true/);
    expect(src).toMatch(/delete \(wasm as \{ wasmPaths\?: unknown \}\)\.wasmPaths/);
  });

  it('no CDN reference in the foundation sources', () => {
    const hits = foundationSources.filter((f) => /jsdelivr|unpkg\.com|cdnjs/i.test(read(f)));
    expect(hits).toEqual([]);
  });

  it('neither CSP allows jsDelivr; both allow huggingface.co', () => {
    const html = read('index.html');
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
    const tauri = (JSON.parse(read('src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }).app.security.csp;
    for (const policy of [csp, tauri]) {
      expect(policy).toMatch(/connect-src[^;]*https:\/\/huggingface\.co/);
      expect(policy).not.toMatch(/jsdelivr/);
      expect(policy).toMatch(/script-src 'self' 'wasm-unsafe-eval';/);
    }
  });
});
