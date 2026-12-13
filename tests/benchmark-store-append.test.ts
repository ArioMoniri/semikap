/**
 * Issue #161: appending results writes only the new lines (it used to read,
 * parse and rewrite the whole file). The file bytes and what is read back are
 * those of the old read-modify-write; a last line cut short by a crash is
 * skipped and the next append starts on a new line; appends that overlap keep
 * every record; a quota error loses nothing for the session and leaves the
 * file as it was. Made-up records (tests/perf/golden.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendRecord, appendRecords, listRecords, parseNdjson, serializeNdjson } from '../src/lib/benchmark/store';
import { setStorageEnv } from '../src/lib/fs/storage-probe';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import { canon, segRecords } from './perf/golden';

interface FakeOpts {
  /** Throw this from every write to the file system (a full disk). */
  failWrites?: () => Error;
  /** An engine without positioned writes: createWritable refuses options. */
  noKeepExisting?: boolean;
  /** Throw this from every read of a file that is there (a read the browser refuses). */
  failReads?: () => Error;
  /** close() commits the new bytes and then rejects (a commit whose answer is lost). */
  closeCommitsThenThrows?: boolean;
}

/** OPFS as browsers do it: a writable is a copy that replaces the file on close and is dropped on abort. */
function fakeOpfs(opts: FakeOpts = {}) {
  const files = new Map<string, Uint8Array>();
  const stats = { getFile: 0, writables: 0, keepExisting: 0, bytesWritten: 0 };
  const dir = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name: string, o?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!o?.create) throw new DOMException('missing', 'NotFoundError');
        files.set(name, new Uint8Array(0));
      }
      return {
        async getFile() {
          stats.getFile++;
          if (opts.failReads) throw opts.failReads();
          return new Blob([files.get(name)! as Uint8Array<ArrayBuffer>]);
        },
        async createWritable(w?: { keepExistingData?: boolean }) {
          if (w && opts.noKeepExisting) throw new TypeError('createWritable takes no options here');
          stats.writables++;
          if (w?.keepExistingData) stats.keepExisting++;
          let copy = w?.keepExistingData ? files.get(name)!.slice() : new Uint8Array(0);
          let cursor = 0;
          let aborted = false;
          return {
            async seek(position: number) {
              cursor = position;
            },
            async write(d: Uint8Array | { type: 'write'; position: number; data: Uint8Array }) {
              if (opts.failWrites) throw opts.failWrites();
              const at = d instanceof Uint8Array ? cursor : d.position;
              const bytes = d instanceof Uint8Array ? d : d.data;
              stats.bytesWritten += bytes.length;
              const grown = new Uint8Array(Math.max(copy.length, at + bytes.length));
              grown.set(copy);
              grown.set(bytes, at);
              copy = grown;
              cursor = at + bytes.length;
            },
            async close() {
              if (!aborted) files.set(name, copy);
              if (opts.closeCommitsThenThrows) throw new DOMException('The operation failed.', 'UnknownError');
            },
            async abort() {
              aborted = true;
            },
          };
        },
      };
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
  };
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir } });
  const only = () => [...files.values()][0] ?? new Uint8Array(0);
  return {
    stats,
    text: () => new TextDecoder().decode(only()),
    set: (text: string) => {
      const name = [...files.keys()][0];
      files.set(name!, new TextEncoder().encode(text));
    },
  };
}

/** What the old appendRecords stored: read and parse the file, add the records, rewrite it. */
function oldAppend(text: string, records: readonly BenchmarkRecord[]): string {
  const existing = parseNdjson(text);
  existing.push(...records);
  return serializeNdjson(existing);
}

const recs = segRecords(60, 9);

beforeEach(() => setStorageEnv(null));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setStorageEnv(null);
});

