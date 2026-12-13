/**
 * The statistics that can take seconds on large tables, described as plain
 * data so they can run in the stats worker (src/workers/stats.worker.ts) or,
 * where no worker starts, in the page (issue #161). Either way the same pure
 * function runs on the same input, so the result is the same to the bit.
 */
import { readersVsAi, type ReadersOptions, type ReadersVsAi, type ReadsInput } from '../agreement/reader-band';
import { permutationTest, type PermutationResult } from './paired-tests';

export type StatsJob =
  | { kind: 'readersVsAi'; input: ReadsInput; opts?: Omit<ReadersOptions, 'onProgress'> }
  | { kind: 'permutationTest'; d: readonly number[]; alpha?: number; opts?: { maxExactN?: number; mcSamples?: number; seed?: number } };

export type StatsResult<J extends StatsJob> = J extends { kind: 'readersVsAi' } ? ReadersVsAi : PermutationResult;

/** Run a job here and now; `onProgress` hears the share done (0 to 1). */
export function computeStats<J extends StatsJob>(job: J, onProgress?: (fraction: number) => void): StatsResult<J> {
  const progress = onProgress ? (done: number, total: number) => onProgress(total > 0 ? done / total : 1) : undefined;
  if (job.kind === 'readersVsAi') return readersVsAi(job.input, { ...job.opts, ...(progress ? { onProgress: progress } : {}) }) as StatsResult<J>;
  return permutationTest(job.d, job.alpha, { ...job.opts, ...(progress ? { onProgress: progress } : {}) }) as StatsResult<J>;
}

/** Messages from the stats worker. */
export type StatsMessage<T = unknown> = { type: 'progress'; fraction: number } | { type: 'done'; result: T } | { type: 'error'; message: string };
