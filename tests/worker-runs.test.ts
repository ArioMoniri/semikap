/**
 * Runs of the inference worker from the page (#162): src/lib/inference/worker-runs.ts.
 * Every result is checked against its run id, a kept session lets a run skip sending the
 * model again, and Review keeps one worker between runs, ended after the idle period, when
 * Review is left, and after a failure. The worker here is a stand-in that records what it is
 * asked; tests/inference-worker.reuse*.test.ts cover the worker itself.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InferenceInputs } from '../src/workers/inference.worker';

interface Sent {
  inputs: InferenceInputs;
  transferred: boolean;
}
const h = vi.hoisted(() => ({
  workers: [] as Array<{ terminated: boolean; listeners: Record<string, Array<(e: Event) => void>>; released: number; sent: Sent[] }>,
  transfers: new WeakSet<object>(),
  /** While set, a run waits for it. */
  gate: null as Promise<void> | null,
}));

vi.mock('comlink', () => ({
  transfer: <T extends object>(x: T) => (h.transfers.add(x), x),
  wrap: (w: (typeof h.workers)[number]) => ({
    run: async (inputs: InferenceInputs) => {
      w.sent.push({ inputs, transferred: h.transfers.has(inputs) });
      if (h.gate) await h.gate;
      return { runId: inputs.runId, labelCounts: {} };
    },
    hasSession: async () => true,
    releaseSessions: async () => void w.released++,
  }),
}));
vi.mock('../src/lib/diagnostics/crash-log', () => ({ watchWorker: <W>(w: W) => w }));

class FakeWorker {
  terminated = false;
  listeners: Record<string, Array<(e: Event) => void>> = {};
  released = 0;
  sent: Sent[] = [];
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

const { reusingRuns, reviewRun, endReviewInference, leaveReview, noteReviewModel, OTHER_RUN_RESULT, REVIEW_IDLE_MS } = await import('../src/lib/inference/worker-runs');
const { SESSION_GONE } = await import('../src/lib/inference/session-gone');

const inputs = (extra: Partial<InferenceInputs> = {}): InferenceInputs =>
  ({ voxels: new Int16Array(4), modelBytes: new Uint8Array(3), manifest: {}, ...extra }) as unknown as InferenceInputs;
type Out = Awaited<ReturnType<ReturnType<typeof reusingRuns>['run']>>;

/** A worker api stand-in recording what it is sent. */
function standIn(opts: { has?: boolean; gone?: number } = {}) {
  const sent: Sent[] = [];
  let gone = opts.gone ?? 0;
  return {
    sent,
    api: {
      run: async (i: InferenceInputs) => {
        sent.push({ inputs: i, transferred: h.transfers.has(i) });
        if (i.modelBytes.byteLength === 0 && gone > 0) {
          gone--;
          throw new Error(SESSION_GONE);
        }
        return { runId: i.runId } as Out;
      },
      hasSession: async () => opts.has ?? false,
    },
  };
}

describe('worker runs: run ids and kept sessions', () => {
  it('asks the worker to keep the session and gives each run its own id', async () => {
    const s = standIn();
    await reusingRuns(s.api).run(inputs(), () => {});
    await reusingRuns(s.api, 2).run(inputs(), () => {});
    await reusingRuns(s.api, 0).run(inputs(), () => {});
    expect(s.sent.map((x) => x.inputs.reuse)).toEqual([{ sessions: 1 }, { sessions: 2 }, undefined]);
    const ids = s.sent.map((x) => x.inputs.runId);
    expect(new Set(ids).size).toBe(3);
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
    await expect(api.run(inputs(), () => {})).resolves.toMatchObject({ labelCounts: { 1: 3 } });
    replies.push({ runId: 'run-0-old' });
    await expect(api.run(inputs(), () => {})).rejects.toThrow(OTHER_RUN_RESULT);
    replies.push({});
    await expect(api.run(inputs(), () => {})).rejects.toThrow(OTHER_RUN_RESULT);
  });

  it('with a kept session for the model key, the model bytes are not sent again', async () => {
    const s = standIn({ has: true });
    await reusingRuns(s.api, 1, { transferVoxels: true }).run(inputs({ modelKey: 'k' }), () => {});
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.inputs.modelBytes.byteLength).toBe(0);
    // Copied, not handed over: the run may have to be sent again.
    expect(s.sent[0]!.transferred).toBe(false);
  });

  it('a session gone by the time the run arrives: the run is sent once more, with the bytes', async () => {
    const s = standIn({ has: true, gone: 1 });
    const r = await reusingRuns(s.api, 1, { transferVoxels: true }).run(inputs({ modelKey: 'k' }), () => {});
    expect(s.sent.map((x) => x.inputs.modelBytes.byteLength)).toEqual([0, 3]);
    expect(s.sent[1]!.transferred).toBe(true);
    expect(r.runId).toBe(s.sent[1]!.inputs.runId);
  });

  it('bytes are always sent without a key, without reuse, for an ensemble, or with no kept session', async () => {
    const kept = standIn({ has: true });
    await reusingRuns(kept.api).run(inputs(), () => {});
    await reusingRuns(kept.api, 0).run(inputs({ modelKey: 'k' }), () => {});
    await reusingRuns(kept.api).run(inputs({ modelKey: 'k', manifest: { ensemble: {} } as InferenceInputs['manifest'] }), () => {});
    const none = standIn({ has: false });
    await reusingRuns(none.api).run(inputs({ modelKey: 'k' }), () => {});
    expect([...kept.sent, ...none.sent].map((x) => x.inputs.modelBytes.byteLength)).toEqual([3, 3, 3, 3]);
  });
});

