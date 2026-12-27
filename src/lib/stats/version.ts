/**
 * Version of the statistics code that computes locked-plan results (#258).
 *
 * It is written into every locked analysis plan and so into the plan hash,
 * next to the app version. Bump it in the same change whenever a function in
 * `src/lib/stats` or the results engine can return a different number for the
 * same input (a fixed interval method, a new tie rule, a changed resampling
 * order), and say so in the CHANGELOG. A result opened under a different
 * version than the plan was locked with is flagged (see `src/lib/plan/study.ts`).
 */
export const STATS_MODULE_VERSION = 'tamias-stats-1';
