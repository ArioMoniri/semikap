import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reloadApp, type ReloadState } from '../src/lib/offline/app-updates';

/**
 * N5 (review of #138): "Reload app" on the error screen can take up to 12 s
 * to find a fixed version. It says so at once, and says plainly when the page
 * is still here a while after the reload was asked for.
 */
describe('"Reload app" says what it is doing (N5)', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says "reloading" at once, while the new version is looked for', async () => {
    const states: ReloadState[] = [];
    let found!: () => void;
    reloadApp((s) => states.push(s), () => new Promise<void>((r) => (found = r)), 10_000);
    expect(states).toEqual(['reloading']);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(states).toEqual(['reloading']);
    found();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(states).toEqual(['reloading']);
  });

  it('gives up plainly when the page is still here after the reload was asked for', async () => {
    const states: ReloadState[] = [];
    reloadApp((s) => states.push(s), () => Promise.resolve(), 10_000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(states).toEqual(['reloading', 'failed']);
  });

  it('gives up at once when looking for a new version fails', async () => {
    const states: ReloadState[] = [];
    reloadApp((s) => states.push(s), () => Promise.reject(new Error('no')), 10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(states).toEqual(['reloading', 'failed']);
  });
});
