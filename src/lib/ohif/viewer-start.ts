/**
 * The viewer's start, with a bound (#190). The viewer document (OHIF in the
 * iframe) is given {@link VIEWER_START_ATTEMPT_MS} to report it is ready.
 * When it has not, the frame is reloaded once on its own; when the second
 * start also fails the shell says the viewer did not start and offers "Try
 * again". There is never more than one automatic reload per start: a person's
 * "Try again" is a new start.
 *
 * The browser objects are passed in, so the rules are tested in node
 * (tests/viewer-start.test.ts).
 */

/** How long one start of the viewer document may take before it is reloaded, or given up. */
export const VIEWER_START_ATTEMPT_MS = 45_000;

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

export interface ViewerStartDeps {
  /** Resolves when the viewer is ready; rejects when `timeoutMs` passed (or it cannot start). */
  wait(timeoutMs: number): Promise<void>;
  /** Load a fresh viewer document in the frame. */
  reload(): void;
  /** Does this failure mean the viewer is not available offline? Then the offline message is shown instead. */
  offline(e: unknown): Promise<boolean>;
  diagnose(): ViewerStartDiagnostics;
  onPhase(
    phase: ViewerStartPhase,
    detail?: { diagnostics: ViewerStartDiagnostics; autoReloaded: boolean }
  ): void;
  attemptMs?: number;
}

export interface ViewerStartAttempt {
  /** Settles when this attempt is over (ready, failed, reloaded or cancelled); never rejects. */
  done: Promise<void>;
  cancel(): void;
}

export class ViewerStart {
  private autoReloaded = false;
  private token = 0;

  constructor(private readonly d: ViewerStartDeps) {}

  /** A viewer document is starting (the shell mounted it, or the frame loaded a new one). */
  begin(): ViewerStartAttempt {
    const token = ++this.token;
    const live = () => token === this.token;
    this.d.onPhase('starting');
    const done = this.d.wait(this.d.attemptMs ?? VIEWER_START_ATTEMPT_MS).then(
      () => {
        if (!live()) return;
        // The next start (a reload for another study) gets its own automatic reload.
        this.autoReloaded = false;
        this.d.onPhase('ready');
      },
      async (e: unknown) => {
        if (!live()) return;
        const offline = await this.d.offline(e).catch(() => false);
        if (!live()) return;
        if (offline) {
          this.d.onPhase('unavailable');
          return;
        }
        if (!this.autoReloaded) {
          this.autoReloaded = true;
          this.d.reload();
          this.begin();
          return;
        }
        this.d.onPhase('failed', { diagnostics: this.d.diagnose(), autoReloaded: true });
      }
    );
    return {
      done,
      cancel: () => {
        if (live()) this.token++;
      },
    };
  }

  /** The viewer is gone (the shell unmounted it): nothing more is reported. */
  stop(): void {
    this.token++;
  }

  /** "Try again": a new start, with its own automatic reload. */
  retry(): ViewerStartAttempt {
    this.autoReloaded = false;
    this.d.reload();
    return this.begin();
  }
}
