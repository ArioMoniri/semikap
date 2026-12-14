import { describe, expect, it, vi } from 'vitest';
import { watchServiceWorker, type SwContainer, type SwRegistration, type SwWorker } from '../src/lib/offline/sw-update';

/**
 * B-05: a new app version must never reload the page on its own. These tests
 * drive the registration with stand-ins for the browser's service worker
 * objects (a node test has none).
 */

type Listener = (e?: unknown) => void;

class Emitter {
  private readonly listeners = new Map<string, Set<Listener>>();
  addEventListener(type: string, l: Listener) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(l);
  }
  removeEventListener(type: string, l: Listener) {
    this.listeners.get(type)?.delete(l);
  }
  emit(type: string) {
    for (const l of [...(this.listeners.get(type) ?? [])]) l();
  }
}

class Worker extends Emitter implements SwWorker {
  readonly posted: unknown[] = [];
  constructor(public state: string) {
    super();
  }
  postMessage(m: unknown) {
    this.posted.push(m);
  }
  become(state: string) {
    this.state = state;
    this.emit('statechange');
  }
}

class Registration extends Emitter implements SwRegistration {
  installing: Worker | null = null;
  waiting: Worker | null = null;
  updates = 0;
  async update() {
    this.updates++;
  }
}

class Container extends Emitter implements SwContainer {
  registered: { url: string; scope: string | undefined } | null = null;
  constructor(
    public controller: object | null,
    readonly registration = new Registration()
  ) {
    super();
  }
  async register(url: string, opts?: { scope?: string }) {
    this.registered = { url, scope: opts?.scope };
    return this.registration;
  }
}

async function start(container: Container) {
  const onUpdateReady = vi.fn();
  const reload = vi.fn();
  const watch = watchServiceWorker({ container, url: '/sw.js', scope: '/', onUpdateReady, reload });
  await watch.registered;
  return { onUpdateReady, reload, watch };
}

/** A new build is found, downloaded and left waiting behind the worker in control. */
function publish(container: Container): Worker {
  const next = new Worker('installing');
  container.registration.installing = next;
  container.registration.emit('updatefound');
  container.registration.installing = null;
  container.registration.waiting = next;
  next.become('installed');
  return next;
}

