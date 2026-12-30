import { describe, expect, it } from 'vitest';
import { IMPORT_RETRY_DELAYS_MS, importWithRetry } from '../src/lib/offline/import-retry';

/** A load that fails `n` times with `message`, then gives `value`. */
function failing<T>(n: number, message: string, value: T) {
  let calls = 0;
  const load = () => (calls++ < n ? Promise.reject(new TypeError(message)) : Promise.resolve(value));
  return { load, calls: () => calls };
}

const NOT_FETCHED = 'Failed to fetch dynamically imported module: http://app.test/assets/PathologyShell-x.js';

describe('importWithRetry (#255)', () => {
  it('asks again for a part of the app whose load failed, after each delay, and gives what then loads', async () => {
    const waits: number[] = [];
    const l = failing(2, NOT_FETCHED, 'module');
    await expect(importWithRetry(l.load, { wait: async (ms) => void waits.push(ms) })).resolves.toBe('module');
    expect(l.calls()).toBe(3);
    expect(waits).toEqual(IMPORT_RETRY_DELAYS_MS.slice(0, 2));
  });

  it('gives up after the last delay with the last error', async () => {
    const waits: number[] = [];
    const l = failing(99, NOT_FETCHED, 'never');
    await expect(importWithRetry(l.load, { wait: async (ms) => void waits.push(ms) })).rejects.toThrow(NOT_FETCHED);
    expect(waits).toEqual([...IMPORT_RETRY_DELAYS_MS]);
    expect(l.calls()).toBe(IMPORT_RETRY_DELAYS_MS.length + 1);
  });

  it.each(['Importing a module script failed.', 'error loading dynamically imported module: x', 'Loading chunk 12 failed.'])(
    'treats "%s" as a load that may work again',
    async (message) => {
      const l = failing(1, message, 1);
      await expect(importWithRetry(l.load, { wait: async () => undefined })).resolves.toBe(1);
    }
  );

  it('does not ask again when the module loaded but failed to run', async () => {
    const l = failing(1, 'x is not a function', 1);
    await expect(importWithRetry(l.load, { wait: async () => undefined })).rejects.toThrow('x is not a function');
    expect(l.calls()).toBe(1);
  });
});
