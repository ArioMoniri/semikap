import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchViewerStart } from '../src/lib/offline/assets';

/**
 * The shell's "can the viewer start offline?" check (OhifViewer). It judges
 * the document it was set for, and only until that document has started
 * (issue 124): opening a study offline restarts the viewer, and while the new
 * document starts, the check left from the earlier one said "Connect once to
 * download the viewer…" though every file the viewer used was cached.
 */

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

describe('watchViewerStart', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a document that has not started in time, offline with viewer files missing, cannot start', async () => {
    const onCannotStart = vi.fn();
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => true, onCannotStart });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(onCannotStart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onCannotStart).toHaveBeenCalledTimes(1);
  });

  it('online, or with every viewer file cached, nothing is said', async () => {
    const onCannotStart = vi.fn();
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => false, onCannotStart });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('once the document has started, a restart for the next study is not taken for a viewer that cannot start', async () => {
    const onCannotStart = vi.fn();
    const started = deferred();
    let ready = false;
    watchViewerStart({ delayMs: 6_000, started: started.promise, isReady: () => ready, missing: async () => true, onCannotStart });
    // The document starts after 2 s.
    await vi.advanceTimersByTimeAsync(2_000);
    ready = true;
    started.resolve();
    // At 5 s another study is opened: the viewer restarts, and its new
    // document is still starting when the earlier check would fire.
    await vi.advanceTimersByTimeAsync(3_000);
    ready = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('a check that was dropped says nothing', async () => {
    const onCannotStart = vi.fn();
    const stop = watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => true, onCannotStart });
    await vi.advanceTimersByTimeAsync(3_000);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });
});
