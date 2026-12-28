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
 * The record holds the size and SHA-256 of each file written, so a later
 * run replaces a file only while it is still the bytes this run wrote.
 *
 * A folder that does not take files stops the run at once: the record is
 * written before the first case (so a read-only folder or a full disk is
 * found before any model time is spent), and the first write that fails
 * stops the run there, with the reason in plain words.
 *
 * A label mapping is applied only when it is saved for this model and list
 * and still fits both: a stale one, or none where the list asks for one,
 * stops the run before it starts (the sheet offers the check).
 *
 * Nothing leaves the device and nothing is logged: file names stay in the
 * record written to the user's own folder.
 */
import { runBatch } from '../benchmark/batch-runner';
import type { BatchCase } from '../benchmark/batch';
import { PRELABEL_FILE, type FileDigest, type PrelabelCase } from './cases';
import { labelCase, type Infer, type PrelabelMapping, type PrelabelModel } from './label-case';
import { buildPrelabelRecord, prelabelJson, type CaseEntry, type PrelabelRecord } from './report';
import { digestOf, writeProblem, type PrelabelSink } from './sinks';
import { timeLeftText } from './eta';
import { draftMapping, mappingApplies, type SavedMapping } from '../labels/mapping';
import type { LabelList } from '../labels/lists';

/** The label mapping a run is asked to apply: the list, and the mapping saved for this model and list. */
export interface RunMapping {
  list: LabelList;
  saved: SavedMapping | null;
}

/**
 * The rows to apply, or why the run cannot start: under a list that asks for
 * a mapping (a model of two or more labels), one must be saved for this
 * model and list and not be out of date. Review › Run asks the same.
 */
export function mappingForRun(modelLabels: Readonly<Record<number, string>>, activeList: LabelList | null, mapping: RunMapping | null): PrelabelMapping | null {
  if (!mappingApplies(modelLabels, activeList)) return null;
  if (!mapping || mapping.list.id !== activeList.id) throw new Error(`Check the label mapping to ${activeList.schema.name} first.`);
  const draft = draftMapping(modelLabels, mapping.list, mapping.saved);
  if (!draft.saved) throw new Error(`Check the label mapping to ${activeList.schema.name} first.`);
  if (draft.stale) throw new Error('The saved label mapping is out of date: check it again first.');
  return { rows: draft.rows, list: mapping.list };
}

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
  /** The active label list (null: none). */
  labelList: LabelList | null;
  /** The mapping saved for this model and that list; checked before the run starts. */
  mapping: RunMapping | null;
  infer: Infer;
  /** Also work out each case's margin between the top two class scores (#135). */
  margins?: boolean;
  sink: PrelabelSink;
  /** Name of the record in the output (prelabel.json unless that name is not this tool's). */
  recordName?: string;
  /** Files of an earlier run left in the folder and not written again, with their size and SHA-256. */
  earlierFiles?: readonly FileDigest[];
  /** Abort: the case under way is dropped (left "not started"), no case starts, the record is written. */
  signal?: AbortSignal;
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
  /** Why the output stopped taking files, in plain words; null when every case's write went through. */
  outputProblem: string | null;
  /** Every case's files went through, but the record at the end did not: why, in plain words. */
  recordProblem: string | null;
  /** The record is in the output (false when the folder would not take it). */
  recordWritten: boolean;
  /** Files of this run that failed and could not be removed again (empty, cut short, or a mask without its labels file). */
  leftBehind: string[];
  /** The record's name in the output. */
  recordName: string;
}

