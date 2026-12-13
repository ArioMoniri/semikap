/**
 * Issue #113: two tabs of one profile write the same results file. An append
 * starts from the file as it is (issue #161), so it runs under a Web Lock
 * (`tamias.results.<file>`) as well as the in-tab queue; after a write the
 * other tabs are told, and refresh their results.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BenchmarkRecord } from '../src/lib/benchmark/types';
import type * as StoreModule from '../src/lib/benchmark/store';

type Store = typeof StoreModule;

/** One OPFS folder shared by every "tab"; reads are slow, so unlocked writes overlap. */
function sharedOpfs() {
  const files = new Map<string, string>();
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
          const text = files.get(name)!;
          await new Promise((r) => setTimeout(r, 20));
          return new Blob([text]);
        },
        // As OPFS: a copy of the file (with keepExistingData) that replaces it on close, so two
        // unlocked appends that both start from the old file lose one of them, as in a browser.
        async createWritable(opts?: { keepExistingData?: boolean }) {
          let text = opts?.keepExistingData ? files.get(name)! : '';
          let cursor = 0;
          return {
            async seek(position: number) {
              cursor = position;
            },
            async write(b: Uint8Array | string | { type: 'write'; position: number; data: Uint8Array }) {
              const positioned = typeof b === 'object' && !(b instanceof Uint8Array);
              const at = positioned ? b.position : cursor;
              const add = typeof b === 'string' ? b : new TextDecoder().decode(positioned ? b.data : b);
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
    async removeEntry(name: string) {
      files.delete(name);
    },
  };
  return dir;
}

/** Web Locks for every tab of this browser: one holder per name at a time. */
function sharedLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const names: string[] = [];
  return {
    names,
    request<T>(name: string, cb: () => Promise<T>): Promise<T> {
      names.push(name);
      const prev = tails.get(name) ?? Promise.resolve();
      const next = prev.then(cb, cb);
      tails.set(name, next.catch(() => undefined));
      return next;
    },
  };
}

/** BroadcastChannel between tabs (one bus; a channel never hears itself). */
function sharedBus() {
  const open = new Set<{ name: string; onmessage: ((e: MessageEvent) => void) | null }>();
  class Channel {
    onmessage: ((e: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
      open.add(this);
    }
    postMessage(data: unknown) {
      for (const c of open) if (c !== this && c.name === this.name) queueMicrotask(() => c.onmessage?.({ data } as MessageEvent));
    }
    close() {
      open.delete(this);
    }
  }
  return Channel;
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

/** A fresh copy of the store module: its own in-tab queue, as a second tab has. */
async function tab(): Promise<Store> {
  vi.resetModules();
  return import('../src/lib/benchmark/store');
}

let locks: ReturnType<typeof sharedLocks>;
beforeEach(() => {
  locks = sharedLocks();
  const dir = sharedOpfs();
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir }, locks });
  vi.stubGlobal('BroadcastChannel', sharedBus());
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const ids = async (s: Store) => (await s.listRecords('p')).map((r) => r.id).sort();

describe('two tabs of one profile', () => {
  it('append at the same time and both batches survive (Web Locks around the read and the rewrite)', async () => {
    const a = await tab();
    const b = await tab();
    expect(a).not.toBe(b);
    await Promise.all([a.appendRecords('p', [1, 2, 3].map(rec)), b.appendRecords('p', [4, 5].map(rec)), a.appendRecord('p', rec(6))]);
    expect(await ids(a)).toEqual(['r-1', 'r-2', 'r-3', 'r-4', 'r-5', 'r-6']);
    expect(await ids(b)).toEqual(['r-1', 'r-2', 'r-3', 'r-4', 'r-5', 'r-6']);
    expect(new Set(locks.names).size).toBe(1);
    expect(locks.names[0]).toMatch(/^tamias\.results\./);
    // Another profile has its own lock.
    await a.appendRecords('q', [rec(7)]);
    expect(new Set(locks.names).size).toBe(2);
  });

  it('a clear in one tab and an append in another both land, one after the other', async () => {
    const a = await tab();
    const b = await tab();
    await a.appendRecords('p', [rec(1)]);
    await Promise.all([a.clearRecords('p'), b.appendRecords('p', [rec(2)])]);
    expect(await ids(a)).toEqual(['r-2']);
  });

  it('without Web Locks, writes in one tab still take turns', async () => {
    const dir = sharedOpfs();
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => dir } });
    const a = await tab();
    await Promise.all([a.appendRecords('p', [1, 2].map(rec)), a.appendRecords('p', [3].map(rec))]);
    expect(await ids(a)).toEqual(['r-1', 'r-2', 'r-3']);
  });

  it('after a write the other tabs hear which profile changed; the writing tab does not hear itself', async () => {
    const a = await tab();
    const b = await tab();
    const heardA: string[] = [];
    const heardB: string[] = [];
    const offA = a.onRecordsChanged((p) => heardA.push(p));
    const offB = b.onRecordsChanged((p) => heardB.push(p));
    await a.appendRecords('p', [rec(1)]);
    await a.clearRecords('q');
    await new Promise((r) => setTimeout(r, 0));
    expect(heardB).toEqual(['p', 'q']);
    expect(heardA).toEqual([]);
    offA();
    offB();
    await b.appendRecords('p', [rec(2)]);
    await new Promise((r) => setTimeout(r, 0));
    expect(heardA).toEqual([]);
  });

  it("a tab refreshes its Leaderboard results when another tab writes the active profile's file", async () => {
    const writer = await tab();
    vi.resetModules();
    const { startResultsSync } = await import('../src/lib/state/results-sync');
    const { useBenchmarkStore } = await import('../src/lib/state/benchmarkStore');
    useBenchmarkStore.getState().setCurrentProfile('p');
    useBenchmarkStore.getState().setRecords([]);
    const stop = startResultsSync();
    await writer.appendRecords('p', [1, 2].map(rec));
    await vi.waitFor(() => expect(useBenchmarkStore.getState().records.map((r) => r.id)).toEqual(['r-1', 'r-2']));
    // Another profile's file changing leaves this one's results alone.
    useBenchmarkStore.getState().setRecords([rec(9)]);
    await writer.appendRecords('q', [rec(3)]);
    await new Promise((r) => setTimeout(r, 60));
    expect(useBenchmarkStore.getState().records.map((r) => r.id)).toEqual(['r-9']);
    stop();
  });
});
