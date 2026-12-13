/**
 * The download of an example (lib/fs/examples.ts, issue #140): bytes are
 * counted from the response stream against Content-Length (the list's size
 * where the server does not say), Cancel and a lost connection leave no part
 * of a file behind, and each way of stopping has its own kind of failure.
 *
 * The bytes here are made up (a few numbered bytes per file): the test is
 * about counting and clean-up, which need exact, hand-checked sizes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXAMPLES,
  ExampleDownloadError,
  downloadExample,
  exampleById,
  type DownloadProgress,
  type ExampleStore,
} from '../src/lib/fs/examples';

const ABDO = 'liver-vessels-ct-abdo';
const abdoFiles = exampleById(ABDO)!.files;

function memoryStore(initial: Record<string, Uint8Array> = {}) {
  const files = new Map(Object.entries(initial));
  const writes: string[] = [];
  const removed: string[] = [];
  const store: ExampleStore = {
    has: async (n) => files.has(n),
    write: async (n, d) => {
      writes.push(n);
      files.set(n, d);
    },
    remove: async (n) => {
      removed.push(n);
      files.delete(n);
    },
  };
  return { store, files, writes, removed };
}

const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 251);

/** A response whose body the test feeds chunk by chunk. */
function controlled(headers: Record<string, string> = {}) {
  let ctl!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (ctl = c) });
  return { resp: new Response(body, { headers }), push: (n: number) => ctl.enqueue(bytes(n)), end: () => ctl.close(), fail: (e: unknown) => ctl.error(e) };
}

