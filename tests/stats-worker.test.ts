/**
 * Issue #161: the Readers vs AI bootstrap and the permutation test run in the
 * stats worker, with progress and cancel, and in the page where no worker
 * starts (node has none). Either way the result is the pure function's, to the
 * bit; a cancelled job never delivers; the page never shows an older input's
 * numbers. Made-up seeded tables (tests/perf/golden.ts).
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canon, diffs, readsTable } from './perf/golden';
import { readersVsAi } from '../src/lib/agreement/reader-band';
import { permutationTest } from '../src/lib/stats/paired-tests';
import { computeStats, type StatsJob, type StatsMessage } from '../src/lib/stats/stats-job';
import { runStats, StatsCancelled } from '../src/lib/stats/stats-runner';
import { jobView, type Held } from '../src/components/useStatsJob';

const reads = readsTable(300, 4, 1);
const readersJob: StatsJob = { kind: 'readersVsAi', input: reads };

/** A worker that runs the job in this thread on the next tick, as stats.worker.ts does. */
class FakeWorker {
  listeners: Record<string, Array<(e: unknown) => void>> = {};
  terminated = false;
  posted: unknown[] = [];
  constructor(private readonly behave: 'run' | 'fail-to-load' | 'crash-after-progress' | 'post-error' = 'run') {}
  addEventListener(type: string, fn: (e: unknown) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  emit(type: string, e: unknown) {
    if (!this.terminated) for (const fn of this.listeners[type] ?? []) fn(e);
  }
  postMessage(job: StatsJob) {
    this.posted.push(job);
    setTimeout(() => {
      if (this.behave === 'fail-to-load') return this.emit('error', { message: 'could not load' });
      const send = (m: StatsMessage) => this.emit('message', { data: m });
      // What stats.worker.ts posts when the job throws (for example an empty input).
      if (this.behave === 'post-error') {
        send({ type: 'progress', fraction: 0.2 });
        return send({ type: 'error', message: 'boom' });
      }
      if (this.behave === 'crash-after-progress') {
        send({ type: 'progress', fraction: 0.1 });
        return this.emit('error', { message: 'out of memory' });
      }
      const result = computeStats(job, (fraction) => send({ type: 'progress', fraction }));
      // Structured clone keeps NaN and -0, as postMessage does.
      send({ type: 'done', result: structuredClone(result) });
    }, 0);
  }
  terminate() {
    this.terminated = true;
  }
}

afterEach(() => vi.unstubAllGlobals());

describe('runStats', () => {
  it('without a worker (node), runs in the page and gives the same result to the bit', async () => {
    expect(typeof Worker).toBe('undefined');
    const progress: number[] = [];
    const r = await runStats(readersJob, { onProgress: (f) => progress.push(f) }).result;
    expect(canon(r)).toBe(canon(readersVsAi(reads)));
    expect(progress.at(-1)).toBe(1);
    expect(progress).toEqual([...progress].sort((a, b) => a - b));
    const d = diffs(500, 2);
    expect(canon(await runStats({ kind: 'permutationTest', d }).result)).toBe(canon(permutationTest(d)));
  });

  it('in a worker: progress, then the same result to the bit, and the worker is let go', async () => {
    const w = new FakeWorker();
    const progress: number[] = [];
    const r = await runStats(readersJob, { makeWorker: () => w as unknown as Worker, onProgress: (f) => progress.push(f) }).result;
    expect(canon(r)).toBe(canon(readersVsAi(reads)));
    expect(progress.length).toBeGreaterThan(10);
    expect(w.terminated).toBe(true);
  });

  it('cancel stops the worker and the result never arrives', async () => {
    const w = new FakeWorker();
    const job = runStats(readersJob, { makeWorker: () => w as unknown as Worker });
    job.cancel();
    await expect(job.result).rejects.toBeInstanceOf(StatsCancelled);
    expect(w.terminated).toBe(true);
  });

  it('cancel before the in-page run starts: nothing is computed', async () => {
    const spy = vi.fn();
    const job = runStats(readersJob, { makeWorker: () => null, onProgress: spy });
    job.cancel();
    await expect(job.result).rejects.toBeInstanceOf(StatsCancelled);
    await new Promise((r) => setTimeout(r, 20));
    expect(spy).not.toHaveBeenCalled();
  });

  it('a worker that cannot load: runs in the page instead', async () => {
    const r = await runStats(readersJob, { makeWorker: () => new FakeWorker('fail-to-load') as unknown as Worker }).result;
    expect(canon(r)).toBe(canon(readersVsAi(reads)));
  });

  it('a worker that stops half way: an error, not a result', async () => {
    await expect(runStats(readersJob, { makeWorker: () => new FakeWorker('crash-after-progress') as unknown as Worker }).result).rejects.toThrow(/stopped/);
  });

  it('a worker that answers with an error: the job fails with its message, and the page shows the error', async () => {
    const w = new FakeWorker('post-error');
    const err = await runStats(readersJob, { makeWorker: () => w as unknown as Worker }).result.then(
      () => null,
      (e: unknown) => e
    );
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(StatsCancelled);
    expect((err as Error).message).toBe('boom');
    expect(w.terminated).toBe(true);
    // The state useStatsJob keeps for a job that rejected with an Error that is not StatsCancelled.
    const input = {};
    const actions = { cancel: () => undefined, retry: () => undefined };
    const held: Held<unknown> = { input, run: 0, status: 'error', progress: 0, message: (err as Error).message };
    expect(jobView(held, input, 0, actions)).toMatchObject({ status: 'error', message: 'boom' });
  });

  it('a worker that cannot be made: runs in the page', async () => {
    const r = await runStats(readersJob, {
      makeWorker: () => {
        throw new Error('refused');
      },
    }).result;
    expect(canon(r)).toBe(canon(readersVsAi(reads)));
  });
});

describe('the stats worker', () => {
  it('answers a job with progress, then the result', async () => {
    const posted: StatsMessage[] = [];
    const scope: { onmessage?: (e: MessageEvent) => void; postMessage: (m: StatsMessage) => void } = { postMessage: (m) => posted.push(m) };
    vi.stubGlobal('self', scope);
    await import('../src/workers/stats.worker');
    scope.onmessage!({ data: readersJob } as MessageEvent);
    expect(posted.at(-1)).toEqual({ type: 'done', result: readersVsAi(reads) });
    expect(posted.filter((m) => m.type === 'progress').length).toBeGreaterThan(10);
    scope.onmessage!({ data: { kind: 'permutationTest', d: [] } } as MessageEvent);
    expect(posted.at(-1)).toEqual({ type: 'error', message: 'permutationTest: empty input.' });
  });
});

describe('what the page shows', () => {
  const actions = { cancel: () => undefined, retry: () => undefined };
  const a = {};
  const b = {};
  const done = (input: unknown, run = 0): Held<string> => ({ input, run, status: 'done', progress: 1, result: 'numbers' });

  it('a result only for the input it was computed from', () => {
    expect(jobView(done(a), a, 0, actions)).toMatchObject({ status: 'done', result: 'numbers' });
    // The input changed and its job has not started yet: working, not the older numbers.
    expect(jobView(done(a), b, 0, actions)).toMatchObject({ status: 'working', progress: 0 });
    // A retry was asked for: the earlier run's result is not shown.
    expect(jobView(done(a), a, 1, actions)).toMatchObject({ status: 'working' });
    expect(jobView(null, a, 0, actions)).toMatchObject({ status: 'working' });
  });

  it('progress, cancelled and failed for this input', () => {
    expect(jobView({ input: a, run: 0, status: 'working', progress: 0.4 }, a, 0, actions)).toMatchObject({ status: 'working', progress: 0.4 });
    expect(jobView({ input: b, run: 0, status: 'working', progress: 0.4 }, a, 0, actions)).toMatchObject({ status: 'working', progress: 0 });
    expect(jobView({ input: a, run: 0, status: 'cancelled', progress: 0 }, a, 0, actions).status).toBe('cancelled');
    expect(jobView({ input: a, run: 0, status: 'error', progress: 0, message: 'x' }, a, 0, actions)).toMatchObject({ status: 'error', message: 'x' });
  });

  it('the Readers vs AI result says it is working, with Cancel, before any number', { timeout: 60_000 }, async () => {
    const { ReadersResultLoaded } = await import('../src/components/evaluate/ReadersResult');
    const table = { id: 'r1', readers: reads.readers, cases: reads.values.map((_, i) => `c${i}`), values: reads.values, ai: { name: 'CAD-X', values: reads.ai }, reference: null };
    const html = renderToStaticMarkup(createElement(ReadersResultLoaded, { reads: table as never, name: 'CAD-X' }));
    expect(html).toContain('Working out the interval…');
    expect(html).toMatch(/<button[^>]*>Cancel<\/button>/);
    expect(html).not.toMatch(/\d+\.\d%/);
    expect(html).not.toContain('data-testid="readers-sentence"');
  });
});
