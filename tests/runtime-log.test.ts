import { describe, expect, it } from 'vitest';
import {
  appendRuntimeSample,
  clearRuntimeSamples,
  environmentLabel,
  environmentRows,
  listRuntimeSamples,
  logRun,
  logReadFailure,
  memorySnapshot,
  sanitizeErrorMessage,
  parseUserAgent,
  runtimeEnvironment,
  runtimeSamplesToCsv,
  summarizeRuntime,
  type RuntimeSample,
} from '../src/lib/benchmark/runtime-log';
import type { KVStore } from '../src/lib/workspace/profiles';

function memStore(): KVStore {
  const m = new Map<string, string>();
  return {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => void m.set(k, v),
    removeItem: (k) => void m.delete(k),
  };
}

const CHROME_MAC =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const EDGE_WIN =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70';
const FIREFOX_LINUX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const SAFARI_IOS =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const TAURI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';

describe('parseUserAgent', () => {
  it.each([
    [CHROME_MAC, { browser: 'Chrome', version: '131', os: 'macOS' }],
    [EDGE_WIN, { browser: 'Edge', version: '131', os: 'Windows' }],
    [FIREFOX_LINUX, { browser: 'Firefox', version: '133', os: 'Linux' }],
    [SAFARI_IOS, { browser: 'Safari', version: '18', os: 'iOS' }],
    [TAURI_MAC, { browser: 'WebKit', version: '605', os: 'macOS' }],
    ['', { browser: 'Unknown', version: '', os: 'Unknown' }],
  ])('%s', (ua, expected) => {
    expect(parseUserAgent(ua)).toEqual(expected);
  });
});

function sample(over: Partial<RuntimeSample> & { totalMs?: number }): RuntimeSample {
  const { totalMs, ...rest } = over;
  return {
    schema: 'tamias.runtime.v1',
    id: Math.random().toString(36).slice(2),
    at: '2026-12-07T10:00:00.000Z',
    model: { name: 'Seg', version: '1', sha256: 'h1' },
    ok: true,
    provider: 'webgpu',
    timings: { loadMs: 100, inferMs: 400, renderMs: 50, totalMs: totalMs ?? 600 },
    env: { browser: 'Chrome', browserVersion: '131', os: 'macOS', adapter: 'apple metal-3' },
    ...rest,
  };
}

describe('runtime log storage', () => {
  it('appends, lists newest last, isolates profiles and clears', () => {
    const store = memStore();
    appendRuntimeSample('p1', sample({ id: 'a' }), store);
    appendRuntimeSample('p1', sample({ id: 'b' }), store);
    appendRuntimeSample('p2', sample({ id: 'c' }), store);
    expect(listRuntimeSamples('p1', store).map((s) => s.id)).toEqual(['a', 'b']);
    expect(listRuntimeSamples('p2', store).map((s) => s.id)).toEqual(['c']);
    clearRuntimeSamples('p1', store);
    expect(listRuntimeSamples('p1', store)).toEqual([]);
  });

  it('keeps the most recent 500 samples', () => {
    const store = memStore();
    for (let i = 0; i < 505; i++) appendRuntimeSample('p', sample({ id: String(i) }), store);
    const all = listRuntimeSamples('p', store);
    expect(all.length).toBe(500);
    expect(all[0]!.id).toBe('5');
  });

  it('reads garbage as an empty log', () => {
    const store = memStore();
    store.setItem('tamias.runtime.v1__u_p', '{not json');
    expect(listRuntimeSamples('p', store)).toEqual([]);
  });
});

describe('summarizeRuntime', () => {
  it('groups by model and environment, with failure rate, medians and the 95th percentile', () => {
    const samples = [
      sample({ totalMs: 500 }),
      sample({ totalMs: 700 }),
      sample({ totalMs: 600 }),
      sample({ ok: false, error: 'out of memory', totalMs: 50 }),
      sample({ provider: 'wasm', env: { browser: 'Firefox', browserVersion: '133', os: 'Linux' }, totalMs: 2000 }),
    ];
    const rows = summarizeRuntime(samples);
    expect(rows.map((r) => r.environment)).toEqual(['Chrome 131 · macOS · webgpu · apple metal-3', 'Firefox 133 · Linux · wasm']);
    const chrome = rows[0]!;
    expect(chrome.model).toBe('Seg 1');
    expect(chrome.runs).toBe(4);
    expect(chrome.failures).toBe(1);
    expect(chrome.failureRate).toBeCloseTo(0.25, 12);
    // Timings are summarised over successful runs only: totals 500, 600, 700.
    expect(chrome.median.totalMs).toBe(600);
    expect(chrome.p95.totalMs).toBeCloseTo(690, 12); // linear interpolation, as numpy.percentile
    expect(chrome.median.loadMs).toBe(100);
    expect(chrome.errors).toEqual(['out of memory']);
  });

  it('reports NaN medians for a group with only failures', () => {
    const rows = summarizeRuntime([sample({ ok: false, error: 'x' })]);
    expect(Number.isNaN(rows[0]!.median.totalMs)).toBe(true);
    expect(rows[0]!.failureRate).toBe(1);
  });
});