/** Answer each URL with a whole body of `size(name)` bytes, with or without Content-Length. */
function wholeFetch(size: (name: string) => number, withLength = true) {
  return vi.fn(async (url: string | URL | Request) => {
    const name = String(url).split('/').pop()!;
    const n = size(name);
    return new Response(bytes(n), withLength ? { headers: { 'content-length': String(n) } } : undefined);
  }) as unknown as typeof fetch;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

describe('downloadExample: progress', () => {
  it('counts bytes from the stream against Content-Length, over all files', async () => {
    const mem = memoryStore();
    const seen: DownloadProgress[] = [];
    const sizes: Record<string, number> = { 'CT_Abdo.nii.gz': 1000, 'liver_vessel_band.onnx': 40, 'liver_vessel_band.json': 60 };
    const r = await downloadExample(ABDO, { fetch: wholeFetch((n) => sizes[n]!), store: mem.store, onProgress: (p) => seen.push({ ...p }) });
    expect(r).toBe('done');
    // Before anything arrives the total is the list's size.
    expect(seen[0]).toMatchObject({ loaded: 0, total: abdoFiles.reduce((a, f) => a + f.bytes, 0) });
    const last = seen.at(-1)!;
    expect(last.loaded).toBe(1100);
    expect(last.total).toBe(1100);
    // Never backwards, never more than the total.
    for (let i = 1; i < seen.length; i++) expect(seen[i]!.loaded).toBeGreaterThanOrEqual(seen[i - 1]!.loaded);
    for (const p of seen) expect(p.loaded).toBeLessThanOrEqual(p.total);
    expect(mem.writes).toEqual(['CT_Abdo.nii.gz', 'liver_vessel_band.onnx', 'liver_vessel_band.json']);
    expect(mem.files.get('CT_Abdo.nii.gz')).toEqual(bytes(1000));
  });

  it('uses the size in the list when the server sends no Content-Length', async () => {
    const mem = memoryStore();
    const first = controlled();
    const fetchFn = vi.fn(async () => first.resp) as unknown as typeof fetch;
    const seen: DownloadProgress[] = [];
    const run = downloadExample('brain-mr-mni', { fetch: fetchFn, store: mem.store, onProgress: (p) => seen.push({ ...p }) });
    await tick();
    first.push(1_000_000);
    await tick();
    expect(seen.at(-1)).toMatchObject({ loaded: 1_000_000, total: 4_336_029 });
    first.end();
    expect(await run).toBe('done');
  });

  it('ignores Content-Length when the body is content-encoded (it counts compressed bytes)', async () => {
    const mem = memoryStore();
    const first = controlled({ 'content-length': '10', 'content-encoding': 'gzip' });
    const seen: DownloadProgress[] = [];
    const run = downloadExample('brain-mr-mni', {
      fetch: vi.fn(async () => first.resp) as unknown as typeof fetch,
      store: mem.store,
      onProgress: (p) => seen.push({ ...p }),
    });
    await tick();
    first.push(500);
    await tick();
    expect(seen.at(-1)).toMatchObject({ loaded: 500, total: 4_336_029 });
    first.end();
    await run;
  });

  it('measures time from the first bytes, not from the click', async () => {
    let t = 0;
    const first = controlled({ 'content-length': '300' });
    const seen: DownloadProgress[] = [];
    const run = downloadExample('brain-mr-mni', {
      fetch: vi.fn(async () => first.resp) as unknown as typeof fetch,
      store: memoryStore().store,
      onProgress: (p) => seen.push({ ...p }),
      now: () => t,
    });
    await tick();
    expect(seen.at(-1)!.dataMs).toBe(0);
    t = 5000; // five seconds of waiting for the server
    first.push(100);
    await tick();
    expect(seen.at(-1)!.dataMs).toBe(0);
    t = 7500;
    first.push(100);
    await tick();
    expect(seen.at(-1)).toMatchObject({ loaded: 200, total: 300, dataMs: 2500 });
    first.push(100);
    first.end();
    await run;
  });

  it('skips files that are already saved', async () => {
    const mem = memoryStore({ 'CT_Abdo.nii.gz': bytes(5) });
    const fetchFn = wholeFetch(() => 10);
    await downloadExample(ABDO, { fetch: fetchFn, store: mem.store });
    expect(vi.mocked(fetchFn).mock.calls.map((c) => String(c[0]).split('/').pop())).toEqual(['liver_vessel_band.onnx', 'liver_vessel_band.json']);
    expect(mem.files.get('CT_Abdo.nii.gz')).toEqual(bytes(5));
  });

  it('asks only the host the examples have always used, without the HTTP cache', async () => {
    const fetchFn = wholeFetch(() => 4);
    for (const ex of EXAMPLES) await downloadExample(ex.id, { fetch: fetchFn, store: memoryStore().store });
    const calls = vi.mocked(fetchFn).mock.calls;
    expect(calls.length).toBeGreaterThan(0);
    for (const [url, init] of calls) {
      expect(new URL(String(url)).origin).toBe('https://raw.githubusercontent.com');
      expect(init).toMatchObject({ cache: 'no-store' });
    }
  });

  it('reports a stall after 20 s without data and clears it when data comes back', async () => {
    vi.useFakeTimers();
    const first = controlled({ 'content-length': '300' });
    const seen: DownloadProgress[] = [];
    const run = downloadExample('brain-mr-mni', {
      fetch: vi.fn(async () => first.resp) as unknown as typeof fetch,
      store: memoryStore().store,
      onProgress: (p) => seen.push({ ...p }),
    });
    await vi.advanceTimersByTimeAsync(0);
    first.push(100);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(seen.some((p) => p.stalled)).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(seen.at(-1)).toMatchObject({ stalled: true, loaded: 100 });
    first.push(100);
    await vi.advanceTimersByTimeAsync(0);
    expect(seen.at(-1)).toMatchObject({ stalled: false, loaded: 200 });
    first.push(100);
    first.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(await run).toBe('done');
    // No timer is left behind.
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('downloadExample: Cancel leaves no partial file', () => {
  it('writes nothing for the file in flight and keeps the files saved before it', async () => {
    const mem = memoryStore();
    const ctl = new AbortController();
    const second = controlled({ 'content-length': '40' });
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const name = String(url).split('/').pop()!;
      if (name === 'CT_Abdo.nii.gz') return new Response(bytes(100), { headers: { 'content-length': '100' } });
      // The second file stops half way, when the user presses Cancel.
      init?.signal?.addEventListener('abort', () => second.fail(new DOMException('Aborted', 'AbortError')));
      return second.resp;
    }) as unknown as typeof fetch;
    const run = downloadExample(ABDO, { fetch: fetchFn, store: mem.store, signal: ctl.signal });
    await tick();
    await tick();
    second.push(20);
    await tick();
    ctl.abort();
    expect(await run).toBe('cancelled');
    expect(mem.writes).toEqual(['CT_Abdo.nii.gz']);
    expect([...mem.files.keys()]).toEqual(['CT_Abdo.nii.gz']);
    expect(mem.files.get('CT_Abdo.nii.gz')!.byteLength).toBe(100);
  });

  it('cancelling while the request is being made stores nothing', async () => {
    const mem = memoryStore();
    const ctl = new AbortController();
    const fetchFn = vi.fn(
      (_url: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))))
    ) as unknown as typeof fetch;
    const run = downloadExample('brain-mr-mni', { fetch: fetchFn, store: mem.store, signal: ctl.signal });
    await tick();
    ctl.abort();
    expect(await run).toBe('cancelled');
    expect(mem.files.size).toBe(0);
    expect(mem.writes).toEqual([]);
  });

  it('a cancel that lands after the last byte, before the write, still stores nothing', async () => {
    const mem = memoryStore();
    const ctl = new AbortController();
    const first = controlled({ 'content-length': '10' });
    const run = downloadExample('brain-mr-mni', { fetch: vi.fn(async () => first.resp) as unknown as typeof fetch, store: mem.store, signal: ctl.signal });
    await tick();
    first.push(10);
    ctl.abort();
    first.end();
    expect(await run).toBe('cancelled');
    expect(mem.files.size).toBe(0);
  });

  it('downloading again after a cancel fetches only what is missing', async () => {
    const mem = memoryStore({ 'CT_Abdo.nii.gz': bytes(100) });
    const fetchFn = wholeFetch(() => 8);
    expect(await downloadExample(ABDO, { fetch: fetchFn, store: mem.store })).toBe('done');
    expect(vi.mocked(fetchFn)).toHaveBeenCalledTimes(2);
    expect([...mem.files.keys()].sort()).toEqual(['CT_Abdo.nii.gz', 'liver_vessel_band.json', 'liver_vessel_band.onnx']);
  });
});

