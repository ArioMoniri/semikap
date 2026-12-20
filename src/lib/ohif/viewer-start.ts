/**
 * The viewer's start, with a bound (#190). A viewer document (OHIF in the
 * iframe) that shows no sign of progress for {@link VIEWER_START_ATTEMPT_MS}
 * is reloaded once on its own; when the second start also stalls, the shell
 * says the viewer did not start and offers "Try again". There is never more
 * than one automatic reload per start: a person's "Try again" is a new start,
 * and so is the viewer's restart for another study once it was ready.
 *
 * Time does not count while the viewer's files are still arriving: the
 * document is still loading its scripts, a lazily loaded part is on its way,
 * or another file has just come in. A first visit on a slow link downloads
 * about 18 MB before the viewer can report anything; reloading then would
 * throw that download away. {@link LOADING_CAP_MS} and {@link MAX_START_MS}
 * bound that too, so a request that never finishes still ends in a reload.
 *
 * After "did not start" the wait goes on quietly: a document that does start
 * late is taken as ready, without Try again.
 *
 * The browser objects are passed in, so the rules are tested in node
 * (tests/viewer-start.test.ts).
 */

/** How long a start may show no progress before it is reloaded, or given up. */
const VIEWER_START_ATTEMPT_MS = 45_000;
/** At most this much of a start is not counted because files are still loading. */
const LOADING_CAP_MS = 5 * 60_000;
/** However much progress it shows, a start that has not reported after this long has stalled. */
const MAX_START_MS = 10 * 60_000;
/** How often progress is looked at. */
const TICK_MS = 1_000;

/**
 * What is cheap to know about a viewer document that did not start: no file
 * names, study or series identifiers, only the document's state.
 */
export interface ViewerStartDiagnostics {
  /** The frame document's readyState; 'none' when it has none, 'error-page' for the browser's error page. */
  readyState: string;
  /** Did the viewer's first script (tamias-boot.js) run? */
  bootRan: boolean;
  /** Which of the globals the shell waits for exist. */
  globals: {
    services: boolean;
    commandsManager: boolean;
    cornerstone: boolean;
    cornerstoneTools: boolean;
  };
  /** How many of the viewer's scripts or stylesheets failed to load. */
  assetFailures: number;
  /** Did the document lose a WebGL context (as its boot script saw)? */
  webglContextLost: boolean;
}

export type ViewerStartPhase = 'starting' | 'ready' | 'failed' | 'unavailable';

/** What the viewer document shows of its progress now. */
export interface ViewerStartProgress {
  /** Its files are still loading (the document's scripts, or a part loaded on demand). */
  loading: boolean;
  /** How many of its files have arrived so far; growing means progress. */
  resources: number;
}

export interface ViewerStartDeps {
  /**
   * Resolves when the viewer is ready. Rejects only when it cannot start
   * (offline, files missing) or `signal.aborted` became true.
   */
  wait(signal: { aborted: boolean }): Promise<void>;
  progress(): ViewerStartProgress;
  /** Load a fresh viewer document in the frame. */
  reload(): void;
  /** Does this failure mean the viewer is not available offline? Then the offline message is shown instead. */
  offline(e: unknown): Promise<boolean>;
  diagnose(): ViewerStartDiagnostics;
  onPhase(phase: ViewerStartPhase, detail?: { diagnostics: ViewerStartDiagnostics }): void;
  attemptMs?: number;
  loadingCapMs?: number;
  tickMs?: number;
}

export interface ViewerStartAttempt {
  /** Settles when this attempt is over (ready, failed, reloaded, unavailable or cancelled); never rejects. */
  done: Promise<void>;
  cancel(): void;
}

export class ViewerStart {
  private autoReloaded = false;
  private token = 0;
  private abortCurrent: () => void = () => undefined;

  constructor(private readonly d: ViewerStartDeps) {}

  /** A viewer document is starting (the shell mounted it, or the frame loaded a new one). */
  begin(): ViewerStartAttempt {
    this.abortCurrent();
    const token = ++this.token;
    const live = () => token === this.token;
    const signal = { aborted: false };
    let settle: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (settle = resolve));
    let ticker: ReturnType<typeof setInterval> | undefined;
    const end = () => {
      if (ticker !== undefined) clearInterval(ticker);
      ticker = undefined;
      settle();
    };
    this.abortCurrent = () => {
      signal.aborted = true;
      end();
    };
    this.d.onPhase('starting');

    const attemptMs = this.d.attemptMs ?? VIEWER_START_ATTEMPT_MS;
    const capMs = this.d.loadingCapMs ?? LOADING_CAP_MS;
    const tickMs = this.d.tickMs ?? TICK_MS;
    let idle = 0;
    let excused = 0;
    let total = 0;
    let seen = this.d.progress().resources;
    let failedShown = false;
    const stalled = () => {
      end();
      // Said once per attempt: the wait failing after "did not start" says nothing new.
      if (failedShown) return;
      if (!this.autoReloaded) {
        this.autoReloaded = true;
        this.d.reload();
        this.begin();
        return;
      }
      // Still waiting, quietly: a document that starts late is taken as ready.
      failedShown = true;
      this.d.onPhase('failed', { diagnostics: this.d.diagnose() });
    };
    ticker = setInterval(() => {
      if (!live()) return end();
      total += tickMs;
      if (total >= MAX_START_MS) return stalled();
      const p = this.d.progress();
      if (p.resources !== seen) {
        // A file came in: the viewer is getting somewhere.
        seen = p.resources;
        idle = 0;
        return;
      }
      if (p.loading && excused < capMs) {
        excused += tickMs;
        return;
      }
      idle += tickMs;
      if (idle >= attemptMs) stalled();
    }, tickMs);

    this.d.wait(signal).then(
      () => {
        if (!live()) return;
        end();
        // The next start (a restart for another study) gets its own automatic reload.
        this.autoReloaded = false;
        this.d.onPhase('ready');
      },
      async (e: unknown) => {
        if (!live() || signal.aborted) return;
        end();
        const offline = await this.d.offline(e).catch(() => false);
        if (!live()) return;
        if (offline) this.d.onPhase('unavailable');
        else stalled();
      }
    );
    return {
      done,
      cancel: () => {
        if (!live()) return;
        this.token++;
        this.abortCurrent();
      },
    };
  }

  /** The viewer is gone (the shell unmounted it): nothing more is reported. */
  stop(): void {
    this.token++;
    this.abortCurrent();
  }

  /** "Try again": a new start, with its own automatic reload. */
  retry(): ViewerStartAttempt {
    this.autoReloaded = false;
    this.d.reload();
    return this.begin();
  }
}
