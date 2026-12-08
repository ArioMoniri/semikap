/**
 * Turn already-computed per-case results (the "Excel path") into synthetic
 * {@link BenchmarkRecord}s so the *existing* comparison table and statistical
 * panels work unchanged — no inference required.
 *
 * A user who already scored two models offline exports a CSV/TSV, imports it
 * via {@link parseSegResultsCsv}, and these helpers lift each row into a record
 * carrying just the metrics that were provided. Missing metrics (an optional
 * column, or a cell left empty or "NaN") are stored as `NaN` so the aggregators
 * skip them and the paired comparison leaves those cases out of that measure.
 *
 * Pure + deterministic (id generation is injectable for tests).
 */

import type { SegResultRow } from '../stats/results-import';
import type { SegMetrics } from '../metrics/segmentation';
import type { BenchmarkRecord } from './types';

/** Build a per-label metric entry from an imported row (only metrics given). */
function rowToSegMetrics(row: SegResultRow): SegMetrics {
  return {
    label: 1,
    dice: row.dice ?? NaN,
    iou: row.iou ?? NaN,
    precision: NaN,
    recall: NaN,
    f1: NaN,
    tp: NaN,
    fp: NaN,
    fn: NaN,
    refVoxels: NaN,
    predVoxels: NaN,
    volumeDiffMl: NaN,
    volumetricSimilarity: NaN,
    hd95Mm: row.hd95Mm ?? NaN,
    assdMm: row.assd ?? NaN,
  };
}

/** A short random id for one import or run (8 hex digits). */
export function newImportId(): string {
  return [...crypto.getRandomValues(new Uint8Array(4))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Options for {@link segRowsToRecords}. */
export interface ImportRecordOptions {
  /** Owning local profile id. */
  profileId: string;
  /** App version stamped onto each record. */
  appVersion: string;
  /** Human label for the imported dataset (e.g. the file name). */
  datasetName?: string;
  /**
   * This import, in every record id (`imported:model:case:<importId>`), so two
   * files with the same model and case names never share an id. Defaults to a
   * new random one; the bundled example passes a fixed one.
   */
  importId?: string;
  /** Custom id generator (overrides the default and `importId`). */
  idFor?: (row: SegResultRow, index: number) => string;
  /** ISO timestamp stamped onto each record (defaults left to the caller). */
  createdAt?: string;
}

/**
 * Convert imported segmentation result rows into benchmark records — one record
 * per (case, model) row. The model version is fixed to `"imported"` so imported
 * results never collide with a locally-run model of the same name.
 *
 * @param rows - Rows from {@link parseSegResultsCsv}.
 * @param opts - Profile / version / labelling and id options.
 * @returns One {@link BenchmarkRecord} per input row, in input order.
 */
export function segRowsToRecords(
  rows: SegResultRow[],
  opts: ImportRecordOptions,
): BenchmarkRecord[] {
  const dataset = opts.datasetName ?? 'imported results';
  const createdAt = opts.createdAt ?? '1970-01-01T00:00:00.000Z';
  const importId = opts.importId ?? newImportId();
  const idFor = opts.idFor ?? ((row: SegResultRow) => `imported:${row.model}:${row.caseId}:${importId}`);

  return rows.map((row, i) => ({
    schema: 'tamias.benchmark.v1',
    id: idFor(row, i),
    profileId: opts.profileId,
    datasetName: dataset,
    task: 'segmentation',
    model: { name: row.model, version: 'imported', sha256: '' },
    case: {
      caseId: row.caseId,
      imageName: row.caseId,
      referenceName: dataset,
      ...(row.patientId ? { patientId: row.patientId } : {}),
    },
    runtime: { provider: 'imported', inferMs: NaN, totalMs: NaN },
    segmentation: [rowToSegMetrics(row)],
    importId,
    createdAt,
    appVersion: opts.appVersion,
  }));
}