describe('service worker updates', () => {
  it('registers the worker for the app scope', async () => {
    const container = new Container(null);
    await start(container);
    expect(container.registered).toEqual({ url: '/sw.js', scope: '/' });
  });

  it('a first install is not an update and reloads nothing', async () => {
    const container = new Container(null);
    const { onUpdateReady, reload } = await start(container);
    const first = new Worker('installing');
    container.registration.installing = first;
    container.registration.emit('updatefound');
    first.become('installed');
    first.become('activating');
    // The new worker claims the page.
    container.controller = first;
    container.emit('controllerchange');
    first.become('activated');
    expect(onUpdateReady).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a new version waits: the page is told, and is not reloaded', async () => {
    const container = new Container({});
    const { onUpdateReady, reload } = await start(container);
    const next = publish(container);
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
    // Nothing asked the new worker to take over.
    expect(next.posted).toEqual([]);
  });

  it('a version that was already waiting when the page loaded is reported', async () => {
    const container = new Container({});
    container.registration.waiting = new Worker('installed');
    const { onUpdateReady, reload } = await start(container);
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('"Reload now" lets the new worker take over, then reloads once', async () => {
    const container = new Container({});
    const { reload, watch } = await start(container);
    const next = publish(container);
    watch.apply();
    expect(next.posted).toEqual([{ type: 'SKIP_WAITING' }]);
    expect(reload).not.toHaveBeenCalled();
    container.controller = next;
    container.emit('controllerchange');
    container.emit('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('"Reload now" also works on the visit that installed the first worker', async () => {
    // The page loaded with no worker; the first one claimed it; then a new version came.
    const container = new Container(null);
    const { onUpdateReady, reload, watch } = await start(container);
    const first = new Worker('activated');
    container.controller = first;
    container.emit('controllerchange');
    const next = publish(container);
    expect(onUpdateReady).toHaveBeenCalledTimes(1);
    watch.apply();
    expect(next.posted).toEqual([{ type: 'SKIP_WAITING' }]);
    container.controller = next;
    container.emit('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('another tab applying the update does not reload this one', async () => {
    const container = new Container({});
    const { onUpdateReady, reload, watch } = await start(container);
    const next = publish(container);
    // The other tab pressed "Reload now": the worker changes under this page.
    container.registration.waiting = null;
    container.controller = next;
    container.emit('controllerchange');
    expect(reload).not.toHaveBeenCalled();
    expect(onUpdateReady).toHaveBeenCalled();
    // Here, "Reload now" has nothing left to wait for.
    watch.apply();
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('checks for a new version on request and when asked to stop, stops listening', async () => {
    const container = new Container({});
    const { onUpdateReady, watch } = await start(container);
    await watch.check();
    expect(container.registration.updates).toBe(1);
    watch.stop();
    publish(container);
    expect(onUpdateReady).not.toHaveBeenCalled();
  });

  it('a registration that fails is reported and nothing else happens', async () => {
    const container = new Container(null);
    container.register = () => Promise.reject(new Error('blocked'));
    const onError = vi.fn();
    const reload = vi.fn();
    const watch = watchServiceWorker({ container, url: '/sw.js', scope: '/', onUpdateReady: vi.fn(), onError, reload });
    await watch.registered;
    expect(onError).toHaveBeenCalledTimes(1);
    watch.apply();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

/**
 * H1 (review of #138): a release that throws while rendering must still be
 * replaceable. The error screen's "Reload app" first lets a waiting version
 * take over; with none waiting it asks the server once, so a fixed build that
 * was published meanwhile is found and used.
 */
describe('reloading to get out of a broken version', () => {
  it('a waiting version takes over first, and the page reloads when it has', async () => {
    vi.useFakeTimers();
    try {
      const container = new Container({});
      const { reload, watch } = await start(container);
      const next = publish(container);
      void watch.recover();
      await vi.advanceTimersByTimeAsync(0);
      expect(next.posted).toEqual([{ type: 'SKIP_WAITING' }]);
      expect(reload).not.toHaveBeenCalled();
      container.controller = next;
      container.emit('controllerchange');
      expect(reload).toHaveBeenCalledTimes(1);
      // The fallback timer does not reload a second time.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reloads after 2 s if the waiting version never takes over', async () => {
    vi.useFakeTimers();
    try {
      const container = new Container({});
      const { reload, watch } = await start(container);
      publish(container);
      void watch.recover();
      await vi.advanceTimersByTimeAsync(1_900);
      expect(reload).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('with nothing waiting it asks the server once, and uses a fixed build it finds', async () => {
    vi.useFakeTimers();
    try {
      const container = new Container({});
      const { reload, watch } = await start(container);
      const fixed = new Worker('installing');
      container.registration.update = async () => {
        container.registration.updates++;
        container.registration.installing = fixed;
      };
      void watch.recover();
      await vi.advanceTimersByTimeAsync(0);
      expect(container.registration.updates).toBe(1);
      expect(reload).not.toHaveBeenCalled();
      // It installs; then it is told to take over.
      container.registration.installing = null;
      container.registration.waiting = fixed;
      fixed.become('installed');
      await vi.advanceTimersByTimeAsync(0);
      expect(fixed.posted).toEqual([{ type: 'SKIP_WAITING' }]);
      container.controller = fixed;
      container.emit('controllerchange');
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('with nothing waiting and nothing new on the server, it reloads after asking once', async () => {
    const container = new Container({});
    const { reload, watch } = await start(container);
    await watch.recover();
    expect(container.registration.updates).toBe(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('with no registration at all it just reloads', async () => {
    const container = new Container(null);
    container.register = () => Promise.reject(new Error('blocked'));
    const reload = vi.fn();
    const watch = watchServiceWorker({ container, url: '/sw.js', scope: '/', onUpdateReady: vi.fn(), onError: vi.fn(), reload });
    await watch.registered;
    await watch.recover();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

/**
 * M2: when another tab applies an update, this tab keeps its old document
 * but is now served by the new worker, which removed the old files. It is
 * out of date, not "ready to update".
 */
describe('another tab applied the update', () => {
  it('this tab is told it is out of date, once', async () => {
    const container = new Container({});
    const onUpdateReady = vi.fn();
    const onOutOfDate = vi.fn();
    const reload = vi.fn();
    const watch = watchServiceWorker({ container, url: '/sw.js', scope: '/', onUpdateReady, onOutOfDate, reload });
    await watch.registered;
    const next = publish(container);
    expect(onOutOfDate).not.toHaveBeenCalled();
    container.registration.waiting = null;
    container.controller = next;
    container.emit('controllerchange');
    expect(onOutOfDate).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it('this tab asking for the update is not "out of date"', async () => {
    const container = new Container({});
    const onOutOfDate = vi.fn();
    const reload = vi.fn();
    const watch = watchServiceWorker({ container, url: '/sw.js', scope: '/', onUpdateReady: vi.fn(), onOutOfDate, reload });
    await watch.registered;
    const next = publish(container);
    watch.apply();
    container.controller = next;
    container.emit('controllerchange');
    expect(onOutOfDate).not.toHaveBeenCalled();
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
