/**
 * The foundation runtime fails instead of hanging: a worker that cannot start
 * (its script was never downloaded and the device is offline) or never answers
 * rejects every pending call with a plain message, and the next call starts a
 * fresh worker.
 */
import { describe, expect, it } from 'vitest';
import * as Comlink from 'comlink';
import { FoundationRuntime, MODEL_GONE, RUNTIME_START_FAILED } from '../src/lib/foundation/runtime';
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

  it('starts a fresh worker after a load fails for a missing runtime file, when nothing else is loaded', async () => {
    const { port1, port2 } = new MessageChannel();
    Comlink.expose(
      {
        ping: () => 'ok',
        load: () => {
          throw new Error('Could not create a session on any provider (tried wasm).');
        },
      },
      port2,
    );
    const r = new FoundationRuntime({ makeWorker: () => Object.assign(port1, { terminate() {} }) as unknown as Worker });
    port1.start();
    await expect(load(r)).rejects.toThrow(/Could not create a session/);
    expect(r.failed).toBe(true);
    port1.close();
    port2.close();
  });

  it('keeps the worker when another model is loaded, and names a model lost to a restart', async () => {
    const { port1, port2 } = new MessageChannel();
    let calls = 0;
    Comlink.expose(
      {
        ping: () => 'ok',
        load: (req: { id: string }) => {
          if (calls++ === 0) return { id: req.id, runtime: 'ort', provider: 'wasm', attempted: ['wasm'], loadMs: 1, sha256: 'a'.repeat(64), hashKind: 'sha256' };
          throw new Error('Could not create a session on any provider (tried wasm).');
        },
        embed: () => {
          throw new Error('Model "m9" is not loaded.');
        },
      },
      port2,
    );
    const r = new FoundationRuntime({ makeWorker: () => Object.assign(port1, { terminate() {} }) as unknown as Worker });
    port1.start();
    await load(r);
    await expect(r.load('m2', manifest, {}, 'wasm')).rejects.toThrow(/Could not create a session/);
    expect(r.failed).toBe(false);
    const source = { count: 1, get: async () => ({ id: 'a', name: 'a', bitmap: null }) } as never;
    await expect(r.embedSource('m9', source)).rejects.toThrow(MODEL_GONE);
    port1.close();
    port2.close();
  });
});
