/**
 * Review keeps one inference worker for the page, and every run's result is checked
 * against its run id (#162): src/lib/inference/worker-runs.ts. The worker here is a stand-in
 * that records what it is asked; tests/inference-worker.reuse*.test.ts cover the worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceInputs } from '../src/workers/inference.worker';

const h = vi.hoisted(() => ({
  workers: [] as Array<{ terminated: boolean; listeners: Record<string, Array<(e: Event) => void>>; released: number }>,
}));

vi.mock('comlink', () => ({
  wrap: (w: (typeof h.workers)[number]) => ({
    releaseSessions: async () => void w.released++,
  }),
}));
vi.mock('../src/lib/diagnostics/crash-log', () => ({ watchWorker: <W>(w: W) => w }));

class FakeWorker {
  terminated = false;
  listeners: Record<string, Array<(e: Event) => void>> = {};
  released = 0;
  constructor() {
    h.workers.push(this);
  }
  addEventListener(type: string, f: (e: Event) => void) {
    (this.listeners[type] ??= []).push(f);
  }
  terminate() {
    this.terminated = true;
  }
}
vi.stubGlobal('Worker', FakeWorker);

const { tagRun, reusingRuns, reviewInference, endReviewInference, noteReviewModel, OTHER_RUN_RESULT } = await import('../src/lib/inference/worker-runs');

const inputs = { modelBytes: new Uint8Array(1) } as unknown as InferenceInputs;
type Out = Awaited<ReturnType<ReturnType<typeof reusingRuns>['run']>>;

describe('worker runs: kept sessions and run ids', () => {
  beforeEach(() => {
    endReviewInference();
    h.workers.length = 0;
  });

  it('asks the worker to keep the session and gives each run its own id', () => {
    const a = tagRun(inputs);
    const b = tagRun(inputs, 2);
    expect(a.inputs.reuse).toEqual({ sessions: 1 });
    expect(b.inputs.reuse).toEqual({ sessions: 2 });
    expect(a.inputs.runId).not.toBe(b.inputs.runId);
    expect(inputs).not.toHaveProperty('runId');
  });

  it('a result for another run, or with no run id, is refused', async () => {
    const replies: Array<Partial<Out>> = [];
    const api = reusingRuns({
      run: async (i) => {
        const r = replies.shift()!;
        return { ...r, ...(r.runId === 'same' ? { runId: i.runId } : {}) } as Out;
      },
    });
    replies.push({ runId: 'same', labelCounts: { 1: 3 } });
    await expect(api.run(inputs, () => {})).resolves.toMatchObject({ labelCounts: { 1: 3 } });
    replies.push({ runId: 'run-0-old' });
    await expect(api.run(inputs, () => {})).rejects.toThrow(OTHER_RUN_RESULT);
    replies.push({});
    await expect(api.run(inputs, () => {})).rejects.toThrow(OTHER_RUN_RESULT);
  });

  it('Review keeps one worker from run to run', () => {
    const a = reviewInference();
    const b = reviewInference();
    expect(a).toBe(b);
    expect(h.workers).toHaveLength(1);
  });

  it('after a failed or stopped run the worker is ended and the next run starts a fresh one', () => {
    reviewInference();
    endReviewInference();
    expect(h.workers[0]!.terminated).toBe(true);
    reviewInference();
    expect(h.workers).toHaveLength(2);
    expect(h.workers[1]!.terminated).toBe(false);
  });

  it('a worker that crashed is replaced', () => {
    reviewInference();
    for (const f of h.workers[0]!.listeners.error ?? []) f(new Event('error'));
    expect(h.workers[0]!.terminated).toBe(true);
    reviewInference();
    expect(h.workers).toHaveLength(2);
  });

  it('another model or profile releases the kept sessions; the same one does not', async () => {
    reviewInference();
    noteReviewModel('p1|m1');
    noteReviewModel('p1|m1');
    await Promise.resolve();
    const before = h.workers[0]!.released;
    noteReviewModel('p1|m2');
    noteReviewModel('p2|m2');
    noteReviewModel(null);
    await Promise.resolve();
    expect(h.workers[0]!.released - before).toBe(3);
    expect(h.workers[0]!.terminated).toBe(false);
  });
});
