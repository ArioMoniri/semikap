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
import {
  VIEWER_START_BOUNDS,
  ViewerStart,
  judgeStart,
  type AttemptClock,
  type ViewerStartDecision,
  type ViewerStartDiagnostics,
  type ViewerStartPhase,
} from '../src/lib/ohif/viewer-start';

afterEach(() => void vi.useRealTimers());

const ATTEMPT = 45_000;
const { loadingQuietMs: LOADING_QUIET, attemptCapMs: ATTEMPT_CAP, deadlineMs: DEADLINE } = VIEWER_START_BOUNDS;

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
function harness(opts: { startsOnLoad?: (n: number) => boolean; now?: () => number } = {}) {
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
  const decisions: ViewerStartDecision[] = [];
  const start = new ViewerStart({
    now: opts.now,
    onDecision: (d) => decisions.push(d),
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
  return { bridge, start, doc, phases, failures, reloads, decisions, loads: () => loads };
}

describe('judgeStart, the watchdog rule (#237)', () => {
  const at = (over: Partial<AttemptClock> = {}): AttemptClock => ({ attemptAt: 0, startAt: 0, lastFileAt: 0, resources: 3, ...over });
  const idle = { loading: false, resources: 3 };
  const loading = { loading: true, resources: 3 };

  it('a file that came in is progress, and restarts the quiet time', () => {
    const c = at();
    expect(judgeStart(c, { loading: false, resources: 4 }, 30_000)).toEqual({ act: 'wait', why: 'files arriving' });
    expect(c).toMatchObject({ resources: 4, lastFileAt: 30_000 });
    expect(judgeStart(c, { loading: false, resources: 4 }, 30_000 + ATTEMPT - 1)).toEqual({ act: 'wait', why: 'no report yet' });
  });

  it('nothing on its way and nothing in for 45 s: no progress', () => {
    expect(judgeStart(at(), idle, ATTEMPT - 1).act).toBe('wait');
    expect(judgeStart(at(), idle, ATTEMPT)).toEqual({ act: 'give up', why: 'no progress' });
  });

  it('a file on its way is given 2 minutes with nothing in, then it counts as stalled', () => {
    expect(judgeStart(at(), loading, ATTEMPT + 1)).toEqual({ act: 'wait', why: 'still downloading' });
    expect(judgeStart(at(), loading, LOADING_QUIET - 1)).toEqual({ act: 'wait', why: 'still downloading' });
    expect(judgeStart(at(), loading, LOADING_QUIET)).toEqual({ act: 'give up', why: 'download stalled' });
  });

  it('files coming in extend one document to 3 minutes, and the whole start to 4', () => {
    const now = ATTEMPT_CAP;
    expect(judgeStart(at(), { loading: true, resources: 9 }, now)).toEqual({ act: 'give up', why: 'attempt too long' });
    const second = at({ attemptAt: ATTEMPT_CAP, lastFileAt: DEADLINE - 1_000 });
    expect(judgeStart(second, { loading: true, resources: 9 }, DEADLINE)).toEqual({ act: 'give up', why: 'deadline' });
  });

  it('the bounds keep their order: no progress < a stalled download < one document < the whole start', () => {
    expect(ATTEMPT).toBe(VIEWER_START_BOUNDS.attemptMs);
    expect(ATTEMPT).toBeLessThan(LOADING_QUIET);
    expect(LOADING_QUIET).toBeLessThan(ATTEMPT_CAP);
    expect(ATTEMPT_CAP).toBeLessThan(DEADLINE);
    expect(DEADLINE).toBeLessThanOrEqual(4 * 60_000);
  });
});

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

  it('a start whose files keep arriving is reloaded after 3 minutes and says it did not start within 4', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    // A file every second, for ever (a request retried in a loop): progress, but no start.
    const drip = setInterval(() => h.doc.resources++, 1_000);
    await vi.advanceTimersByTimeAsync(ATTEMPT_CAP - 5_000);
    expect(h.reloads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.reloads).toHaveLength(1);
    expect(h.decisions.map((d) => d.decision)).toEqual(['no report yet', 'files arriving', 'attempt too long', 'reloaded', 'files arriving']);
    // The reloaded document drips too: the whole start's deadline ends it.
    await vi.advanceTimersByTimeAsync(DEADLINE - ATTEMPT_CAP - 10_000);
    expect(h.phases.at(-1)).toBe('starting');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.slice(-2).map((d) => d.decision)).toEqual(['deadline', 'did not start']);
    expect(h.reloads).toHaveLength(1);
    clearInterval(drip);
  });

  it('a viewer still downloading on a slow link is not reloaded while its files keep coming in', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.loading = true; // the 17 MB bundle is still arriving: nothing shows until it is in
    h.start.begin();
    await vi.advanceTimersByTimeAsync(LOADING_QUIET - 40_000);
    expect(h.reloads).toHaveLength(0);
    expect(h.phases).toEqual(['starting']);
    // It is in; a lazily loaded chunk is still on its way: still not counted.
    h.doc.resources++;
    h.doc.loading = false;
    h.doc.chunkPending = true;
    await vi.advanceTimersByTimeAsync(ATTEMPT + 5_000);
    expect(h.reloads).toHaveLength(0);
    // Files keep arriving: each one restarts the bound.
    h.doc.chunkPending = false;
    h.doc.resources++;
    await vi.advanceTimersByTimeAsync(ATTEMPT - 15_000);
    expect(h.reloads).toHaveLength(0);
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases).toEqual(['starting', 'ready']);
    expect(h.decisions.map((d) => d.decision)).toEqual([
      'still downloading',
      'files arriving',
      'still downloading',
      'files arriving',
      'no report yet',
      'ready',
    ]);
  });

  it('a download that never finishes is stalled, not still downloading: reloaded after 2 minutes, then "did not start" (#237)', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.loading = true;
    const load = h.loads();
    h.start.begin();
    await vi.advanceTimersByTimeAsync(LOADING_QUIET - 2_000);
    expect(h.reloads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.reloads).toHaveLength(1);
    expect(h.loads()).toBe(load + 1);
    // The reloaded document's request never answers either: the whole start's deadline ends it.
    h.doc.loading = true;
    await vi.advanceTimersByTimeAsync(DEADLINE - LOADING_QUIET);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.map((d) => [d.decision, d.attempt])).toEqual([
      ['still downloading', 1],
      ['download stalled', 1],
      ['reloaded', 1],
      ['no report yet', 2],
      ['still downloading', 2],
      ['deadline', 2],
      ['did not start', 2],
    ]);
    expect(h.decisions.at(-1)!.elapsedMs).toBeLessThanOrEqual(DEADLINE + 1_000);
  });

  it('a part loaded on demand whose request never answers, in a fresh page, is stalled too (#237)', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.resources = 7;
    h.doc.chunkPending = true; // webpack's script element stays while the request hangs
    h.start.begin();
    await vi.advanceTimersByTimeAsync(LOADING_QUIET + 1_000);
    expect(h.reloads).toHaveLength(1);
    h.doc.chunkPending = true;
    await vi.advanceTimersByTimeAsync(LOADING_QUIET + 1_000);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.find((d) => d.decision === 'did not start')!.elapsedMs).toBeLessThanOrEqual(DEADLINE);
  });

  it('every start ends with the viewer or "did not start" within the deadline, whatever the document shows', async () => {
    const patterns: Record<string, (doc: FakeDoc, t: number) => void> = {
      'nothing at all': () => undefined,
      'loading for ever': (doc) => void (doc.loading = true),
      'a part pending for ever': (doc) => void (doc.chunkPending = true),
      'a file every second': (doc) => void doc.resources++,
      'a file every 40 s while loading': (doc, t) => {
        doc.loading = true;
        if (t % 40 === 0) doc.resources++;
      },
      'a file every 100 s while a part is pending': (doc, t) => {
        doc.chunkPending = true;
        if (t % 100 === 0) doc.resources++;
      },
    };
    for (const [name, show] of Object.entries(patterns)) {
      vi.useFakeTimers();
      const h = harness();
      h.start.begin();
      let t = 0;
      const shown = setInterval(() => show(h.doc, ++t), 1_000);
      await vi.advanceTimersByTimeAsync(DEADLINE + 2_000);
      clearInterval(shown);
      expect([name, h.phases.at(-1)]).toEqual([name, 'failed']);
      expect([name, h.reloads.length]).toEqual([name, 1]);
      h.start.stop();
      vi.useRealTimers();
    }
  });

  it('the bound is the wall clock: timers of a busy page that fire late do not stretch it', async () => {
    vi.useFakeTimers();
    // Each second of timers is five seconds of real time (a page under heavy load).
    const t0 = Date.now();
    const h = harness({ now: () => t0 + (Date.now() - t0) * 5 });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT / 5 + 1_500);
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
