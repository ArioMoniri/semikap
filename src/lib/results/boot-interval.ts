/**
 * A cluster bootstrap as the results JSON carries it ({@link BootstrapInterval}),
 * shared by the results engine, H1's detection metrics and the scored
 * endpoints (#288 E2). Pure.
 */
import type { ClusterBootstrapStat } from '../stats/cluster-bootstrap';
import type { BootstrapInterval } from './engine';

const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

/** The bootstrap's limits (× `scale`, for false alarms per 100 units) and its counts; null bounds when not estimable. */
export function bootInterval(s: ClusterBootstrapStat, resampled: BootstrapInterval['resampled'], scale = 1): BootstrapInterval {
  return {
    method: 'cluster-bootstrap',
    resampled,
    low: s.estimable ? finite(s.low * scale) : null,
    high: s.estimable ? finite(s.high * scale) : null,
    B: s.B,
    seed: s.seed,
    prng: s.prng,
    alpha: s.alpha,
    clusters: s.clusters,
    units: s.units,
    validDraws: s.validDraws,
    degenerateDraws: s.degenerateDraws,
    pValue: s.pValue,
    pBelow: s.pBelow,
    estimable: s.estimable,
    reason: s.reason,
    warnings: [...s.warnings],
  };
}
