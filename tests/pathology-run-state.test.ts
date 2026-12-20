import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RunState from '../src/components/pathology/run-state';

type Mod = typeof RunState;
let m: Mod;

beforeEach(async () => {
  vi.resetModules();
  m = await import('../src/components/pathology/run-state');
});

/** A run's work, settled by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => {
    resolve = a;
    reject = b;
  });
  return { promise, resolve, reject };
}

const never = () => new Promise<string>(() => undefined);
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a pathology run belongs to the slide it started on (#178)', () => {
  it('a run on the open slide gives its result', async () => {
    const slide = { name: 'a' };
    m.slideOpened(slide);
    const work = deferred<string>();
    const run = m.runOnSlide(slide, () => work.promise, vi.fn());
    work.resolve('mask');
    expect(await run).toEqual({ kind: 'done', out: 'mask' });
  });

  it('opening another slide stops the run: its worker ends, progress and error are cleared, nothing is given', async () => {
    const first = { name: 'a' };
    m.slideOpened(first);
    m.setPathologyRun({
      active: true,
      progress: { stage: 'inference', fraction: 0.3 },
      error: null,
    });
    const stopWorker = vi.fn();
    const run = m.runOnSlide(first, never, stopWorker);
    m.slideOpened(first);
    expect(stopWorker).not.toHaveBeenCalled();
    m.slideOpened({ name: 'b' });
    expect(stopWorker).toHaveBeenCalledTimes(1);
    expect(m.pathologyRun()).toEqual({ active: false, progress: null, error: null });
    expect(await run).toEqual({ kind: 'stopped' });
    m.slideOpened({ name: 'c' });
    expect(stopWorker).toHaveBeenCalledTimes(1);
  });

  it('a run is stopped as soon as another slide starts opening, before it has loaded', async () => {
    const first = { name: 'a' };
    m.slideOpened(first);
    const stopWorker = vi.fn();
    const run = m.runOnSlide(first, never, stopWorker);
    m.slideOpening({ name: 'b' });
    expect(stopWorker).toHaveBeenCalledTimes(1);
    expect(await run).toEqual({ kind: 'stopped' });
  });

  it('a result already on its way when the run is stopped is dropped', async () => {
    const first = { name: 'a' };
    m.slideOpened(first);
    const work = deferred<string>();
    const run = m.runOnSlide(first, () => work.promise, vi.fn());
    // The result arrives, and in the same moment another slide is opened.
    work.resolve('mask');
    m.slideOpened({ name: 'b' });
    expect(await run).toEqual({ kind: 'stopped' });
  });

  it('a run started while another slide is loading gives nothing: its slide is on its way out', async () => {
    const first = { name: 'a' };
    const second = { name: 'b' };
    m.slideOpened(first);
    m.slideOpening(second);
    const work = deferred<string>();
    const run = m.runOnSlide(first, () => work.promise, vi.fn());
    work.resolve('mask');
    expect(await run).toEqual({ kind: 'stale' });
  });

  it('a slide that fails to open leaves the open slide as it was', async () => {
    const first = { name: 'a' };
    const bad = { name: 'b' };
    m.slideOpened(first);
    m.slideOpening(bad);
    m.slideOpenFailed(bad);
    const work = deferred<string>();
    const run = m.runOnSlide(first, () => work.promise, vi.fn());
    work.resolve('mask');
    expect(await run).toEqual({ kind: 'done', out: 'mask' });
  });

  it('the error of a stopped run is not passed on; the error of a live run is', async () => {
    const first = { name: 'a' };
    m.slideOpened(first);
    const work = deferred<string>();
    const run = m.runOnSlide(first, () => work.promise, vi.fn());
    // The worker's error arrives in the same moment the run is stopped.
    work.reject(new Error('worker gone'));
    m.slideOpened({ name: 'b' });
    expect(await run).toEqual({ kind: 'stopped' });

    const second = { name: 'c' };
    m.slideOpened(second);
    const failing = deferred<string>();
    const live = m.runOnSlide(second, () => failing.promise, vi.fn());
    failing.reject(new Error('bad model'));
    await expect(live).rejects.toThrow('bad model');
  });

  it('says whether the run is still live, for its progress reports', async () => {
    const first = { name: 'a' };
    m.slideOpened(first);
    let live: () => boolean = () => true;
    const run = m.runOnSlide(
      first,
      (isLive) => {
        live = isLive;
        return never();
      },
      vi.fn()
    );
    expect(live()).toBe(true);
    m.slideOpened({ name: 'b' });
    expect(live()).toBe(false);
    await run;
  });

  it('a run that ended is not stopped later, and an older run ending does not release a newer one', async () => {
    const slide = { name: 'a' };
    m.slideOpened(slide);
    const stopOld = vi.fn();
    const old = deferred<string>();
    const oldRun = m.runOnSlide(slide, () => old.promise, stopOld);
    const stopNew = vi.fn();
    void m.runOnSlide(slide, never, stopNew);
    old.resolve('x');
    await oldRun;
    await settle();
    m.slideOpened({ name: 'b' });
    expect(stopOld).not.toHaveBeenCalled();
    expect(stopNew).toHaveBeenCalledTimes(1);
  });
});
