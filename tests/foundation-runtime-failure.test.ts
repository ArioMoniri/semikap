/**
 * The foundation runtime fails instead of hanging: a worker that cannot start
 * (its script was never downloaded and the device is offline) or never answers
 * rejects every pending call with a plain message, and the next call starts a
 * fresh worker.
 */
import { describe, expect, it } from 'vitest';
import { FoundationRuntime, RUNTIME_START_FAILED } from '../src/lib/foundation/runtime';
import { parseFoundationManifest } from '../src/lib/foundation/manifest';
import manifestA from '../examples/foundation/toy_encoder.json';

/** A worker whose script never runs: messages go nowhere. */
class DeadWorker extends EventTarget {
  terminated = false;
  postMessage(): void {}
  terminate(): void {
    this.terminated = true;
  }
}

const manifest = parseFoundationManifest(manifestA);
const load = (r: FoundationRuntime) => r.load('m1', manifest, {}, 'wasm');

describe('FoundationRuntime start failures', () => {
  it('rejects a pending load when the worker fails to start', async () => {
    const w = new DeadWorker();
    const r = new FoundationRuntime({ makeWorker: () => w as unknown as Worker, startTimeoutMs: 60_000 });
    const pending = load(r);
    w.dispatchEvent(new Event('error'));
    await expect(pending).rejects.toThrow(RUNTIME_START_FAILED);
    expect(w.terminated).toBe(true);
  });

  it('rejects when the worker never answers', async () => {
    const r = new FoundationRuntime({ makeWorker: () => new DeadWorker() as unknown as Worker, startTimeoutMs: 50 });
    const t0 = Date.now();
    await expect(load(r)).rejects.toThrow(RUNTIME_START_FAILED);
    expect(Date.now() - t0).toBeLessThan(2_000);
  });

  it('rejects later calls at once and reports itself failed', async () => {
    const w = new DeadWorker();
    const r = new FoundationRuntime({ makeWorker: () => w as unknown as Worker, startTimeoutMs: 60_000 });
    w.dispatchEvent(new Event('error'));
    await expect(r.unload('m1')).rejects.toThrow(RUNTIME_START_FAILED);
    expect(r.failed).toBe(true);
  });

  it('keeps the message plain', () => {
    expect(RUNTIME_START_FAILED).toBe('The model runtime could not start. Reload the page and try again.');
  });
});
