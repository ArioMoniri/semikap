/**
 * Appending many records at once reads and rewrites the profile file once, not once per
 * record (a 500-item foundation run used to rewrite the file 500 times).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appendRecord, appendRecords, listRecords } from '../src/lib/benchmark/store';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';

function fakeOpfs() {
  const files = new Map<string, string>();
  const stats = { writes: 0, reads: 0 };
  const dir = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle(name: string, opts?: { create?: boolean }) {
      if (!files.has(name)) {
        if (!opts?.create) throw new DOMException('missing', 'NotFoundError');
        files.set(name, '');
      }
      return {
        async getFile() {
          stats.reads++;
          return new Blob([files.get(name)!]);
        },
        // As OPFS: keepExistingData starts from the file; a write lands at the cursor (seek) or at its position.
        async createWritable(opts?: { keepExistingData?: boolean }) {
          stats.writes++;
          let text = opts?.keepExistingData ? files.get(name)! : '';
          let cursor = 0;
          return {
            async seek(position: number) {
              cursor = position;
            },
            async write(b: Uint8Array | { type: 'write'; position: number; data: Uint8Array }) {
              const at = b instanceof Uint8Array ? cursor : b.position;
              const add = new TextDecoder().decode(b instanceof Uint8Array ? b : b.data);
              text = text.slice(0, at) + add + text.slice(at + add.length);
              cursor = at + add.length;
            },
            async close() {
              files.set(name, text);
            },
          };
        },
      };
    },
  };
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir } });
  return stats;
}

function rec(i: number): BenchmarkRecord {
  return {
    schema: 'tamias.benchmark.v1',
    id: `r-${i}`,
    profileId: 'p',
    datasetName: 'd',
    task: 'embedding',
    model: { name: 'm', version: '1', sha256: 'x' },
    case: { caseId: `c-${i}`, imageName: `c-${i}.png` },
    runtime: { provider: 'wasm', inferMs: 1, totalMs: 1 },
    createdAt: '2026-12-07T00:00:00.000Z',
    appVersion: '0',
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('appendRecords', () => {
  it('one read and one write for a whole batch, after existing records', async () => {
    const stats = fakeOpfs();
    await appendRecord('p', rec(0));
    stats.writes = 0;
    stats.reads = 0;
    await appendRecords('p', [1, 2, 3, 4].map(rec));
    expect(stats.writes).toBe(1);
    expect(stats.reads).toBe(1);
    expect((await listRecords('p')).map((r) => r.id)).toEqual(['r-0', 'r-1', 'r-2', 'r-3', 'r-4']);
  });

  it('appends that overlap (two files imported at once) keep every record', async () => {
    fakeOpfs();
    await Promise.all([appendRecords('p', [1, 2, 3].map(rec)), appendRecord('p', rec(4)), appendRecords('p', [5, 6].map(rec))]);
    expect((await listRecords('p')).map((r) => r.id).sort()).toEqual(['r-1', 'r-2', 'r-3', 'r-4', 'r-5', 'r-6']);
  });

  it('an empty batch writes nothing', async () => {
    const stats = fakeOpfs();
    await appendRecords('p', []);
    expect(stats.writes).toBe(0);
  });
});
