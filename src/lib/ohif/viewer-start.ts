/**
 * The viewer's start, with a bound (#190, #237). A viewer document (OHIF in
 * the iframe) that shows no sign of progress for {@link VIEWER_START_ATTEMPT_MS}
 * is reloaded once on its own; when the second start also stalls, the shell
 * says the viewer did not start and offers "Try again". There is never more
 * than one automatic reload per start: a person's "Try again" is a new start,
 * and so is the viewer's restart for another study once it was ready.
 *
 * A file arriving is progress. A file still on its way is given longer:
 *  - while the document itself is loading (its scripts, among them the
 *    2.7 MB app bundle, 17.6 MB unpacked), {@link DOCUMENT_LOADING_MS}: a
 *    first visit on a slow link shows nothing until the bundle is in, and a
 *    reload would throw that download away;
 *  - once the document has loaded, a part loaded on demand that is still
 *    pending, {@link PART_QUIET_MS} with no file in. Such a part is small; one
 *    whose request never answers is stalled, not downloading (#237: in a
 *    fresh page "Starting viewer…" stayed on for minutes).
 * However many files come in, one document is given {@link ATTEMPT_CAP_MS},
 * and the whole start, the automatic reload included, {@link START_DEADLINE_MS}:
 * counted from the start's first document: by then (10 minutes, at worst a
 * look or two later) the viewer is ready or says it did not start.
 *
 * Time is counted per look, each look as the time since the last one but at
 * most {@link MAX_STEP_TICKS} looks' worth: the timers of a busy page run late
 * and still count, while a computer that slept does not count its sleep.
 *
 * After "did not start" the wait goes on quietly: a document that does start
 * late (a slow download that still finishes) is taken as ready, without Try
 * again, and a document loading meanwhile does not show "Starting viewer…"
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
/** While the viewer document is still loading its own scripts: how long it may go with no file in. */
const DOCUMENT_LOADING_MS = 5 * 60_000;
/** Once the document has loaded, a part loaded on demand still pending: how long it may go with no file in. */
const PART_QUIET_MS = 2 * 60_000;
/** However many files arrive, one viewer document that has not reported after this long is reloaded, or given up. */
const ATTEMPT_CAP_MS = 8 * 60_000;
/** The bound on the whole start, the automatic reload included. */
const START_DEADLINE_MS = 10 * 60_000;
/** How often progress is looked at. */
const TICK_MS = 1_000;
/** One look counts for at most this many looks' time (a late timer counts, a sleep does not). */
const MAX_STEP_TICKS = 5;

/** The bounds of a start; tests shorten them. */
export interface ViewerStartBounds {
  attemptMs: number;
  documentLoadingMs: number;
  partQuietMs: number;
  attemptCapMs: number;
  deadlineMs: number;
}

export const VIEWER_START_BOUNDS: Readonly<ViewerStartBounds> = {
  attemptMs: VIEWER_START_ATTEMPT_MS,
  documentLoadingMs: DOCUMENT_LOADING_MS,
  partQuietMs: PART_QUIET_MS,
  attemptCapMs: ATTEMPT_CAP_MS,
  deadlineMs: START_DEADLINE_MS,
};

/**
 * Browser tests shorten the bounds by setting, before the page loads,
 * `__tamiasViewerStartMs` (no progress) and `__tamiasViewerStartBounds` (any
 * of the others). Each value is taken only between 1 s and its real bound: a
 * test hook can make a start shorter, never longer.
 */
export function testStartBounds(w: unknown): { bounds?: Partial<ViewerStartBounds>; tickMs?: number } {
  if (!w || typeof w !== 'object') return {};
  const g = w as { __tamiasViewerStartMs?: unknown; __tamiasViewerStartBounds?: unknown };
  const bounds: Partial<ViewerStartBounds> = {};
  const take = (key: keyof ViewerStartBounds, ms: unknown) => {
    if (typeof ms === 'number' && ms >= 1_000 && ms <= VIEWER_START_BOUNDS[key]) bounds[key] = ms;
  };
  take('attemptMs', g.__tamiasViewerStartMs);
  const more = g.__tamiasViewerStartBounds;
  if (more && typeof more === 'object') {
    for (const key of ['documentLoadingMs', 'partQuietMs', 'attemptCapMs', 'deadlineMs'] as const) {
      take(key, (more as Record<string, unknown>)[key]);
    }
  }
  return Object.keys(bounds).length ? { bounds, tickMs: 250 } : {};
}

/** The time a start has run, shared by its documents (kept across the automatic reload). */
export interface StartSpan {
  elapsedMs: number;
}

/** Where one viewer document's start stands, as the watchdog keeps it. */
export interface AttemptClock {
  /** The whole start. */
  start: StartSpan;
  /** This document's time. */
  elapsedMs: number;
  /** Time since a file last arrived (or the document began). */
  quietMs: number;
  /** When it was last looked at. */
  lastLookAt: number;
  /** How many of the document's files had arrived when last looked at. */
  resources: number;
}

export function newAttemptClock(start: StartSpan, now: number, resources: number): AttemptClock {
  return { start, elapsedMs: 0, quietMs: 0, lastLookAt: now, resources };
}

/**
 * What the watchdog makes of a look at the viewer document. "wait" reasons:
 * a file just came in, the document or a part is on its way, nothing yet.
 * "give up" reasons: nothing came in (no progress), a file on its way stopped
 * coming (stalled), the document took too long however many files came in,
 * the whole start passed its deadline. Every give-up ends in the automatic
 * reload or in "did not start".
 */