export async function runPrelabel(opts: PrelabelRunOptions): Promise<PrelabelRunResult> {
  const now = opts.now ?? (() => new Date());
  const clock = opts.clock ?? (() => performance.now());
  const startedAt = now().toISOString();
  const recordName = opts.recordName ?? PRELABEL_FILE;
  const entries: CaseEntry[] = opts.cases.map((c) => ({ case: c, status: 'not started' }));
  const finished: number[] = [];
  let current: number | null = null;
  let cancelled = false;
  let outputProblem: string | null = null;
  const leftBehind = new Set<string>();
  const left = () => [...new Set([...(opts.sink.leftBehind ?? []), ...leftBehind])];
  const { manifest } = opts.model;
  // Before anything runs: never with a stale mapping, or without one where the list asks for it.
  const mapping = mappingForRun(manifest.output.labels, opts.labelList, opts.mapping);
  // No mapping but a list in use (a one-label model): matched to the list by name, as Review shows it.
  const schema = mapping ? null : (opts.labelList?.schema ?? null);
  const aborted = () => !!opts.signal?.aborted;

  const record = (endedAt: string | null) =>
    buildPrelabelRecord({
      appVersion: opts.appVersion,
      model: { name: manifest.name, version: manifest.version, sha256: opts.model.hash },
      mapping: mapping ? { rows: mapping.rows, list: mapping.list, modelLabels: manifest.output.labels } : null,
      startedAt,
      endedAt,
      cancelled,
      entries,
      earlierFiles: opts.earlierFiles ?? [],
      ...(opts.margins ? { margins: true } : {}),
    });
  const report = () =>
    opts.onProgress?.({
      entries: entries.map((e) => ({ ...e })),
      current,
      // The case under way is still "not started" in the entries: it counts as one case left.
      timeLeft: timeLeftText(finished, entries.filter((e) => e.status === 'not started').length),
    });
  let recordProblem: string | null = null;
  const writeRecord = async (endedAt: string | null, last = false) => {
    try {
      await opts.sink.write(recordName, prelabelJson(record(endedAt)));
      return true;
    } catch (e) {
      // The last write alone failing does not undo the cases: it is the record that is missing.
      if (last && !outputProblem && opts.sink.rewrites) recordProblem = writeProblem(e);
      else outputProblem ??= writeProblem(e);
      return false;
    }
  };

  report();
  // The record first: a folder that does not take files is found before any model time is spent.
  if (opts.sink.rewrites && !(await writeRecord(null))) {
    report();
    return { record: record(null), entries, outputProblem, recordProblem, recordWritten: false, recordName, leftBehind: left() };
  }

  const batch: BatchCase[] = opts.cases.map((c) => ({ caseId: c.maskName, imageName: c.imageName }));
  await runBatch(
    batch,
    async (_bc, i) => {
      const c = opts.cases[i]!;
      const t0 = clock();
      current = i;
      report();
      try {
        const res = await labelCase(await opts.read(c), opts.model, mapping, opts.infer, opts.appVersion, schema, !!opts.margins);
        if (aborted()) throw new DOMException('Stopped', 'AbortError');
        let wrote = false;
        try {
          await opts.sink.write(c.maskName, res.maskFile);
          wrote = true;
          await opts.sink.write(c.labelsName, res.labelsFile);
        } catch (e) {
          outputProblem = writeProblem(e);
          // A mask without its labels file is not left behind as if it were done.
          if (wrote) {
            const gone = await (opts.sink.remove?.(c.maskName).then(() => true) ?? Promise.resolve(false)).catch(() => false);
            if (!gone && opts.sink.rewrites) leftBehind.add(c.maskName);
          }
          throw new Error(`The mask could not be written: ${outputProblem}.`);
        }
        const written = { mask: await digestOf(c.maskName, res.maskFile), labels: await digestOf(c.labelsName, res.labelsFile) };
        entries[i] = {
          case: c,
          status: 'done',
          ms: clock() - t0,
          stats: res.stats,
          leftOut: res.leftOut,
          ...(res.noValueVoxels ? { noValueVoxels: res.noValueVoxels } : {}),
          ...(res.margin ? { margin: res.margin } : {}),
          written,
        };
      } catch (e) {
        // Dropped on abort: the case under way counts as not started.
        if (!aborted()) entries[i] = { case: c, status: 'failed', ms: clock() - t0, reason: (e as Error).message };
        throw e;
      } finally {
        // Time left counts finished masks: a file that fails at once says nothing about the next case.
        if (entries[i]!.status === 'done') finished.push(clock() - t0);
        current = null;
        if (opts.sink.rewrites && !outputProblem) await writeRecord(null);
        report();
      }
      return { records: [], scored: false };
    },
    {
      shouldCancel: () => {
        if (opts.shouldCancel?.() || aborted()) cancelled = true;
        // The folder will not take files: the next cases would only fail the same way.
        return cancelled || outputProblem !== null;
      },
    }
  );
  cancelled = cancelled && entries.some((e) => e.status === 'not started');
  const done = record(now().toISOString());
  const recordWritten = await writeRecord(done.endedAt, true);
  report();
  return { record: done, entries, outputProblem, recordProblem, recordWritten, recordName, leftBehind: left() };
}