describe('environmentLabel and CSV', () => {
  it('labels an environment in one line', () => {
    expect(environmentLabel(sample({}))).toBe('Chrome 131 · macOS · webgpu · apple metal-3');
  });

  it('writes one row per run with every timing', () => {
    const csv = runtimeSamplesToCsv([sample({ id: 'r1' }), sample({ id: 'r2', ok: false, error: 'bad, "quoted"' })]);
    const lines = csv.trim().split('\n');
    expect(lines[0]).toBe(
      'id,at,model,version,sha256,ok,error,provider,browser,browserVersion,os,adapter,readMs,preprocessMs,loadMs,inferMs,postprocessMs,renderMs,totalMs,jsHeapMb,deviceMemoryGb,hardwareConcurrency'
    );
    expect(lines).toHaveLength(3);
    expect(lines[2]).toContain('"bad, ""quoted"""');
  });
});

describe('runtimeEnvironment and memorySnapshot', () => {
  it('combines the backend and the navigator', () => {
    const env = runtimeEnvironment(
      {
        provider: 'webgpu',
        adapter: { vendor: 'apple', architecture: 'metal-3', device: '', description: '' },
        wasmThreads: 4,
        crossOriginIsolated: true,
      },
      { userAgent: CHROME_MAC, hardwareConcurrency: 10 }
    );
    expect(env).toEqual({
      browser: 'Chrome',
      browserVersion: '131',
      os: 'macOS',
      adapter: 'apple metal-3',
      wasmThreads: 4,
      crossOriginIsolated: true,
      hardwareConcurrency: 10,
    });
  });

  it('works without a backend or navigator', () => {
    expect(runtimeEnvironment(null, undefined)).toEqual({ browser: 'Unknown', browserVersion: '', os: 'Unknown' });
  });

  it('reads the Chromium heap and device memory when present', () => {
    expect(memorySnapshot({ memory: { usedJSHeapSize: 52_428_800 } }, { deviceMemory: 8 })).toEqual({ jsHeapMb: 50, deviceMemoryGb: 8 });
    expect(memorySnapshot({}, {})).toBeUndefined();
  });
});

describe('logRun', () => {
  it('stores a sample with an id and the environment of this process', () => {
    const store = memStore();
    const s = logRun(
      'p',
      null,
      { at: '2026-12-07T10:00:00.000Z', model: { name: 'M', version: '1', sha256: 'h' }, ok: false, error: 'boom', provider: 'wasm', timings: { totalMs: 12 } },
      store
    );
    expect(s.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(s.schema).toBe('tamias.runtime.v1');
    expect(typeof s.env.browser).toBe('string');
    expect(listRuntimeSamples('p', store)).toEqual([s]);
  });
});

describe('sanitizeErrorMessage', () => {
  it('strips POSIX, Windows, URL and bare file names, and caps the length at 300', () => {
    const m = sanitizeErrorMessage(
      'Could not read /Users/dr/PACS/DOE^JANE_19650412_1234567.nii (see C:\\Data\\Smith John\\scan.dcm, ' +
        'file:///home/x/a.nrrd and "DOE^JANE_1965.nii.gz")'
    );
    expect(m).toBe('Could not read <path> (see <path>, <path> and "<file>")');
    expect(sanitizeErrorMessage('x'.repeat(1000))).toHaveLength(300);
    expect(sanitizeErrorMessage('Session failed: unsupported op GridSample')).toBe('Session failed: unsupported op GridSample');
  });

  it('is applied when a failed run is stored', () => {
    const store = memStore();
    logRun(
      'p',
      null,
      { at: 't', model: { name: 'M', version: '1', sha256: 'h' }, ok: false, error: `ENOENT /Users/dr/${'a'.repeat(400)}`, provider: 'wasm', timings: { totalMs: 1 } },
      store
    );
    const [s] = listRuntimeSamples('p', store);
    expect(s!.error).toBe('ENOENT <path>');
  });
});

describe('logReadFailure', () => {
  it('logs one failed run per model when the image could not be read', () => {
    const store = memStore();
    const models = [
      { name: 'A', version: '1', sha256: 'a' },
      { name: 'B', version: '2', sha256: 'b' },
    ];
    logReadFailure('p', null, models, new Error('Not a NIfTI file: /Users/dr/DOE^JANE.nii'), 12, store);
    const list = listRuntimeSamples('p', store);
    expect(list.map((s) => [s.model.name, s.ok, s.error, s.timings])).toEqual([
      ['A', false, 'Image read failed: Not a NIfTI file: <path>', { readMs: 12, totalMs: 12 }],
      ['B', false, 'Image read failed: Not a NIfTI file: <path>', { readMs: 12, totalMs: 12 }],
    ]);
    expect(summarizeRuntime(list).map((r) => r.failures)).toEqual([1, 1]);
  });
});

describe('environmentRows', () => {
  it('lists what is known and skips what is not', () => {
    expect(
      environmentRows({ browser: 'Firefox', browserVersion: '133', os: 'macOS', crossOriginIsolated: false }, 'wasm', '0.15.0')
    ).toEqual([
      ['Browser', 'Firefox 133'],
      ['Operating system', 'macOS'],
      ['Execution provider', 'wasm'],
      ['Cross-origin isolated', 'no'],
      ['TAMIAS version', '0.15.0'],
    ]);
  });
});
