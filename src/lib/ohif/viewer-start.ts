/**
 * The viewer's start, with a bound (#190, #237). A viewer document (OHIF in
 * the iframe) that shows no sign of progress for {@link VIEWER_START_ATTEMPT_MS}
 * is reloaded once on its own; when the second start also stalls, the shell
 * says the viewer did not start and offers "Try again". There is never more
 * than one automatic reload per start: a person's "Try again" is a new start,
 * and so is the viewer's restart for another study once it was ready.
 *
 * A file arriving is progress. A file still on its way (the document is
 * loading its scripts, or a lazily loaded part is pending) is given longer,
 * {@link LOADING_QUIET_MS}: a first visit on a slow link downloads about
 * 18 MB, and one large file shows nothing until it is in. But a request that
 * never answers is stalled, not downloading: once that time has passed with
 * no file in, it counts as no progress (#237: a fresh page whose part never
 * arrived showed "Starting viewer…" for minutes). However many files come in,
 * one document is given {@link ATTEMPT_CAP_MS}, and the whole start, the
 * automatic reload included, {@link START_DEADLINE_MS}: by then the viewer is
 * ready or says it did not start. Time is the wall clock: the timers of a busy
 * page run late.
 *
 * After "did not start" the wait goes on quietly: a document that does start
 * late (a slow download that still finishes) is taken as ready, without Try
 * again.
 *
 * Each decision is reported through `onDecision` when it changes, so the e2e
 * output shows why a start waited or gave up.
 *
 * The browser objects are passed in, so the rules are tested in node
 * (tests/viewer-start.test.ts).
 */

/** How long a start may show no progress before it is reloaded, or given up. */
const VIEWER_START_ATTEMPT_MS = 45_000;
/**
 * While a file of the viewer is on its way (its document or a part loaded on
 * demand), how long it may go without any file arriving. Longer than
 * {@link VIEWER_START_ATTEMPT_MS}: one large file (the 18 MB bundle) shows no
 * progress until it is in. A request that never answers counts as stalled
 * once this has passed, not as still downloading (#237).
 */
const LOADING_QUIET_MS = 2 * 60_000;
/** However many files arrive, one viewer document that has not reported after this long is reloaded, or given up. */
const ATTEMPT_CAP_MS = 3 * 60_000;
/**
 * The bound on the whole start, the automatic reload included: by then the
 * viewer is ready or says it did not start, with Try again (#237).
 */
const START_DEADLINE_MS = 4 * 60_000;
/** How often progress is looked at. */
const TICK_MS = 1_000;

/** The bounds of a start; tests shorten them. */
export interface ViewerStartBounds {
  attemptMs: number;
  loadingQuietMs: number;
  attemptCapMs: number;
  deadlineMs: number;
}

export const VIEWER_START_BOUNDS: Readonly<ViewerStartBounds> = {
  attemptMs: VIEWER_START_ATTEMPT_MS,
  loadingQuietMs: LOADING_QUIET_MS,
  attemptCapMs: ATTEMPT_CAP_MS,
  deadlineMs: START_DEADLINE_MS,
};

/** Where one viewer document's start stands, as the watchdog keeps it. */
export interface AttemptClock {
  /** When this document's start began. */
  attemptAt: number;
  /** When the whole start began (before the automatic reload, if there was one). */
  startAt: number;
  /** When a file last arrived (or the attempt began). */
  lastFileAt: number;
  /** How many of the document's files had arrived when last looked at. */
  resources: number;
}

/**
 * What the watchdog makes of a look at the viewer document. "wait" reasons:
 * a file just came in, a file is on its way, nothing yet. "give up" reasons:
 * nothing came in (no progress), a file on its way stopped coming (stalled),
 * the document took too long however many files came in, the whole start
 * passed its deadline. Every give-up ends in the automatic reload or in
 * "did not start".
 */
export type StartVerdict =
  | { act: 'wait'; why: 'files arriving' | 'still downloading' | 'no report yet' }
  | { act: 'give up'; why: 'no progress' | 'download stalled' | 'attempt too long' | 'deadline' };

/**
 * The watchdog's rule, by the wall clock (`now`): timers of a busy page run
 * late, so counted ticks would stretch the bound. Updates `clock` when a file
 * has arrived.
 */
