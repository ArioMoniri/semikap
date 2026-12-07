/**
 * Heavy evaluation runs in a worker; cancelling terminates the worker, so a long probe
 * stops at once instead of running on in the page.
 */
import { describe, expect, it } from 'vitest';
import { runInEvalWorker } from '../src/lib/foundation/eval-client';

function fakeWorker(result: Promise<string>) {
  const state = { terminated: 0 };
  return {
    state,
    create: () => ({ api: { call: () => result }, terminate: () => void state.terminated++ }),
  };
}

describe('evaluation worker client', () => {
  it('returns the result and terminates the worker', async () => {
    const w = fakeWorker(Promise.resolve('done'));
    await expect(runInEvalWorker((api) => api.call(), undefined, w.create)).resolves.toBe('done');
    expect(w.state.terminated).toBe(1);
  });

  it('cancelling terminates the worker and rejects with AbortError', async () => {
    const w = fakeWorker(new Promise<string>(() => undefined));
    const ctl = new AbortController();
    const p = runInEvalWorker((api) => api.call(), ctl.signal, w.create);
    ctl.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(w.state.terminated).toBe(1);
  });

  it('an already-aborted signal never starts a worker', async () => {
    const w = fakeWorker(Promise.resolve('x'));
    const ctl = new AbortController();
    ctl.abort();
    await expect(runInEvalWorker((api) => api.call(), ctl.signal, w.create)).rejects.toMatchObject({ name: 'AbortError' });
    expect(w.state.terminated).toBe(0);
  });
});
