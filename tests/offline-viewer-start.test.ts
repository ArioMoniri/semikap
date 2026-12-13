import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { watchViewerStart } from '../src/lib/offline/assets';

/**
 * The shell's "can the viewer start offline?" check (OhifViewer). It judges
 * the document it was set for, and only until that document has started
 * (issue 124): opening a study offline restarts the viewer, and while the new
 * document starts, the check left from the earlier one said "Connect once to
 * download the viewer…" though every file the viewer used was cached.
 */

/** The viewer document the check was set for. */
const DOC = {};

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
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => true, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(5_999);
    expect(onCannotStart).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(onCannotStart).toHaveBeenCalledTimes(1);
  });

  it('online, or with every viewer file cached, nothing is said', async () => {
    const onCannotStart = vi.fn();
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => false, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('once the document has started, a restart for the next study is not taken for a viewer that cannot start', async () => {
    const onCannotStart = vi.fn();
    const started = deferred();
    let ready = false;
    watchViewerStart({ delayMs: 6_000, started: started.promise, isReady: () => ready, missing: async () => true, document: () => DOC, onCannotStart });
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
    const stop = watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => true, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(3_000);
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('a check dropped while it asks whether files are missing says nothing', async () => {
    const onCannotStart = vi.fn();
    let answer!: (missing: boolean) => void;
    const missing = () => new Promise<boolean>((r) => (answer = r));
    const stop = watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(6_000);
    // The check fired and is waiting for Cache Storage; the document goes away meanwhile.
    stop();
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('a document that is ready, though `started` has not settled yet, has started', async () => {
    const onCannotStart = vi.fn();
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => true, missing: async () => true, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('a check whose files lookup fails says nothing and leaves no unhandled rejection', async () => {
    const onCannotStart = vi.fn();
    const missing = () => Promise.reject(new Error('Cache Storage blocked'));
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing, document: () => DOC, onCannotStart });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('belongs to its document: another document on screen when it fires (a restart before `started` settled) is not judged', async () => {
    const onCannotStart = vi.fn();
    let doc: object = DOC;
    // `started` never settles for the first document: the viewer restarted
    // inside the bridge's 100 ms poll, or was emptied while it started.
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing: async () => true, document: () => doc, onCannotStart });
    await vi.advanceTimersByTimeAsync(2_000);
    doc = {};
    await vi.advanceTimersByTimeAsync(8_000);
    expect(onCannotStart).not.toHaveBeenCalled();
  });

  it('belongs to its document while it asks whether files are missing too', async () => {
    const onCannotStart = vi.fn();
    let doc: object = DOC;
    let answer!: (missing: boolean) => void;
    const missing = () => new Promise<boolean>((r) => (answer = r));
    watchViewerStart({ delayMs: 6_000, started: new Promise(() => {}), isReady: () => false, missing, document: () => doc, onCannotStart });
    await vi.advanceTimersByTimeAsync(6_000);
    doc = {};
    answer(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(onCannotStart).not.toHaveBeenCalled();
  });
});
