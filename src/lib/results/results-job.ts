/**
 * The results of a locked study as one job of plain data, so the results
 * engine can run in the results worker (src/workers/results.worker.ts) or,
 * where no worker starts, in the page (S3 follow-up). Either way the same
 * pure function runs on the same input, so the results and their digests are
 * the same to the bit (tests/results-worker.test.ts).
 *
 * What crosses to the worker is what the engine reads and nothing more:
 * - the study with its locked versions, and of its audit chain only the
 *   first `results.opened` record's head lock hash (which version is
 *   primary), with no actor;
 * - the units' pseudonymous keys, strata, references, scores, findings,
 *   tissue areas, scoring regions and scored positions (#288 E6), and
 *   readers' scores (#288 E4),
 *   slide-QC flags with their tile positions (#288 E7);
 * - for slide studies, each slide's pseudonymous slide and part key.
 * No file names, no file bytes and no profile name.
 *
 * The worker gates each version itself (`computeStudyResults`), so the
 * engine still sees only a locked analysis made by `lockedAnalysis`.
 */
import type { AuditRecord } from '../monitor/audit-log';
import type { SlideRecord } from '../pathology/eval/slide-manifest';
import { BuildChangedError, NotLockedError, PlanParameterError, StudyStateError, type Study } from '../plan/study';
import { withBootstrapProgress } from '../stats/cluster-bootstrap';
import type { EvalUnit } from '../study/eval-unit';
import { computeStudyResults, ResultsInputError, resultsDigest, type StudyResults } from './engine';

type JobSlide = Pick<SlideRecord, 'slideKey' | 'partKey'>;

export interface ResultsJob {
  study: Study;
  appVersion: string;
  statsVersion: string;
  /** The versions to compute, in the page's order. */
  versions: number[];
  acceptBuildChange: boolean;
  units: EvalUnit[];
  slides: JobSlide[] | null;
}

/** How far the job is: version `version` of `versions`, its `interval`-th bootstrap, `done` of `total` draws. */
export interface ResultsProgress {
  version: number;
  versions: number;
  interval: number;
  done: number;
  total: number;
}

export interface ComputedVersion {
  results: StudyResults;
  digest: string;
}

/** Messages from the results worker. */
export type ResultsMessage =
  | ({ type: 'progress' } & ResultsProgress)
  | { type: 'done'; computed: ComputedVersion[] }
  | { type: 'error'; message: string };

/** The fields of a unit the engine reads, in a fresh object (anything else the import kept stays behind). */
function unitOf(u: EvalUnit): EvalUnit {
  return {
    unitId: u.unitId,
    clusterId: u.clusterId,
    level: u.level,
    strata: u.strata,
    reference: u.reference,
    scores: u.scores,
    ...(u.findings ? { findings: u.findings } : {}),
    ...(u.tissue ? { tissue: u.tissue } : {}),
    ...(u.scoringRegion ? { scoringRegion: u.scoringRegion } : {}),
    ...(u.scoredPositions ? { scoredPositions: u.scoredPositions } : {}),
    ...(u.readerScores ? { readerScores: u.readerScores } : {}),
    ...(u.slideQc ? { slideQc: u.slideQc } : {}),
  };
}

/** The study as the gate reads it: its locked versions, and which head was opened first. */
function studyOf(s: Study): Study {
  const opened = s.audit.find((r) => r.kind === 'results.opened');
  const head = opened?.data.headLockSha256;
  const audit: AuditRecord[] = opened && typeof head === 'string' ? [{ ...opened, actor: '', data: { headLockSha256: head } }] : [];
  return { ...s, draft: null, tombstone: null, audit };
}

/** The job for these versions of a study, from the rows on the page. */
export function resultsJob(
  study: Study,
  rows: { units: readonly EvalUnit[]; slides: readonly JobSlide[] | null },
  ctx: { appVersion: string; statsVersion: string; versions: number[]; acceptBuildChange: boolean },
): ResultsJob {
  return {
    study: studyOf(study),
    appVersion: ctx.appVersion,
    statsVersion: ctx.statsVersion,
    versions: [...ctx.versions],
    acceptBuildChange: ctx.acceptBuildChange,
    units: rows.units.map(unitOf),
    slides: rows.slides ? rows.slides.map((s) => ({ slideKey: s.slideKey, partKey: s.partKey })) : null,
  };
}

/** Run a job here and now, version by version; `onProgress` hears each bootstrap's draws. */
export async function runResultsJob(job: ResultsJob, onProgress?: (p: ResultsProgress) => void): Promise<ComputedVersion[]> {
  const out: ComputedVersion[] = [];
  for (const [i, version] of job.versions.entries()) {
    let interval = 0;
    const report = (done: number, total: number) => {
      if (done === 0) interval++;
      onProgress?.({ version: i + 1, versions: job.versions.length, interval, done, total });
    };
    const results = withBootstrapProgress(report, () =>
      computeStudyResults(job.study, job.units, {
        appVersion: job.appVersion,
        statsVersion: job.statsVersion,
        version,
        acceptBuildChange: job.acceptBuildChange,
        ...(job.slides ? { slides: job.slides } : {}),
      }),
    );
    out.push({ results, digest: await resultsDigest(results) });
  }
  return out;
}

/**
 * What the page may say about a failed job. The engine's and the gate's own
 * messages name no unit, file or patient, so they pass; any other error is
 * told by its kind only, because its text could quote the data.
 */
export function jobErrorMessage(err: unknown): string {
  const known = [ResultsInputError, NotLockedError, PlanParameterError, StudyStateError, BuildChangedError];
  if (known.some((k) => err instanceof k)) return (err as Error).message;
  const kind = err instanceof Error && /^[A-Za-z]{1,40}$/.test(err.name) ? err.name : 'Error';
  return `The results could not be computed (${kind}).`;
}
