/**
 * Network rules for foundation models (static checks on the sources):
 *
 *  - Only src/lib/foundation/runtime.ts fetches model files, from Hugging Face hosts,
 *    without cookies; it is called from explicit button handlers only.
 *  - The Transformers.js engine runs with remote models off and a local-only fetch.
 *  - No CDN at runtime: no jsDelivr/unpkg/cdnjs reference in the foundation sources.
 *  - Both Content-Security-Policies (web and desktop) allow the Hugging Face hosts a
 *    download redirects to, including the *.cdn.hf.co storage CDN.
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
  // Library (PR 13): the Add model sheet downloads; the runner runs in Review.
  ...collect('src/components/library'),
  'src/components/FoundationBenchmarkPanel.tsx',
  'src/components/HallucinationBenchmark.tsx',
];
const read = (f: string) => readFileSync(f, 'utf8');
// Not global: a /g regex keeps lastIndex between .test() calls and skips matches in the next file.
const FETCH = /\bfetch\s*\(/;

describe('foundation-model egress', () => {
  it('only runtime.ts and the Transformers.js local fetch shim call fetch()', () => {
    const callers = foundationSources.filter((f) => FETCH.test(read(f))).sort();
    expect(callers).toEqual([
      'src/lib/foundation/engines/tjs-engine.ts',
      'src/lib/foundation/engines/tjs-local.ts',
      'src/lib/foundation/runtime.ts',
    ]);
  });

  it('runtime.ts fetches Hugging Face URLs without credentials and checks the final host', () => {
    const src = read('src/lib/foundation/runtime.ts');
    const calls = src.match(/\bfetch\s*\([^;]*/g) ?? [];
    expect(calls).toHaveLength(1); // the single fetch, inside hubFetch
    expect(calls[0]).toMatch(/credentials: 'omit'/);
    const hubCalls = src.match(/await hubFetch\(([^,]+),/g) ?? [];
    expect(hubCalls).toEqual(['await hubFetch(hfApiUrl(repo,', 'await hubFetch(url,']);
    expect(src).toMatch(/const url = hfResolveUrl\(/);
    expect(src).toMatch(/const host = new URL\(res\.url \|\| url\)\.host;\s*if \(!isHfHost\(host\)\) throw/);
  });

  it('the Hugging Face download runs from button handlers only', () => {
    const users = foundationSources.filter((f) => !f.endsWith('runtime.ts') && /\bdownloadFromHub\b/.test(read(f)));
    expect(users).toEqual(['src/components/library/AddModelSheet.tsx']);
    const sheet = read('src/components/library/AddModelSheet.tsx');
    expect(sheet).not.toMatch(/useEffect\([^)]*downloadFromHub/s);
    expect(sheet).toMatch(/onClick=\{\(\) => void download\(\)\}/);
  });

  it('Transformers.js runs with remote models disabled and local files only', () => {
    const src = read('src/lib/foundation/engines/tjs-engine.ts');
    expect(src).toMatch(/env\.allowRemoteModels = false/);
    expect(src).toMatch(/local_files_only: true/);
    expect(src).toMatch(/wasm\.wasmPaths = \{ \.\.\.ORT_WASM_PATHS \}/);
  });

  it('no CDN reference in the foundation sources', () => {
    const hits = foundationSources.filter((f) => /jsdelivr|unpkg\.com|cdnjs/i.test(read(f)));
    expect(hits).toEqual([]);
  });

  it('both CSPs allow huggingface.co and its storage CDNs', () => {
    const html = read('index.html');
    const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/)?.[1] ?? '';
    const tauri = (JSON.parse(read('src-tauri/tauri.conf.json')) as { app: { security: { csp: string } } }).app.security.csp;
    for (const policy of [csp, tauri]) {
      const connect = policy.split(';').find((d) => d.trim().startsWith('connect-src')) ?? '';
      for (const host of ['https://huggingface.co', 'https://*.huggingface.co', 'https://*.xethub.hf.co', 'https://*.cdn.hf.co']) {
        expect(connect.split(/\s+/)).toContain(host);
      }
    }
  });
});
