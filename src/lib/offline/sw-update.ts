/**
 * Registers the app's service worker and reports a new version, without ever
 * reloading the page on its own.
 *
 * The build's worker (vite.config.ts, registerType "prompt") does not take
 * over when a new version is installed: it waits. The page shows "Update
 * ready" in the status bar, and only "Reload now" tells the waiting worker to
 * take over and then reloads. A reload loses the open study, slide or run, so
 * it has to be the user's decision. With no tab left open, the waiting worker
 * takes over by itself and the next visit starts on the new version.
 *
 * The browser objects are passed in, so the rules are tested in node
 * (tests/sw-update.test.ts).
 */

type Listener = () => void;

interface Listenable {
  addEventListener(type: string, listener: Listener): void;
  removeEventListener(type: string, listener: Listener): void;
}

export interface SwWorker extends Listenable {
  readonly state: string;
  postMessage(message: unknown): void;
}

export interface SwRegistration extends Listenable {
  readonly installing: SwWorker | null;
  readonly waiting: SwWorker | null;
  update(): Promise<unknown>;
}

export interface SwContainer extends Listenable {
  readonly controller: unknown;
  register(url: string, options?: { scope?: string }): Promise<SwRegistration>;
}

export interface SwWatch {
  /** Settles once the registration attempt is over (it never rejects). */
  registered: Promise<void>;
  /** "Reload now": let the waiting version take over, then reload this page. */
  apply(): void;
  /** Ask the server whether there is a new version. */
  check(): Promise<void>;
  /**
   * The error screen's "Reload app": a version that crashes must not be
   * reloaded for ever. A waiting version takes over first (the page reloads
   * when it has, or after 2 s). With none waiting, the server is asked once,
   * and a fixed build it has is installed and used. Otherwise a plain reload.
   */
  recover(): Promise<void>;
  stop(): void;
}

/** How long "Reload app" waits for a new version to take over before it reloads anyway. */
const TAKE_OVER_MS = 2_000;
/** How long it waits for the server's answer, and then for a build it found to install. */
const FIND_MS = 2_000;
const INSTALL_MS = 10_000;

/** Resolves with `p`'s value, or with `fallback` after `ms`. */
function within<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    void p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(fallback);
      }
    );
  });
}

/** The worker once it is installed; null if it fails (redundant) first. */
function installed(worker: SwWorker): Promise<SwWorker | null> {
  if (worker.state === 'installed') return Promise.resolve(worker);
  if (worker.state === 'redundant') return Promise.resolve(null);
  return new Promise((resolve) => {
    const look = () => {
      if (worker.state !== 'installed' && worker.state !== 'redundant') return;
      worker.removeEventListener('statechange', look);
      resolve(worker.state === 'installed' ? worker : null);
    };
    worker.addEventListener('statechange', look);
  });
}

export function watchServiceWorker(o: {
  container: SwContainer;
  url: string;
  scope: string;
  /** A new version is installed and waiting. */
  onUpdateReady(): void;
  /**
   * Another tab let a new version take over: this page still runs the old
   * one, whose files the new worker has removed. It must be reloaded.
   * Without this, {@link onUpdateReady} is called.
   */
  onOutOfDate?(): void;
  onError?(e: unknown): void;
  reload(): void;
}): SwWatch {
  const { container } = o;
  let registration: SwRegistration | null = null;
  let stopped = false;
  let applying = false;
  let reloaded = false;
  // Is a worker serving this page yet? On a first visit the first worker to claim it is not an update.
  let controlled = !!container.controller;
  const undo: Listener[] = [];

  const listen = (target: Listenable, type: string, listener: Listener) => {
    target.addEventListener(type, listener);
    undo.push(() => target.removeEventListener(type, listener));
  };
  const reloadOnce = () => {
    if (reloaded) return;
    reloaded = true;
    o.reload();
  };
  const report = () => {
    if (!stopped) o.onUpdateReady();
  };

  /** Report `worker` once it is installed behind a worker that controls the page. */
  const track = (worker: SwWorker | null) => {
    if (!worker) return;
    let told = false;
    const look = () => {
      if (told || worker.state !== 'installed' || !container.controller) return;
      told = true;
      report();
    };
    look();
    listen(worker, 'statechange', look);
  };

  listen(container, 'controllerchange', () => {
    const first = !controlled;
    controlled = true;
    if (applying) reloadOnce();
    // Another tab applied the update: this page keeps running, and says it is out of date.
    else if (!first && !stopped) (o.onOutOfDate ?? o.onUpdateReady)();
  });

  /** Let `worker` take over; reload when it has, or after a moment whatever happens. */
  const takeOver = (worker: SwWorker) => {
    applying = true;
    worker.postMessage({ type: 'SKIP_WAITING' });
    setTimeout(reloadOnce, TAKE_OVER_MS);
  };

  const registered = container
    .register(o.url, { scope: o.scope })
    .then((reg) => {
      if (stopped) return;
      registration = reg;
      track(reg.waiting);
      track(reg.installing);
      listen(reg, 'updatefound', () => track(reg.installing));
    })
    .catch((e: unknown) => o.onError?.(e));

  return {
    registered,
    apply() {
      const waiting = registration?.waiting;
      if (!waiting) return reloadOnce();
      applying = true;
      waiting.postMessage({ type: 'SKIP_WAITING' });
    },
    async check() {
      await registration?.update().catch(() => undefined);
    },
    async recover() {
      const reg = registration;
      if (!reg) return reloadOnce();
      let next = reg.waiting;
      if (!next) {
        await within(reg.update().catch(() => undefined), FIND_MS, undefined);
        const found = reg.waiting ?? reg.installing;
        next = found ? await within(installed(found), INSTALL_MS, null) : null;
      }
      if (next) takeOver(next);
      else reloadOnce();
    },
    stop() {
      stopped = true;
      for (const u of undo.splice(0)) u();
    },
  };
}
