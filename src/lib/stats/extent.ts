/**
 * Smallest and largest value of a list, in a loop.
 *
 * `Math.min(...values)` passes every value as a function argument, and a
 * browser refuses a call past roughly 100,000 arguments ("Maximum call stack
 * size exceeded"). These give the same answer as the spread call for any
 * length: `Infinity` / `-Infinity` for an empty list, `NaN` when any value is
 * `NaN`, and `-0` below `0`. Callers that skip non-finite values filter first,
 * as they did before.
 */
export function minOf(values: Iterable<number>): number {
  let m = Infinity;
  for (const v of values) {
    if (v !== v) return NaN;
    if (v < m || (v === 0 && m === 0 && Object.is(v, -0))) m = v;
  }
  return m;
}

/** Largest value; see {@link minOf}. */
export function maxOf(values: Iterable<number>): number {
  let m = -Infinity;
  for (const v of values) {
    if (v !== v) return NaN;
    if (v > m || (v === 0 && m === 0 && Object.is(m, -0))) m = v;
  }
  return m;
}
