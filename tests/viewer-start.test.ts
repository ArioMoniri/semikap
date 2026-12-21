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
  newAttemptClock,
  testStartBounds,
  type ViewerStartProgress,
  type ViewerStartDecision,
  type ViewerStartDiagnostics,
  type ViewerStartPhase,
} from '../src/lib/ohif/viewer-start';

afterEach(() => void vi.useRealTimers());

const ATTEMPT = 45_000;
const { documentLoadingMs: DOC_LOADING, partQuietMs: PART_QUIET, attemptCapMs: ATTEMPT_CAP, deadlineMs: DEADLINE } = VIEWER_START_BOUNDS;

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
function harness(opts: { startsOnLoad?: (n: number) => boolean; now?: () => number; onLoad?: (doc: FakeDoc, n: number) => void } = {}) {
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
    opts.onLoad?.(doc, loads);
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
  const nothing: ViewerStartProgress = { documentLoading: false, partPending: false, resources: 3 };
  const docLoading: ViewerStartProgress = { ...nothing, documentLoading: true };
  const part: ViewerStartProgress = { ...nothing, partPending: true };
  /** Look every second from 0 to `untilMs` (inclusive) with the same progress; the last verdict. */
  const lookUntil = (p: ViewerStartProgress, untilMs: number, clock = newAttemptClock({ elapsedMs: 0 }, 0, 3)) => {
    let v = judgeStart(clock, p, 0);
    for (let t = 1_000; t <= untilMs; t += 1_000) v = judgeStart(clock, p, t);
    return v;
  };

  it('a file that came in is progress, and restarts the quiet time', () => {
    const c = newAttemptClock({ elapsedMs: 0 }, 0, 3);
    lookUntil(nothing, 30_000, c);
    expect(judgeStart(c, { ...nothing, resources: 4 }, 31_000)).toEqual({ act: 'wait', why: 'files arriving' });
    expect(c).toMatchObject({ resources: 4, quietMs: 0 });
  });

  it('nothing on its way and nothing in for 45 s: no progress', () => {
    expect(lookUntil(nothing, ATTEMPT - 1_000)).toEqual({ act: 'wait', why: 'no report yet' });
    expect(lookUntil(nothing, ATTEMPT)).toEqual({ act: 'give up', why: 'no progress' });
  });

  it('the document still loading its own scripts is given 5 minutes with nothing in (the bundle on a slow link)', () => {
    expect(lookUntil(docLoading, DOC_LOADING - 1_000)).toEqual({ act: 'wait', why: 'document loading' });
    expect(lookUntil(docLoading, DOC_LOADING)).toEqual({ act: 'give up', why: 'download stalled' });
  });

  it('a part loaded on demand after the document loaded is given 2 minutes with nothing in, then it is stalled', () => {
    expect(lookUntil(part, PART_QUIET - 1_000)).toEqual({ act: 'wait', why: 'part on its way' });
    expect(lookUntil(part, PART_QUIET)).toEqual({ act: 'give up', why: 'download stalled' });
  });

  it('files coming in extend one document to 8 minutes, and the whole start to 10', () => {
    const c = newAttemptClock({ elapsedMs: 0 }, 0, 0);
    let v = judgeStart(c, docLoading, 0);
    for (let t = 1_000; t <= ATTEMPT_CAP; t += 1_000) v = judgeStart(c, { ...docLoading, resources: t }, t);
    expect(v).toEqual({ act: 'give up', why: 'attempt too long' });
    const second = newAttemptClock({ elapsedMs: DEADLINE - 2_000 }, 0, 0);
    expect(judgeStart(second, { ...docLoading, resources: 1 }, 1_000).act).toBe('wait');
    expect(judgeStart(second, { ...docLoading, resources: 2 }, 2_000)).toEqual({ act: 'give up', why: 'deadline' });
  });

  it('a timer that fires late counts, up to five looks; a sleep of an hour counts as five seconds', () => {
    const c = newAttemptClock({ elapsedMs: 0 }, 0, 3);
    judgeStart(c, nothing, 4_000);
    expect(c.elapsedMs).toBe(4_000);
    expect(judgeStart(c, nothing, 4_000 + 3_600_000)).toEqual({ act: 'wait', why: 'no report yet' });
    expect(c.elapsedMs).toBe(9_000);
    expect(c.start.elapsedMs).toBe(9_000);
  });

  it('the bounds keep their order, and the whole start is bound to 10 minutes', () => {
    expect(ATTEMPT).toBe(VIEWER_START_BOUNDS.attemptMs);
    expect(ATTEMPT).toBeLessThan(PART_QUIET);
    expect(PART_QUIET).toBeLessThan(DOC_LOADING);
    expect(DOC_LOADING).toBeLessThan(ATTEMPT_CAP);
    expect(ATTEMPT_CAP).toBeLessThan(DEADLINE);
    expect(DEADLINE).toBe(10 * 60_000);
  });
});

