/**
 * Time left on a folder run, in words (pure). Shown once the first case is
 * finished: the mean time of the cases done so far (the last three weigh
 * most, so a slow start does not stay in the estimate) times the cases left.
 *
 * A small local helper: a shared one for every long run is planned
 * (gap audit V6); this one can be swapped for it without changing the text.
 */

/** Longer than this reads as "more than a day": an estimate that far out is noise. */
const CAP_MS = 24 * 60 * 60 * 1000;

/** Estimated milliseconds left, or null before the first case is done or when nothing is left. */
export function msLeft(caseMs: readonly number[], remaining: number): number | null {
  const done = caseMs.filter((ms) => Number.isFinite(ms) && ms >= 0);
  if (done.length === 0 || remaining <= 0) return null;
  const recent = done.slice(-3);
  const recentMean = recent.reduce((s, x) => s + x, 0) / recent.length;
  const allMean = done.reduce((s, x) => s + x, 0) / done.length;
  // Recent cases count twice as much as the run as a whole.
  const perCase = (2 * recentMean + allMean) / 3;
  return perCase * remaining;
}

/** "about 4 min left", "under a minute left", "about 2 h 10 min left"; '' when not known yet. */
export function timeLeftText(caseMs: readonly number[], remaining: number): string {
  const ms = msLeft(caseMs, remaining);
  if (ms === null) return '';
  if (ms > CAP_MS) return 'more than a day left';
  const min = Math.round(ms / 60_000);
  if (min < 1) return 'under a minute left';
  if (min < 60) return `about ${min} min left`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  return m === 0 ? `about ${h} h left` : `about ${h} h ${m} min left`;
}
