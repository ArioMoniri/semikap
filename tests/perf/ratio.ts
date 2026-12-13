/**
 * Timing guards that hold on a loaded machine (issue #161). No wall-clock
 * limit: the work is timed on a small and a large input in the same test, so
 * a slow machine slows both. Each time is the fastest of a few repeats, taken
 * in turns after a warm-up. Set limits well above the linear ratio and well
 * below the quadratic one, so that only a change in complexity fails.
 */
function time(run: () => unknown): number {
  const t0 = performance.now();
  run();
  return performance.now() - t0;
}

/** How many times longer `big` takes than `small` (fastest repeats, measured in turns). */
export function growth(small: () => unknown, big: () => unknown, repeats = 5): number {
  small();
  big();
  let s = Infinity;
  let b = Infinity;
  for (let i = 0; i < repeats; i++) {
    s = Math.min(s, time(small));
    b = Math.min(b, time(big));
  }
  // A floor of 0.01 ms keeps a near-zero baseline from inflating the ratio.
  return b / Math.max(s, 0.01);
}