export function judgeStart(
  clock: AttemptClock,
  p: ViewerStartProgress,
  now: number,
  b: ViewerStartBounds = VIEWER_START_BOUNDS
): StartVerdict {
  if (now - clock.startAt >= b.deadlineMs) return { act: 'give up', why: 'deadline' };
  if (now - clock.attemptAt >= b.attemptCapMs) return { act: 'give up', why: 'attempt too long' };
  if (p.resources !== clock.resources) {
    clock.resources = p.resources;
    clock.lastFileAt = now;
    return { act: 'wait', why: 'files arriving' };
  }
  const quiet = now - clock.lastFileAt;
  if (p.loading) {
    return quiet >= b.loadingQuietMs ? { act: 'give up', why: 'download stalled' } : { act: 'wait', why: 'still downloading' };
  }
  return quiet >= b.attemptMs ? { act: 'give up', why: 'no progress' } : { act: 'wait', why: 'no report yet' };
}

/** One of the watchdog's decisions, for the log (#237): no file names or identifiers. */
export interface ViewerStartDecision {
  /** What it decided: a verdict's reason, or what it did. */
  decision: StartVerdict['why'] | 'reloaded' | 'did not start' | 'ready' | 'unavailable';
  /** 1 for the first document of a start, 2 after the automatic reload. */
  attempt: number;
  /** Since the whole start began. */
  elapsedMs: number;
  /** Since a file of this document last arrived. */
  quietMs: number;
}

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
  /** Each change of the watchdog's decision (for the log). */
  onDecision?(d: ViewerStartDecision): void;
  /** Shorter bounds (tests). */
  bounds?: Partial<ViewerStartBounds>;
  tickMs?: number;
  now?(): number;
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
  /** When the current start began; kept across its automatic reload. */
  private startAt = 0;
  private readonly bounds: ViewerStartBounds;
  private readonly now: () => number;

  constructor(private readonly d: ViewerStartDeps) {
    this.bounds = { ...VIEWER_START_BOUNDS, ...d.bounds };
    this.now = d.now ?? (() => Date.now());
  }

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
    const t0 = this.now();
    // A new start, unless this is the document of its automatic reload.
    if (!this.autoReloaded) this.startAt = t0;
    const attempt = this.autoReloaded ? 2 : 1;
    const clock: AttemptClock = { attemptAt: t0, startAt: this.startAt, lastFileAt: t0, resources: this.d.progress().resources };
    let said = '';
    const decide = (decision: ViewerStartDecision['decision']) => {
      if (decision === said) return;
      said = decision;
      const now = this.now();
      this.d.onDecision?.({ decision, attempt, elapsedMs: now - clock.startAt, quietMs: now - clock.lastFileAt });
    };
    this.d.onPhase('starting');

    let failedShown = false;
    const stalled = () => {
      end();
      // Said once per attempt: the wait failing after "did not start" says nothing new.
      if (failedShown) return;
      // Past the deadline in the first document (shorter bounds only): reloaded all the same, so the
      // message is true; the reloaded document is then past it at its first look.
      if (!this.autoReloaded) {
        this.autoReloaded = true;
        decide('reloaded');
        this.d.reload();
        this.begin();
        return;
      }
      // Still waiting, quietly: a document that starts late is taken as ready.
      failedShown = true;
      decide('did not start');
      this.d.onPhase('failed', { diagnostics: this.d.diagnose() });
    };
    ticker = setInterval(() => {
      if (!live()) return end();
      const verdict = judgeStart(clock, this.d.progress(), this.now(), this.bounds);
      decide(verdict.why);
      if (verdict.act === 'give up') stalled();
    }, this.d.tickMs ?? TICK_MS);

    this.d.wait(signal).then(
      () => {
        if (!live()) return;
        end();
        decide('ready');
        // The next start (a restart for another study) gets its own automatic reload.
        this.autoReloaded = false;
        this.d.onPhase('ready');
      },
      async (e: unknown) => {
        if (!live() || signal.aborted) return;
        end();
        const offline = await this.d.offline(e).catch(() => false);
        if (!live()) return;
        if (offline) {
          decide('unavailable');
          this.d.onPhase('unavailable');
        } else stalled();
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