describe('Review keeps one worker between runs', () => {
  beforeEach(() => {
    endReviewInference();
    h.workers.length = 0;
    h.gate = null;
  });
  afterEach(() => vi.useRealTimers());

  it('two runs, one worker', async () => {
    await reviewRun(inputs(), () => {});
    await reviewRun(inputs(), () => {});
    expect(h.workers).toHaveLength(1);
    expect(h.workers[0]!.sent).toHaveLength(2);
  });

  it('the worker ends after the idle period from the end of the last run; a run in between starts it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await reviewRun(inputs(), () => {});
    await vi.advanceTimersByTimeAsync(REVIEW_IDLE_MS - 1000);
    await reviewRun(inputs(), () => {});
    await vi.advanceTimersByTimeAsync(REVIEW_IDLE_MS - 1000);
    expect(h.workers[0]!.terminated).toBe(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.workers[0]!.terminated).toBe(true);
    await reviewRun(inputs(), () => {});
    expect(h.workers).toHaveLength(2);
  });

  it('the idle period does not run during a run', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    await reviewRun(inputs(), () => {});
    let open = () => {};
    h.gate = new Promise((r) => (open = r));
    const running = reviewRun(inputs(), () => {});
    await vi.advanceTimersByTimeAsync(REVIEW_IDLE_MS * 3);
    expect(h.workers[0]!.terminated).toBe(false);
    open();
    await running;
    await vi.advanceTimersByTimeAsync(REVIEW_IDLE_MS);
    expect(h.workers[0]!.terminated).toBe(true);
  });

  it('leaving Review ends the worker; during a run, when the run ends', async () => {
    await reviewRun(inputs(), () => {});
    leaveReview();
    expect(h.workers[0]!.terminated).toBe(true);

    let open = () => {};
    h.gate = new Promise((r) => (open = r));
    const running = reviewRun(inputs(), () => {});
    await vi.waitFor(() => expect(h.workers[1]!.sent).toHaveLength(1));
    leaveReview();
    expect(h.workers[1]!.terminated).toBe(false);
    open();
    await running;
    expect(h.workers[1]!.terminated).toBe(true);
  });

  it('after a failed run the worker is ended and the next run starts a fresh one', async () => {
    await reviewRun(inputs(), () => {});
    endReviewInference();
    expect(h.workers[0]!.terminated).toBe(true);
    await reviewRun(inputs(), () => {});
    expect(h.workers).toHaveLength(2);
    expect(h.workers[1]!.terminated).toBe(false);
  });

  it('a worker that crashed is replaced', async () => {
    await reviewRun(inputs(), () => {});
    for (const f of h.workers[0]!.listeners.error ?? []) f(new Event('error'));
    expect(h.workers[0]!.terminated).toBe(true);
    await reviewRun(inputs(), () => {});
    expect(h.workers).toHaveLength(2);
  });

  it('another model or profile releases the kept sessions; the same one again does not', async () => {
    await reviewRun(inputs(), () => {});
    noteReviewModel('p1|m1');
    await Promise.resolve();
    const w = h.workers[0]!;
    const after1 = w.released;
    noteReviewModel('p1|m1');
    noteReviewModel('p1|m1');
    await Promise.resolve();
    expect(w.released).toBe(after1);
    noteReviewModel('p1|m2');
    noteReviewModel('p2|m2');
    noteReviewModel(null);
    await Promise.resolve();
    expect(w.released - after1).toBe(3);
    expect(w.terminated).toBe(false);
  });
});
