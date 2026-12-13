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
  stop(): void;
}

export function watchServiceWorker(o: {
  container: SwContainer;
  url: string;
  scope: string;
  /** A new version is installed and waiting (or another tab switched to it). */
  onUpdateReady(): void;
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
    // Another tab applied the update: this page keeps running, and says a reload is due.
    else if (!first) report();
  });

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
    stop() {
      stopped = true;
      for (const u of undo.splice(0)) u();
    },
  };
}