describe('appendRecords writes only the new lines', () => {
  it('the same bytes and the same records read back as the old rewrite, batch after batch', async () => {
    const fs = fakeOpfs();
    const batches = [recs.slice(0, 10), recs.slice(10, 11), recs.slice(11, 40)];
    let old = '';
    for (const b of batches) {
      const before = fs.stats.bytesWritten;
      await appendRecords('p', b);
      old = oldAppend(old, b);
      expect(fs.text()).toBe(old);
      // Only the new lines (and one newline) were written.
      expect(fs.stats.bytesWritten - before).toBe(new TextEncoder().encode(serializeNdjson(b)).length + (before > 0 ? 1 : 0));
      expect(canon(await listRecords('p'))).toBe(canon(parseNdjson(old)));
    }
    expect(fs.stats.keepExisting).toBe(batches.length);
  });

  it('repeated ids (two imports of one file) read back as the old rewrite gave them', async () => {
    fakeOpfs();
    // The old rewrite stored the ids made unique (x~2); the append stores them as given and
    // they are made unique on read, which gives the same ids: making unique ids unique changes nothing.
    const batches = [recs.slice(0, 10), [{ ...recs[0]!, createdAt: 'later' }], recs.slice(5, 12), [recs[0]!, recs[0]!], [{ ...recs[1]!, id: `${recs[0]!.id}~2` }]];
    let old = '';
    for (const b of batches) {
      await appendRecords('p', b);
      old = oldAppend(old, b);
      expect(canon(await listRecords('p'))).toBe(canon(parseNdjson(old)));
    }
    expect(new Set((await listRecords('p')).map((r) => r.id)).size).toBe(batches.flat().length);
  });

  it('a last line cut short by a crash is never read as a record, and the next append starts on a new line', async () => {
    const fs = fakeOpfs();
    await appendRecords('p', recs.slice(0, 3));
    const whole = JSON.stringify(recs[3]);
    for (const cut of [1, 17, whole.length - 1]) {
      fs.set(`${serializeNdjson(recs.slice(0, 3))}\n${whole.slice(0, cut)}`);
      expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 3).map((r) => r.id));
      await appendRecord('p', recs[4]!);
      const lines = fs.text().split('\n');
      expect(lines.at(-2)).toBe(whole.slice(0, cut));
      expect(lines.at(-1)).toBe(JSON.stringify(recs[4]));
      expect((await listRecords('p')).map((r) => r.id)).toEqual([...recs.slice(0, 3), recs[4]!].map((r) => r.id));
    }
  });

  it('a file that ends on a newline gets no blank line', async () => {
    const fs = fakeOpfs();
    await appendRecords('p', recs.slice(0, 2));
    fs.set(`${fs.text()}\n`);
    await appendRecord('p', recs[2]!);
    expect(fs.text()).toBe(`${serializeNdjson(recs.slice(0, 2))}\n${JSON.stringify(recs[2])}`);
  });

  it('two appends at once (two files imported together) both land whole, in the order they were asked', async () => {
    const fs = fakeOpfs();
    await appendRecords('p', recs.slice(0, 5));
    await Promise.all([appendRecords('p', recs.slice(5, 25)), appendRecords('p', recs.slice(25, 45)), appendRecord('p', recs[45]!)]);
    expect(fs.text()).toBe(serializeNdjson(recs.slice(0, 46)));
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 46).map((r) => r.id));
  });

  it('a quota error: the file is left as it was, and every record stays readable for the session', async () => {
    const opts: FakeOpts = {};
    const fs = fakeOpfs(opts);
    await appendRecords('p', recs.slice(0, 5));
    const before = fs.text();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    opts.failWrites = () => new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    await appendRecords('p', recs.slice(5, 8));
    expect(fs.text()).toBe(before);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 8).map((r) => r.id));
    // Later appends go on in memory, after the same records.
    await appendRecord('p', recs[8]!);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 9).map((r) => r.id));
    expect(fs.text()).toBe(before);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toMatch(/QuotaExceededError/);
  });

  it('an engine without positioned writes rewrites the file, with the same bytes', async () => {
    const fs = fakeOpfs({ noKeepExisting: true });
    await appendRecords('p', recs.slice(0, 4));
    await appendRecords('p', recs.slice(4, 9));
    expect(fs.text()).toBe(serializeNdjson(recs.slice(0, 9)));
  });

  it('a file that is there but cannot be read: the append fails and the file keeps its bytes', async () => {
    const opts: FakeOpts = {};
    const fs = fakeOpfs(opts);
    await appendRecords('p', recs.slice(0, 5));
    const before = fs.text();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    opts.failReads = () => new DOMException('The file could not be read.', 'NotReadableError');
    await expect(appendRecords('p', recs.slice(5, 8))).rejects.toMatchObject({ name: 'NotReadableError' });
    expect(fs.text()).toBe(before);
    opts.failReads = undefined;
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 5).map((r) => r.id));
  });

  it('a close that fails after the browser committed: the records are in the file once', async () => {
    const opts: FakeOpts = {};
    const fs = fakeOpfs(opts);
    await appendRecords('p', recs.slice(0, 5));
    opts.closeCommitsThenThrows = true;
    await appendRecords('p', recs.slice(5, 8));
    opts.closeCommitsThenThrows = false;
    expect(fs.text()).toBe(serializeNdjson(recs.slice(0, 8)));
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 8).map((r) => r.id));
  });

  it('the same record appended twice in a row is kept twice, also where the file is rewritten', async () => {
    for (const opts of [{}, { noKeepExisting: true }] as FakeOpts[]) {
      setStorageEnv(null);
      const fs = fakeOpfs(opts);
      await appendRecords('p', recs.slice(0, 3));
      await appendRecord('p', recs[2]!);
      expect(fs.text()).toBe(serializeNdjson([...recs.slice(0, 3), recs[2]!]));
      expect(await listRecords('p')).toHaveLength(4);
    }
  });

  it('without OPFS (a private window) records are appended in memory', async () => {
    vi.stubGlobal('navigator', {});
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await appendRecords('p', recs.slice(0, 3));
    await appendRecord('p', recs[3]!);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(recs.slice(0, 4).map((r) => r.id));
  });

  it('appending to 32,000 stored records takes less than half the old read, parse and rewrite of them', { timeout: 120_000 }, async () => {
    const many = segRecords(32_000, 10);
    const fs = fakeOpfs();
    await appendRecords('p', many);
    const text = fs.text();
    const t = async (run: () => unknown) => {
      let best = Infinity;
      for (let i = 0; i < 3; i++) {
        const t0 = performance.now();
        await run();
        best = Math.min(best, performance.now() - t0);
      }
      return best;
    };
    // The baseline, measured here: what every append used to do on top of the file copy.
    const rewrite = await t(() => oldAppend(text, [recs[0]!]));
    const append = await t(() => appendRecord('p', recs[0]!));
    expect(append / rewrite).toBeLessThan(0.5);
  });
});