describe('testStartBounds, the browser tests\' hook', () => {
  it('shortens bounds, never lengthens them, and ignores what is not a number of milliseconds', () => {
    expect(testStartBounds(undefined)).toEqual({});
    expect(testStartBounds({})).toEqual({});
    expect(testStartBounds({ __tamiasViewerStartMs: 4_000 })).toEqual({ bounds: { attemptMs: 4_000 }, tickMs: 250 });
    expect(
      testStartBounds({
        __tamiasViewerStartMs: 4_000,
        __tamiasViewerStartBounds: { documentLoadingMs: 20_000, partQuietMs: 8_000, attemptCapMs: 60_000, deadlineMs: 90_000 },
      }).bounds
    ).toEqual({ attemptMs: 4_000, documentLoadingMs: 20_000, partQuietMs: 8_000, attemptCapMs: 60_000, deadlineMs: 90_000 });
    // Above the real bounds, under 1 s, or not a number: not taken.
    expect(
      testStartBounds({
        __tamiasViewerStartMs: ATTEMPT + 1,
        __tamiasViewerStartBounds: { documentLoadingMs: DOC_LOADING + 1, partQuietMs: 999, attemptCapMs: '60000', deadlineMs: DEADLINE * 2 },
      })
    ).toEqual({});
    expect(testStartBounds({ __tamiasViewerStartBounds: { deadlineMs: DEADLINE, attemptMs: 1_000 } }).bounds).toEqual({ deadlineMs: DEADLINE });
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

  it('a start whose files keep arriving is reloaded after 8 minutes and says it did not start at 10', async () => {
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

  it('a viewer still downloading on a slow link is not reloaded while its files keep coming in (6.7 minutes)', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.doc.loading = true; // the 17 MB bundle is still arriving
    h.start.begin();
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(h.reloads).toHaveLength(0);
    expect(h.phases).toEqual(['starting']);
    // The bundle is in (a file arrived); a lazily loaded chunk is still on its way: still not counted.
    h.doc.resources++;
    h.doc.loading = false;
    h.doc.chunkPending = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.reloads).toHaveLength(0);
    // The chunk is in; files keep arriving: each one restarts the bound.
    h.doc.chunkPending = false;
    h.doc.resources++;
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(ATTEMPT - 5_000);
      h.doc.resources++;
    }
    expect(h.reloads).toHaveLength(0);
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases).toEqual(['starting', 'ready']);
    expect(h.decisions.filter((d) => d.acts).map((d) => d.decision)).toEqual(['ready']);
  });

  it('a cold start at 0.15 Mbit/s (the measured profile) is not reloaded and needs no message', async () => {
    vi.useFakeTimers();
    // Measured: 3.9 MB of brotli viewer files; app.bundle is one 2.7 MB file, about 145 s at 0.15 Mbit/s,
    // after about 30 s of the shell and the first small files. Then the parts loaded on demand, one
    // every 5 to 60 s, and the viewer reports at about 250 to 330 s.
    const h = harness();
    h.doc.loading = true;
    h.start.begin();
    for (let t = 0; t < 30; t += 6) {
      await vi.advanceTimersByTimeAsync(6_000);
      h.doc.resources++;
    }
    await vi.advanceTimersByTimeAsync(150_000); // the bundle, nothing else arrives meanwhile
    h.doc.resources++;
    h.doc.loading = false;
    h.doc.chunkPending = true;
    for (const gap of [5, 20, 60, 45, 10, 60, 30]) {
      await vi.advanceTimersByTimeAsync(gap * 1_000);
      h.doc.resources++;
    }
    h.doc.chunkPending = false;
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.reloads).toHaveLength(0);
    expect(h.phases).toEqual(['starting', 'ready']);
  });

  it('a document whose own scripts never finish is reloaded after 5 minutes, then "did not start" at 10', async () => {
    vi.useFakeTimers();
    const h = harness({ onLoad: (doc) => void (doc.loading = true) });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(DOC_LOADING - 2_000);
    expect(h.reloads).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(h.reloads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(DOC_LOADING + 1_000);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.filter((d) => d.acts).map((d) => [d.decision, d.attempt])).toEqual([
      ['download stalled', 1],
      ['reloaded', 1],
      // Its 5 minutes and the start's 10 end together.
      ['deadline', 2],
      ['did not start', 2],
    ]);
    expect(h.decisions.at(-1)!.elapsedMs).toBeLessThanOrEqual(DEADLINE + 1_000);
  });

  it('a part loaded on demand whose request never answers, in a fresh page, is stalled after 2 minutes (#237)', async () => {
    vi.useFakeTimers();
    // webpack's script element stays while the request hangs, in every document.
    const h = harness({ onLoad: (doc) => Object.assign(doc, { resources: 7, chunkPending: true }) });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(PART_QUIET + 1_000);
    expect(h.reloads).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(PART_QUIET + 1_000);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.find((d) => d.decision === 'did not start')!.elapsedMs).toBeLessThanOrEqual(2 * PART_QUIET + 1_000);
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
      expect([name, h.phases.filter((p) => p === 'failed').length]).toEqual([name, 1]);
      h.start.stop();
      vi.useRealTimers();
    }
  });

  it('timers of a busy page that fire late still count: five times late, reloaded five times sooner', async () => {
    vi.useFakeTimers();
    // Each second of timers is five seconds of real time (a page under heavy load).
    const t0 = Date.now();
    const h = harness({ now: () => t0 + (Date.now() - t0) * 5 });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT / 5 + 1_500);
    expect(h.reloads).toHaveLength(1);
  });

  it('a computer that sleeps for an hour mid-start does not wake to "did not start"', async () => {
    vi.useFakeTimers();
    let jump = 0;
    const h = harness({ now: () => Date.now() + jump });
    h.doc.loading = true;
    h.start.begin();
    await vi.advanceTimersByTimeAsync(20_000);
    jump = 60 * 60_000; // the lid closed for an hour
    await vi.advanceTimersByTimeAsync(2_000);
    expect(h.reloads).toHaveLength(0);
    expect(h.phases).toEqual(['starting']);
    expect(h.decisions.filter((d) => d.acts)).toEqual([]);
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases).toEqual(['starting', 'ready']);
  });

  it('the deadline counts from the start\'s first document: a load event that begins again does not restart it', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    const drip = setInterval(() => h.doc.resources++, 1_000);
    // The document's load event begins again (OhifViewer), now and then: the start's time goes on.
    for (let i = 0; i < 4; i++) {
      await vi.advanceTimersByTimeAsync(ATTEMPT_CAP - 60_000);
      h.start.begin();
    }
    clearInterval(drip);
    expect(h.phases.at(-1)).toBe('failed');
    expect(h.decisions.find((d) => d.decision === 'did not start')!.elapsedMs).toBeLessThanOrEqual(DEADLINE + 1_000);
    h.start.stop();
  });

  it('after "did not start", a document that loads late is waited for quietly: no "starting" again, no second message', async () => {
    vi.useFakeTimers();
    const h = harness();
    h.start.begin();
    await vi.advanceTimersByTimeAsync(2 * (ATTEMPT + 1_500));
    expect(h.phases).toEqual(['starting', 'starting', 'failed']);
    // The frame's document loads late, and the shell begins a start for it (OhifViewer on load).
    h.start.begin();
    await vi.advanceTimersByTimeAsync(DEADLINE);
    expect(h.phases).toEqual(['starting', 'starting', 'failed']);
    expect(h.reloads).toHaveLength(1);
    h.doc.ready = true;
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases).toEqual(['starting', 'starting', 'failed', 'ready']);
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