describe('downloadExample: failures', () => {
  const failure = async (p: Promise<unknown>) => {
    const e = await p.then(
      () => null,
      (x: unknown) => x
    );
    expect(e).toBeInstanceOf(ExampleDownloadError);
    return (e as ExampleDownloadError).failure;
  };

  it('a server error names the status and stores nothing', async () => {
    const mem = memoryStore();
    const fetchFn = vi.fn(async () => new Response('Not found', { status: 404 })) as unknown as typeof fetch;
    expect(await failure(downloadExample(ABDO, { fetch: fetchFn, store: mem.store }))).toEqual({ kind: 'server', status: 404 });
    expect(mem.files.size).toBe(0);
    // It stops at the first failure: one request, not one per file.
    expect(vi.mocked(fetchFn)).toHaveBeenCalledTimes(1);
  });

  it('a request that fails is a lost connection, with nothing saved', async () => {
    const mem = memoryStore();
    const fetchFn = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))) as unknown as typeof fetch;
    expect(await failure(downloadExample(ABDO, { fetch: fetchFn, store: mem.store }))).toEqual({ kind: 'connection', saved: 0, total: 3 });
    expect(mem.files.size).toBe(0);
  });

  it('a stream that breaks half way keeps the finished files and no part of the broken one', async () => {
    const mem = memoryStore();
    const second = controlled({ 'content-length': '40' });
    const fetchFn = vi.fn(async (url: string | URL | Request) =>
      String(url).endsWith('CT_Abdo.nii.gz') ? new Response(bytes(100), { headers: { 'content-length': '100' } }) : second.resp
    ) as unknown as typeof fetch;
    const run = downloadExample(ABDO, { fetch: fetchFn, store: mem.store });
    await tick();
    await tick();
    second.push(20);
    await tick();
    second.fail(new TypeError('network error'));
    expect(await failure(run)).toEqual({ kind: 'connection', saved: 1, total: 3 });
    expect([...mem.files.keys()]).toEqual(['CT_Abdo.nii.gz']);
  });

  it('when the browser will not keep a file, what it kept of it is removed', async () => {
    const mem = memoryStore();
    const store: ExampleStore = {
      ...mem.store,
      write: async (n, d) => {
        // Half the file lands, then the quota is hit.
        mem.files.set(n, d.subarray(0, d.byteLength / 2));
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      },
    };
    const f = await failure(downloadExample('brain-mr-mni', { fetch: wholeFetch(() => 64), store }));
    expect(f).toEqual({ kind: 'storage', bytes: 64 });
    expect(mem.removed).toEqual(['mni152.nii.gz']);
    expect(mem.files.size).toBe(0);
  });

  it('an unknown example is refused before any request', async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    await expect(downloadExample('nope', { fetch: fetchFn, store: memoryStore().store })).rejects.toThrow(/Unknown example/);
    expect(vi.mocked(fetchFn)).not.toHaveBeenCalled();
  });
});
