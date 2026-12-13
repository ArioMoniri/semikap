/**
 * Time left on a long run, from its progress readings (tests/time-left.test.ts).
 *
 * The estimate is the pace of the last few steps applied to what remains.
 * It is shown only when it can be trusted:
 *  - nothing before 3 samples at least a second apart, or before 10 percent
 *    is done (the first steps of a run include start-up work and say little);
 *  - nothing when progress has stalled, is complete, or is not measurable;
 *  - progress that goes backwards starts the estimate again;
 *  - the text is rounded ("about 4 min left"), never seconds or decimals,
 *    never negative, capped at "more than 12 h left" and hidden past two days.
 */

/** One progress reading: when (ms, any clock) and how far (0 to 1). */
export interface ProgressSample {
  t: number;
  fraction: number;
}

/** Samples needed before anything is shown (the start of the run counts). */
export const MIN_SAMPLES = 3;
/** Progress needed before anything is shown. */
export const MIN_FRACTION = 0.1;

/** Samples the pace is taken over: the last 5 steps. */
const WINDOW = 6;
/** Readings closer than this replace the newest sample instead of adding one. */
const MIN_GAP_MS = 1_000;
/** No progress for this many average steps (and at least STALL_MIN_MS): stalled. */
const STALL_STEPS = 4;
const STALL_MIN_MS = 10_000;
/** Above this the text is capped. */
const CAP_HOURS = 12;
/** Above this nothing is shown: the estimate is not believable. */
const MAX_SECONDS = 48 * 3600;

/**
 * Add a reading to the recent samples (returns a new array).
 * A reading with no measurable progress clears them; one that goes backwards
 * (in progress or in time) starts again from itself; one that repeats the
 * last progress is dropped, so the time of the last advance is kept.
 */
export function addSample(samples: readonly ProgressSample[], next: ProgressSample): ProgressSample[] {
  if (!Number.isFinite(next.t) || !Number.isFinite(next.fraction) || next.fraction < 0) return [];
  const sample = { t: next.t, fraction: Math.min(1, next.fraction) };
  const last = samples.at(-1);
  if (!last) return [sample];
  if (sample.t < last.t || sample.fraction < last.fraction) return [sample];
  if (sample.fraction === last.fraction) return [...samples];
  const before = samples.at(-2);
  // Quick readings: the newest sample moves forward until it is a full gap after the one before it.
  if (before && last.t - before.t < MIN_GAP_MS) return [...samples.slice(0, -1), sample];
  return [...samples, sample].slice(-WINDOW);
}

/**
 * Seconds left, or null when there is not enough to estimate from (see the
 * rules at the top). `now` is the current time on the samples' clock; between
 * samples the estimate counts down by at most one average step, then holds,
 * and is dropped once the run has stalled.
 */
export function timeLeft(samples: readonly ProgressSample[], now?: number): number | null {
  const run = samples.reduce<ProgressSample[]>(addSample, []);
  const last = run.at(-1);
  const before = run.at(-2);
  const first = run[0];
  if (!last || !before || !first) return null;
  // The newest sample counts once it is a full gap after the one before it.
  const counted = run.length - (last.t - before.t < MIN_GAP_MS ? 1 : 0);
  if (counted < MIN_SAMPLES) return null;
  if (last.fraction < MIN_FRACTION || last.fraction >= 1) return null;

  const elapsedMs = last.t - first.t;
  const advanced = last.fraction - first.fraction;
  if (!(elapsedMs > 0) || !(advanced > 0)) return null;
  const atLastSample = ((1 - last.fraction) * elapsedMs) / advanced / 1000;

  const stepMs = elapsedMs / (run.length - 1);
  const waitedMs = now !== undefined && Number.isFinite(now) ? Math.max(0, now - last.t) : 0;
  if (waitedMs > Math.max(STALL_STEPS * stepMs, STALL_MIN_MS)) return null;

  const left = Math.max(0, atLastSample - Math.min(waitedMs, stepMs) / 1000);
  return Number.isFinite(left) && left <= MAX_SECONDS ? left : null;
}

/**
 * "under a minute left", "about 4 min left", "about 1 h 30 min left",
 * "more than 12 h left"; null for a missing, negative or absurd value.
 * Minutes are whole up to 9, then to the nearest 5; hours to the nearest
 * half up to 3, then whole.
 */
export function formatTimeLeft(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
  if (seconds < 0 || seconds > MAX_SECONDS) return null;
  if (seconds < 60) return 'under a minute left';
  const minutes = seconds / 60;
  if (minutes < 9.5) return `about ${Math.round(minutes)} min left`;
  if (minutes < 57.5) return `about ${Math.round(minutes / 5) * 5} min left`;
  const hours = minutes / 60;
  if (hours > CAP_HOURS + 0.5) return `more than ${CAP_HOURS} h left`;
  if (hours >= 2.75) return `about ${Math.round(hours)} h left`;
  const halves = Math.round(hours * 2);
  return halves % 2 === 0 ? `about ${halves / 2} h left` : `about ${(halves - 1) / 2} h 30 min left`;
}

/** The part of a run's progress state the estimate reads. */
export interface RunProgress {
  active: boolean;
  /** Progress is counted per stage: a new stage starts a new estimate. */
  stage: string;
  /** 0 to 1, or negative when the stage has no measurable progress. */
  fraction: number;
}

/**
 * Follows one progress display (the status bar's): feed it every progress
 * change with the time it arrived, ask it for the text to show.
 */
export class TimeLeftTracker {
  private samples: ProgressSample[] = [];
  private stage: string | null = null;

  update(progress: RunProgress, now: number): void {
    if (!progress.active) {
      this.samples = [];
      this.stage = null;
      return;
    }
    if (progress.stage !== this.stage) {
      this.samples = [];
      this.stage = progress.stage;
    }
    this.samples = addSample(this.samples, { t: now, fraction: progress.fraction });
  }

  /** The text to show at `now`, or null to show nothing. */
  text(now: number): string | null {
    return formatTimeLeft(timeLeft(this.samples, now));
  }
}
