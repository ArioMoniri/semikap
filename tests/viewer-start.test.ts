/**
 * #190: "Starting viewer…" must not last for ever. A viewer document that does
 * not report ready in time is reloaded once on its own; when that start fails
 * too, the shell says so and only a person's "Try again" starts it again.
 * The ways the document can be held back are forced here: it never loads, it
 * loads but its boot script never reports, it reports only after the
 * automatic reload, it is still downloading on a slow link, it reports after
 * the shell already said it did not start.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OhifBridge, VIEWER_DID_NOT_START, type TamiasOhifRegistry } from '../src/lib/ohif/bridge';
import { ViewerStart, type ViewerStartDiagnostics, type ViewerStartPhase } from '../src/lib/ohif/viewer-start';

afterEach(() => void vi.useRealTimers());

const ATTEMPT = 45_000;

interface FakeDoc {
  /** The globals the bridge waits for exist. */
  ready: boolean;
  /** The document at /ohif/ is still loading its scripts. */
  loading: boolean;
  /** Finished resource fetches of the document. */
  resources: number;
  /** A lazily loaded viewer chunk is still downloading (webpack's script element). */
  chunkPending: boolean;
}

/** A fake viewer frame: documents that the test decides start or not. */
function harness(opts: { startsOnLoad?: (n: number) => boolean } = {}) {
  const registry = {} as TamiasOhifRegistry;
  let loads = 0;
  const doc: FakeDoc = { ready: false, loading: false, resources: 0, chunkPending: false };
  const win = {
    get services() {
      return doc.ready ? {} : undefined;
    },
    get commandsManager() {
      return doc.ready ? {} : undefined;
    },
    get cornerstone() {
      return doc.ready ? {} : undefined;
    },
    get cornerstoneTools() {
      return doc.ready ? {} : undefined;
    },
    get __tamiasBoot() {
      return doc.ready;
    },
    location: { pathname: '/ohif/' },
    document: {
      get readyState() {
        return doc.loading ? 'interactive' : 'complete';
      },
      // OHIF's webpack loader adds a script element per lazily loaded part and removes it once the
      // part has arrived; it sets no data-webpack attribute (only nonce and src).
      querySelectorAll: (sel: string) =>
        sel.startsWith('script')
          ? [
              { src: 'http://app.test/ohif/tamias-boot.js' },
              { src: 'http://app.test/ohif/app.bundle.2ebc6810b560fb2f.js' },
              ...(doc.chunkPending ? [{ src: 'http://app.test/ohif/341.bundle.c13e4033ee4e5718.js' }] : []),
            ]
          : [],
    },
    performance: { getEntriesByType: () => new Array(doc.resources) },
  };
  const load = () => {
    loads++;
    Object.assign(doc, { ready: opts.startsOnLoad?.(loads) ?? false, loading: false, resources: 0, chunkPending: false });
  };
  const bridge = new OhifBridge(() => win as never, registry, 'http://app.test');
  const phases: ViewerStartPhase[] = [];
  const failures: ViewerStartDiagnostics[] = [];
  const reloads: number[] = [];
  const start = new ViewerStart({
    wait: (signal) => bridge.waitForReady(Number.POSITIVE_INFINITY, { ownClock: true, signal }),
    progress: () => bridge.startProgress(),
    reload: () => {
      reloads.push(Date.now());
      load();
    },
    offline: async () => false,
    diagnose: () => bridge.startDiagnostics(),
    onPhase: (p, detail) => {
      phases.push(p);
      if (p === 'starting') bridge.setStartState('starting');
      else if (p === 'failed') bridge.setStartState('failed');
      else bridge.setStartState('none');
      if (detail) failures.push(detail.diagnostics);
    },
    attemptMs: ATTEMPT,
  });
  load();
  return { bridge, start, doc, phases, failures, reloads, loads: () => loads };
}