export type StartVerdict =
  | { act: 'wait'; why: 'files arriving' | 'document loading' | 'part on its way' | 'no report yet' }
  | { act: 'give up'; why: 'no progress' | 'download stalled' | 'attempt too long' | 'deadline' };

/**
 * The watchdog's rule. Counts the time since the last look (at most
 * {@link MAX_STEP_TICKS} looks' worth) and updates `clock`.
 */
export function judgeStart(
  clock: AttemptClock,
  p: ViewerStartProgress,
  now: number,
  b: ViewerStartBounds = VIEWER_START_BOUNDS,
  tickMs = TICK_MS
): StartVerdict {
  const step = Math.min(Math.max(0, now - clock.lastLookAt), MAX_STEP_TICKS * tickMs);
  clock.lastLookAt = now;
  clock.start.elapsedMs += step;
  clock.elapsedMs += step;
  clock.quietMs += step;
  if (clock.start.elapsedMs >= b.deadlineMs) return { act: 'give up', why: 'deadline' };
  if (clock.elapsedMs >= b.attemptCapMs) return { act: 'give up', why: 'attempt too long' };
  if (p.resources !== clock.resources) {
    clock.resources = p.resources;
    clock.quietMs = 0;
    return { act: 'wait', why: 'files arriving' };
  }
  if (p.documentLoading) {
    return clock.quietMs >= b.documentLoadingMs
      ? { act: 'give up', why: 'download stalled' }
      : { act: 'wait', why: 'document loading' };
  }
  if (p.partPending) {
    return clock.quietMs >= b.partQuietMs ? { act: 'give up', why: 'download stalled' } : { act: 'wait', why: 'part on its way' };
  }
  return clock.quietMs >= b.attemptMs ? { act: 'give up', why: 'no progress' } : { act: 'wait', why: 'no report yet' };
}

/** One of the watchdog's decisions, for the log (#237): no file names or identifiers. */
export interface ViewerStartDecision {
  /** What it decided: a verdict's reason, or what it did. */
  decision: StartVerdict['why'] | 'reloaded' | 'did not start' | 'ready' | 'unavailable';
  /** Did it end the wait or act (give up, reload, ready, did not start), rather than keep waiting? */
  acts: boolean;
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
  /** The document at /ohif/ is still loading its own scripts (readyState not complete). */
  documentLoading: boolean;
  /** It has loaded, and a part it loads on demand is still pending. */
  partPending: boolean;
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
  /** This start already said it did not start: further documents wait quietly. */
  private failedShown = false;
  private token = 0;
  private abortCurrent: () => void = () => undefined;
  /**
   * The current start's time, from its first document (the shell mounting the
   * viewer, Try again, or a restart once the viewer was ready) to ready: kept
   * across the automatic reload and across each document's load event, which
   * begins again too (OhifViewer).
   */
  private span: StartSpan = { elapsedMs: 0 };
  private spanOpen = false;
  private readonly bounds: ViewerStartBounds;
  private readonly now: () => number;
  private readonly tickMs: number;

  constructor(private readonly d: ViewerStartDeps) {
    this.bounds = { ...VIEWER_START_BOUNDS, ...d.bounds };
    this.now = d.now ?? (() => Date.now());
    this.tickMs = d.tickMs ?? TICK_MS;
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
    // A new start, unless one is under way (its automatic reload, a document's load event, a start that failed).
    if (!this.spanOpen) this.span = { elapsedMs: 0 };
    this.spanOpen = true;
    const attempt = this.autoReloaded ? 2 : 1;
    const clock = newAttemptClock(this.span, this.now(), this.d.progress().resources);
    let said = '';
    const decide = (decision: ViewerStartDecision['decision'], acts: boolean) => {
      if (decision === said) return;
      said = decision;
      this.d.onDecision?.({ decision, acts, attempt, elapsedMs: clock.start.elapsedMs, quietMs: clock.quietMs });
    };
    // After "did not start", a document that loads meanwhile is waited for quietly: no "Starting viewer…"
    // again, no second message.
    const quiet = this.failedShown;
    if (!quiet) this.d.onPhase('starting');

    const stalled = () => {
      end();
      // Said once per start: the wait failing after "did not start" says nothing new.
      if (this.failedShown) return;
      // Past the deadline in the first document (shorter bounds only): reloaded all the same, so the
      // message is true; the reloaded document is then past it at its first look.
      if (!this.autoReloaded) {
        this.autoReloaded = true;
        decide('reloaded', true);
        this.d.reload();
        this.begin();
        return;
      }
      // Still waiting, quietly: a document that starts late is taken as ready.
      this.failedShown = true;
      decide('did not start', true);
      this.d.onPhase('failed', { diagnostics: this.d.diagnose() });
    };
    if (!quiet) {
      ticker = setInterval(() => {
        if (!live()) return end();
        const verdict = judgeStart(clock, this.d.progress(), this.now(), this.bounds, this.tickMs);
        decide(verdict.why, verdict.act === 'give up');
        if (verdict.act === 'give up') stalled();
      }, this.tickMs);
    }

    this.d.wait(signal).then(
      () => {
        if (!live()) return;
        end();
        decide('ready', true);
        // The next start (a restart for another study) gets its own automatic reload.
        this.autoReloaded = false;
        this.failedShown = false;
        this.spanOpen = false;
        this.d.onPhase('ready');
      },
      async (e: unknown) => {
        if (!live() || signal.aborted) return;
        end();
        const offline = await this.d.offline(e).catch(() => false);
        if (!live()) return;
        if (offline) {
          decide('unavailable', true);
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
    this.failedShown = false;
    this.spanOpen = false;
    this.d.reload();
    return this.begin();
  }
}
