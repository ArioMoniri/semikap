/**
 * #190: "Starting viewer…" must not last for ever. A viewer document that does
 * not report ready in time is reloaded once on its own; when that start fails
 * too, the shell says so and only a person's "Try again" starts it again.
 * The three ways the document can be held back are forced here: it never
 * loads, it loads but its boot script never reports, it reports only after
 * the automatic reload.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OhifBridge, type TamiasOhifRegistry } from '../src/lib/ohif/bridge';
import {
  ViewerStart,
  type ViewerStartDiagnostics,
  type ViewerStartPhase,
} from '../src/lib/ohif/viewer-start';

afterEach(() => void vi.useRealTimers());

const ATTEMPT = 45_000;

/** A fake viewer frame: documents that the test decides start or not. */
function harness(opts: { startsOnLoad: (n: number) => boolean }) {
  const registry = {} as TamiasOhifRegistry;
  let loads = 0;
  let win: Record<string, unknown> | null = null;
  const load = () => {
    loads++;
    // A document that starts gets the globals the bridge waits for; one that does not stays empty.
    win = opts.startsOnLoad(loads)
      ? {
          services: {},
          commandsManager: {},
          cornerstone: {},
          cornerstoneTools: {},
          __tamiasBoot: true,
        }
      : { document: { readyState: 'complete' } };
  };
  const bridge = new OhifBridge(() => win as never, registry, 'http://app.test');
  const phases: ViewerStartPhase[] = [];
  const failures: ViewerStartDiagnostics[] = [];
  const reloads: number[] = [];
  const start = new ViewerStart({
    wait: (ms) => bridge.waitForReady(ms, { ownClock: true }),
    reload: () => {
      reloads.push(Date.now());
      load();
    },
    offline: async () => false,
    diagnose: () => bridge.startDiagnostics(),
    onPhase: (p, detail) => {
      phases.push(p);
      if (detail) failures.push(detail.diagnostics);
    },
    attemptMs: ATTEMPT,
  });
  load();
  return { bridge, start, phases, failures, reloads, loads: () => loads };
}

describe('ViewerStart (#190)', () => {
  it('a document that never reports: one automatic reload, then "did not start" and no further reload', async () => {
    vi.useFakeTimers();
    const h = harness({ startsOnLoad: () => false });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 500);
    expect(h.reloads).toHaveLength(1);
    expect(h.phases).toEqual(['starting', 'starting']);
    await vi.advanceTimersByTimeAsync(ATTEMPT + 500);
    expect(h.phases).toEqual(['starting', 'starting', 'failed']);
    // No loop: nothing more happens on its own.
    await vi.advanceTimersByTimeAsync(10 * ATTEMPT);
    expect(h.reloads).toHaveLength(1);
    expect(h.phases.at(-1)).toBe('failed');
    // What is cheap to know, and nothing else.
    expect(h.failures[0]).toEqual({
      readyState: 'complete',
      bootRan: false,
      globals: {
        services: false,
        commandsManager: false,
        cornerstone: false,
        cornerstoneTools: false,
      },
      assetFailures: 0,
      webglContextLost: false,
    });
  });

  it('a document that reports only after the automatic reload: ready, no message', async () => {
    vi.useFakeTimers();
    const h = harness({ startsOnLoad: (n) => n >= 2 });
    h.start.begin();
    await vi.advanceTimersByTimeAsync(ATTEMPT + 500);
    expect(h.phases).toEqual(['starting', 'starting', 'ready']);
    expect(h.reloads).toHaveLength(1);
  });

  it('"Try again" is a new start with its own automatic reload; a study open waiting meanwhile is not lost', async () => {
    vi.useFakeTimers();
    let good = false;
    const h = harness({ startsOnLoad: () => good });
    h.bridge.holdStart(true);
    h.start.begin();
    // A study was asked for while the viewer starts: the open waits for the viewer, however long the start takes.
    let opened = false;
    let failedOpen: unknown = null;
    void h.bridge.waitForReady(60_000).then(
      () => (opened = true),
      (e: unknown) => (failedOpen = e)
    );
    await vi.advanceTimersByTimeAsync(2 * ATTEMPT + 1_000);
    expect(h.phases.at(-1)).toBe('failed');
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(failedOpen).toBeNull();
    expect(opened).toBe(false);
    // The person tries again and the viewer starts this time.
    good = true;
    h.start.retry();
    await vi.advanceTimersByTimeAsync(500);
    expect(h.phases.at(-1)).toBe('ready');
    expect(opened).toBe(true);
    expect(h.reloads).toHaveLength(2);
  });

  it('a wait for the viewer keeps its own clock when no start is held', async () => {
    vi.useFakeTimers();
    const h = harness({ startsOnLoad: () => false });
    const waiting = h.bridge.waitForReady(1_000);
    const seen = expect(waiting).rejects.toThrow(/Timed out/);
    await vi.advanceTimersByTimeAsync(1_500);
    await seen;
  });

  it('after stop() nothing is reported', async () => {
    vi.useFakeTimers();
    const h = harness({ startsOnLoad: () => false });
    h.start.begin();
    h.start.stop();
    await vi.advanceTimersByTimeAsync(3 * ATTEMPT);
    expect(h.phases).toEqual(['starting']);
    expect(h.reloads).toHaveLength(0);
  });
});