describe('ViewerStart (#190)', () => {
  it('a document that never reports: one automatic reload, then "did not start" and no further reload', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.reloads).toHaveLength(1);
    expect(h.phases).toEqual(['starting', 'starting']);
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.phases).toEqual(['starting', 'starting', 'failed']);
    // No loop: nothing more happens on its own.
    await vi.advanceTimersByTimeAsync(10 * ATTEMPT);
    expect(h.reloads).toHaveLength(1);
    expect(h.phases.at(-1)).toBe('failed');
    // What is cheap to know, and nothing else.
    expect(h.failures[0]).toEqual({
      readyState: 'complete',
      bootRan: false,
      globals: { services: false, commandsManager: false, cornerstone: false, cornerstoneTools: false },
      assetFailures: 0,
      webglContextLost: false,
    });
  });

  it('a document that reports only after the automatic reload: ready, no message', async () => {
    vi.useFakeTimers();
    const h = harness({ startsOnLoad: (n) => n >= 2 });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.phases).toEqual(['starting', 'starting', 'ready']);
    expect(h.reloads).toHaveLength(1);
  });

  it('a document that reports after "did not start" was shown is noticed: ready, no Try again needed', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    await vi.advanceTimersByTimeAsync(2 * (ATTEMPT + 1_500));
    expect(h.phases.at(-1)).toBe('failed');
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases.at(-1)).toBe('ready');
    expect(h.reloads).toHaveLength(1);
  });

  it('"did not start" is said once, even when the wait then fails', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    await vi.advanceTimersByTimeAsync(2 * (ATTEMPT + 1_500));
    expect(h.phases.at(-1)).toBe('failed');
    // The quiet wait after "did not start" ends with an error (here: the viewer is marked unavailable).
    h.bridge.setUnavailable(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.phases.filter((p) => p === 'failed')).toHaveLength(1);
    expect(h.failures).toHaveLength(1);
  });

  it('a start whose files keep arriving is still given up after 10 minutes', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    // A file every second, for ever (a request retried in a loop): progress, but no start.
    const drip = setInterval(() => h.doc.resources++, 1_000);
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 5_000);
    expect(h.reloads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.reloads).toHaveLength(1);
    clearInterval(drip);
  });

  it('a viewer still downloading on a slow link is not reloaded: the bound runs once its files are in', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.loading = true; // the 17 MB bundle is still arriving
    h.start.begin();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(h.reloads).toHaveLength(0);
    expect(h.phases).toEqual(['starting']);
    // Loaded; a lazily loaded chunk is still on its way: still not counted.
    h.doc.loading = false;
    h.doc.chunkPending = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.reloads).toHaveLength(0);
    // Files keep arriving: each one restarts the bound.
    h.doc.chunkPending = false;
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(ATTEMPT - 5_000);
      h.doc.resources++;
    }
    expect(h.reloads).toHaveLength(0);
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases).toEqual(['starting', 'ready']);
  });

  it('a download that never finishes is not waited for for ever', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.loading = true;
    h.start.begin();
    await vi.advanceTimersByTimeAsync(5 * 60_000 + ATTEMPT + 2_000);
    expect(h.reloads).toHaveLength(1);
  });

  it('a later start (the next study reloads the viewer) gets its own automatic reload', async () => {
    vi.useFakeTimers();
    // The first document hangs and the automatic reload starts the viewer.
    const h = harness({ startsOnLoad: (n) => n === 2 || n === 3 });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.phases).toEqual(['starting', 'starting', 'ready']);
    expect(h.reloads).toHaveLength(1);
    // The viewer restarts for another study and this document hangs: one automatic reload again.
    h.doc.ready = false;
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.reloads).toHaveLength(2);
    expect(h.phases.at(-1)).toBe('ready');
  });

  it('"Try again" is a new start with its own automatic reload; a study open waiting meanwhile is not lost', async () => {
    vi.useFakeTimers();
    let good = false;
    const h = harness({ startsOnLoad: () => good });
    h.start.begin();
    // A study was asked for while the viewer starts: the open waits for the viewer, however long the start takes.
    let opened = false;
    let failedOpen: unknown = null;
    void h.bridge.waitForReady(60_000, { queue: true }).then(
      () => (opened = true),
      (e: unknown) => (failedOpen = e)
    );
    await vi.advanceTimersByTimeAsync(2 * (ATTEMPT + 1_500));
    expect(h.phases.at(-1)).toBe('failed');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(failedOpen).toBeNull();
    expect(opened).toBe(false);
    // Try again; this start hangs too: it gets its own automatic reload, then fails again.
    h.start.retry();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.reloads).toHaveLength(3);
    expect(h.phases.at(-1)).toBe('starting');
    await vi.advanceTimersByTimeAsync(ATTEMPT + 1_500);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.reloads).toHaveLength(3);
    // The person tries again and the viewer starts this time: the open goes ahead.
    good = true;
    h.start.retry();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases.at(-1)).toBe('ready');
    expect(opened).toBe(true);
    expect(h.reloads).toHaveLength(4);
  });

  it('while "did not start" shows, other waits (Run) fail at once with a plain message', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    // Run pressed while the viewer is still starting: it waits, then fails when the start fails.
    const run = h.bridge.waitForReady();
    const seen = expect(run).rejects.toThrow(VIEWER_DID_NOT_START);
    await vi.advanceTimersByTimeAsync(2 * (ATTEMPT + 1_500));
    expect(h.phases.at(-1)).toBe('failed');
    await vi.advanceTimersByTimeAsync(200);
    await seen;
    await expect(h.bridge.waitForReady()).rejects.toThrow(VIEWER_DID_NOT_START);
  });

  it('a wait for the viewer keeps its own clock when no start is held', async () => {
    vi.useFakeTimers();
    const h = harness();
    const waiting = h.bridge.waitForReady(1_000);
    const seen = expect(waiting).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(1_500);
    await seen;
  });

  it('a cancelled attempt reports nothing and does not reload', async () => {
    vi.useFakeTimers();
    const h = harness();
    const attempt = h.start.begin();
    attempt.cancel();
    await vi.advanceTimersByTimeAsync(3 * ATTEMPT);
    expect(h.phases).toEqual(['starting']);
    expect(h.reloads).toHaveLength(0);
    await attempt.done;
  });

  it('after stop() nothing is reported', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    h.start.stop();
    await vi.advanceTimersByTimeAsync(3 * ATTEMPT);
    expect(h.phases).toEqual(['starting']);
    expect(h.reloads).toHaveLength(0);
  });
});
