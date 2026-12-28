/** @jsxRuntime automatic */
/** @jsxImportSource react */
/*
 * useStatsJob: Cancel stops the job the page shows, even when it is pressed
 * after a new input is drawn but before the effect that starts its job has run
 * (a press then held the previous job's cancel). A job started after a Cancel
 * never shows that Cancel.
 *
 * Real React, rendered into a bare container (the tests run in node, with no
 * DOM; the probe draws nothing). A press "between the commit and the effect"
 * is a layout effect: React runs every layout effect of a commit before any of
 * its passive effects, where useStatsJob starts its job.
 */
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { StatsJob } from '../src/lib/stats/stats-job';

interface Fake {
  job: unknown;
  cancel: ReturnType<typeof vi.fn>;
  finish(result: unknown): void;
}
const jobs: Fake[] = [];

vi.mock('../src/lib/stats/stats-runner', () => {
  class StatsCancelled extends Error {}
  return {
    StatsCancelled,
    runStats(job: unknown) {
      let finish: (r: unknown) => void = () => undefined;
      let fail: (e: unknown) => void = () => undefined;
      const result = new Promise((res, rej) => {
        finish = res;
        fail = rej;
      });
      let over = false;
      const fake: Fake = {
        job,
        cancel: vi.fn(() => {
          if (over) return;
          over = true;
          fail(new StatsCancelled());
        }),
        finish: (r) => {
          if (over) return;
          over = true;
          finish(r);
        },
      };
      jobs.push(fake);
      return { result, cancel: fake.cancel };
    },
  };
});

const { useStatsJob } = await import('../src/components/useStatsJob');
type State = ReturnType<typeof useStatsJob<object, StatsJob>>;

const toJob = (input: object) => ({ kind: 'test', input }) as unknown as StatsJob;

let seen: { input: object; state: State }[] = [];
let pressAt: object | null = null;

/** Shows the hook's state; presses Cancel right after the commit that first shows `pressAt`. */
function Probe({ input }: { input: object }) {
  const state = useStatsJob(input, toJob);
  seen.push({ input, state });
  useLayoutEffect(() => {
    if (pressAt === input && state.status === 'working') {
      pressAt = null;
      state.cancel();
    }
  });
  return null;
}

let root: Root;
const last = () => seen[seen.length - 1]!;
const show = (input: object) => act(() => root.render(<Probe input={input} />));
const settle = () => act(async () => undefined);

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // What react-dom reads of the page when it commits: no element has the focus.
  (globalThis as { window?: unknown }).window ??= { HTMLIFrameElement: class {} };
  jobs.length = 0;
  seen = [];
  pressAt = null;
  const container = {
    nodeType: 1,
    tagName: 'DIV',
    namespaceURI: 'http://www.w3.org/1999/xhtml',
    ownerDocument: null,
    addEventListener() {},
    removeEventListener() {},
  };
  root = createRoot(container as unknown as Element);
});

afterEach(() => act(() => root.unmount()));

describe('useStatsJob: Cancel', () => {
  it('stops the running job once its effect has run', async () => {
    const a = {};
    await show(a);
    expect(jobs).toHaveLength(1);
    await act(
      () => last().state.status === 'working' && (last().state as { cancel(): void }).cancel()
    );
    await settle();
    expect(jobs[0]!.cancel).toHaveBeenCalled();
    expect(last().state.status).toBe('cancelled');
  });

  it('pressed after a new input is drawn, before its job starts: stops the new job (the one on the page)', async () => {
    const a = {};
    const b = {};
    await show(a);
    pressAt = b;
    await show(b);
    await settle();
    // The job for b never runs on: it is stopped, or never started.
    const forB = jobs.filter((j) => (j.job as { input: object }).input === b);
    expect(forB.every((j) => j.cancel.mock.calls.length > 0)).toBe(true);
    forB.forEach((j) => j.finish('numbers for b'));
    await settle();
    expect(last().input).toBe(b);
    expect(last().state.status).toBe('cancelled');
  });

  it('a job started after a Cancel does not show it: Work it out, or a new input, runs again', async () => {
    const a = {};
    const b = {};
    await show(a);
    pressAt = b;
    await show(b);
    await settle();
    expect(last().state.status).toBe('cancelled');
    // Work it out: a new run of b, working, then done.
    await act(() => (last().state as { retry(): void }).retry());
    expect(last().state.status).toBe('working');
    jobs[jobs.length - 1]!.finish('numbers for b');
    await settle();
    expect(last().state).toMatchObject({ status: 'done', result: 'numbers for b' });
    // Back to a, then b again: neither is cancelled.
    await show(a);
    expect(last().state.status).toBe('working');
    jobs[jobs.length - 1]!.finish('numbers for a');
    await settle();
    expect(last().state).toMatchObject({ status: 'done', result: 'numbers for a' });
  });

  it('a Cancel pressed for one input is not kept for it: the same input shown again later runs', async () => {
    const a = {};
    const b = {};
    await show(a);
    pressAt = b;
    await show(b);
    await settle();
    expect(last().state.status).toBe('cancelled');
    await show(a);
    await show(b);
    await settle();
    expect(last().state.status).toBe('working');
    jobs[jobs.length - 1]!.finish('numbers for b');
    await settle();
    expect(last().state).toMatchObject({ status: 'done', result: 'numbers for b' });
  });
});
