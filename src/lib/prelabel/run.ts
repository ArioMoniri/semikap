/**
 * "Label a folder": one model over every image of a folder, one case at a
 * time, one mask per case (src/lib/prelabel/label-case.ts).
 *
 * The case loop is `runBatch` (src/lib/benchmark/batch-runner.ts): strictly
 * one case at a time, a failing case recorded with its reason while the run
 * goes on, Cancel taking effect before the next case (the case under way
 * finishes and is written). A case's volume, model input and labels live in
 * its own call and are released before the next case is read.
 *
 * When the output can be rewritten (a folder), `prelabel.json` is written
 * again after every case, so a run cut short (tab closed, laptop asleep)
 * still leaves a record of what was written. A zip gets it once, at the end.
 *
 * Nothing leaves the device and nothing is logged: file names stay in the
 * record written to the user's own folder.
 */
import { runBatch } from '../benchmark/batch-runner';
import type { BatchCase } from '../benchmark/batch';
import { PRELABEL_FILE, type PrelabelCase } from './cases';
import { labelCase, type Infer, type PrelabelMapping, type PrelabelModel } from './label-case';
import { buildPrelabelRecord, prelabelJson, type CaseEntry, type PrelabelRecord } from './report';
import type { PrelabelSink } from './sinks';
import { timeLeftText } from './eta';

export interface PrelabelProgress {
  /** One entry per case, in run order. */
  entries: CaseEntry[];
  /** Index of the case under way; null between cases and at the end. */
  current: number | null;
  /** "about 4 min left" once the first mask is written; '' before. */
  timeLeft: string;
}

export interface PrelabelRunOptions {
  cases: readonly PrelabelCase[];
  /** The bytes of one image (read when its case starts). */
  read(c: PrelabelCase): Promise<Uint8Array>;
  model: PrelabelModel;
  mapping: PrelabelMapping | null;
  infer: Infer;
  sink: PrelabelSink;
  appVersion: string;
  onProgress?(p: PrelabelProgress): void;
  /** True to stop before the next case starts. */
  shouldCancel?(): boolean;
  /** Clock for the record's times (tests). */
  now?(): Date;
  /** Milliseconds for case times (tests). */
  clock?(): number;
}

export interface PrelabelRunResult {
  record: PrelabelRecord;
  entries: CaseEntry[];
}

export async function runPrelabel(opts: PrelabelRunOptions): Promise<PrelabelRunResult> {
  const now = opts.now ?? (() => new Date());
  const clock = opts.clock ?? (() => performance.now());
  const startedAt = now().toISOString();
  const entries: CaseEntry[] = opts.cases.map((c) => ({ case: c, status: 'not started' }));
  const finished: number[] = [];
  let current: number | null = null;
  let cancelled = false;
  const { manifest } = opts.model;

  const record = (endedAt: string | null) =>
    buildPrelabelRecord({
      appVersion: opts.appVersion,
      model: { name: manifest.name, version: manifest.version, sha256: opts.model.hash },
      mapping: opts.mapping ? { rows: opts.mapping.rows, list: opts.mapping.list, modelLabels: manifest.output.labels } : null,
      startedAt,
      endedAt,
      cancelled,
      entries,
    });
  const report = () =>
    opts.onProgress?.({
      entries: entries.map((e) => ({ ...e })),
      current,
      // The case under way is still "not started" in the entries: it counts as one case left.
      timeLeft: timeLeftText(finished, entries.filter((e) => e.status === 'not started').length),
    });

  const batch: BatchCase[] = opts.cases.map((c) => ({ caseId: c.maskName, imageName: c.imageName }));
  report();
  await runBatch(
    batch,
    async (_bc, i) => {
      const c = opts.cases[i]!;
      const t0 = clock();
      current = i;
      report();
      try {
        const res = await labelCase(await opts.read(c), opts.model, opts.mapping, opts.infer, opts.appVersion);
        try {
          await opts.sink.write(c.maskName, res.maskFile);
          await opts.sink.write(c.labelsName, res.labelsFile);
        } catch (e) {
          throw new Error(`The mask could not be written: ${(e as Error).message}`);
        }
        entries[i] = { case: c, status: 'done', ms: clock() - t0, stats: res.stats };
      } catch (e) {
        entries[i] = { case: c, status: 'failed', ms: clock() - t0, reason: (e as Error).message };
        throw e;
      } finally {
        // Time left counts finished masks: a file that fails at once says nothing about the next case.
        if (entries[i]!.status === 'done') finished.push(clock() - t0);
        current = null;
        if (opts.sink.rewrites) await opts.sink.write(PRELABEL_FILE, prelabelJson(record(null))).catch(() => {});
        report();
      }
      return { records: [], scored: false };
    },
    {
      shouldCancel: () => {
        if (opts.shouldCancel?.()) cancelled = true;
        return cancelled;
      },
    }
  );
  cancelled = cancelled && entries.some((e) => e.status === 'not started');
  const done = record(now().toISOString());
  await opts.sink.write(PRELABEL_FILE, prelabelJson(done));
  report();
  return { record: done, entries };
}
