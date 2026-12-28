/**
 * `prelabel.json`: the record a "Label a folder" run writes next to its
 * masks (schema `tamias.prelabel.v1`).
 *
 * It holds the model (name, version, SHA-256 of its file), the label list
 * and the mapping (by name and value) when one applied, the app version,
 * when the run started and ended, and per case: the image's file name in
 * the chosen folder, the mask and labels file written, its status (done,
 * failed, not started) with the reason for a failure, and per label its
 * value, name, voxels and mL, and the model labels the mapping left out.
 * The names of files an earlier run wrote there and this one did not write
 * again. And `files`: the size and SHA-256 of every mask and labels file
 * the record vouches for (this run's and those earlier ones). A later run
 * replaces a file only while its size and hash are still these: anything
 * else, a person's correction above all, is kept, whatever its time.
 *
 * Nothing else: no folder or path (only names the user's own folder holds),
 * no DICOM fields, nothing from the image header. {@link buildPrelabelRecord}
 * copies the fields one by one, so nothing a caller holds can get in.
 */
import type { LabelList } from '../labels/lists';
import type { LeftOut, MappingRow } from '../labels/mapping';
import type { LabelStat } from '../export/stats';
import type { FileDigest, PrelabelCase } from './cases';
import { MARGIN_DESCRIPTION } from '../inference/margins';

export const PRELABEL_SCHEMA = 'tamias.prelabel.v1';
const STATEMENT = 'Research use only; not for clinical decisions. Masks are a model’s output, to be checked and corrected.';

export type CaseStatus = 'done' | 'failed' | 'not started';

export interface PrelabelLabel {
  value: number;
  name: string;
  voxels: number;
  /** null when the image's spacing is not known. */
  volumeMl: number | null;
}

export interface PrelabelCaseRecord {
  /** The image's name in the chosen folder. */
  image: string;
  status: CaseStatus;
  /** Written beside the record (done cases only). */
  mask?: string;
  labelsFile?: string;
  /** Why the case failed, in plain words. */
  reason?: string;
  /** Seconds the case took (done and failed cases). */
  seconds?: number;
  labels?: PrelabelLabel[];
  /** Model labels the mapping left out of the mask, with their voxels (done cases under a mapping). */
  leftOut?: Array<{ value: number; name: string; voxels: number }>;
  /** Voxels of the image that had no value (NaN) and were filled as background (done cases; absent when none). */
  noValueVoxels?: number;
  /** Runs with the margin option (#135), done cases: the margin between the top two class scores, or why there is none. */
  margin?: CaseMargin;
}

/**
 * A case's margin between the top two class scores (#135; src/lib/inference/margins.ts):
 * the mean over the voxels the model labels, per case, per label and per slice (slices
 * numbered from 1 along the viewer's stack, as the labels file numbers them; `slices` null
 * when the model's slices are not the viewer's). Or, for a model with one output channel or
 * without scores, why there is none.
 */
export type CaseMargin =
  | {
      available: true;
      /** null when the model labelled nothing. */
      mean: number | null;
      voxels: number;
      labels: Array<{ value: number; name: string; mean: number; voxels: number }>;
      /** The slice with the lowest mean margin; null when none is labelled, or slices are not known. */
      leastSureSlice: number | null;
      slices: Array<{ slice: number; mean: number; voxels: number }> | null;
    }
  | { available: false; reason: string };

export interface PrelabelMappingRecord {
  label: { value: number; name: string };
  /** The model labels that fill it. */
  from: Array<{ value: number; name: string }>;
}

export interface PrelabelRecord {
  schema: typeof PRELABEL_SCHEMA;
  app: { name: 'TAMIAS'; version: string };
  statement: string;
  model: { name: string; version: string; sha256: string };
  /** The label list the mapping is for; null when no mapping applied (one-label model or no list). */
  labelList: { id: string; name: string } | null;
  mapping: PrelabelMappingRecord[] | null;
  startedAt: string;
  /** null while the run is going. */
  endedAt: string | null;
  /** The run was stopped with Cancel before every case had started. */
  cancelled: boolean;
  counts: { done: number; failed: number; notStarted: number };
  cases: PrelabelCaseRecord[];
  /** Files an earlier run wrote here, unchanged, that this run did not write again. */
  earlierFiles: string[];
  /** Every file this record vouches for as this tool's, with its size and SHA-256 when written. */
  files: FileDigest[];
  /** Runs with the margin option (#135): what each case's `margin` is. Absent without it. */
  margins?: { description: string };
}

/** What a case's entry is built from. */
export interface CaseEntry {
  case: PrelabelCase;
  status: CaseStatus;
  reason?: string;
  ms?: number;
  stats?: readonly LabelStat[];
  leftOut?: readonly LeftOut[];
  /** Voxels of the image that had no value (NaN) and were filled as background (#218). */
  noValueVoxels?: number;
  /** The size and SHA-256 of the two files written (done cases). */
  written?: { mask: FileDigest; labels: FileDigest };
  /** With the margin option (done cases). */
  margin?: CaseMargin;
}

export interface PrelabelRecordInput {
  appVersion: string;
  model: { name: string; version: string; sha256: string };
  mapping: { rows: readonly MappingRow[]; list: LabelList; modelLabels: Readonly<Record<number, string>> } | null;
  startedAt: string;
  endedAt: string | null;
  cancelled: boolean;
  entries: readonly CaseEntry[];
  /** Files of an earlier run still in the folder and not written again. */
  earlierFiles?: readonly FileDigest[];
  /** The run worked out the margin between the top two class scores (#135). */
  margins?: boolean;
}

/** The mapping by name and value: each list label with the model labels that fill it. */
function mappingRecord(m: NonNullable<PrelabelRecordInput['mapping']>): PrelabelMappingRecord[] {
  const names = new Map(m.list.schema.labels.map((l) => [l.value, l.name]));
  return m.rows
    .filter((r) => names.has(r.to))
    .map((r) => ({
      label: { value: r.to, name: names.get(r.to)! },
      from: r.from.map((v) => ({ value: v, name: m.modelLabels[v]?.trim() || `Label ${v}` })),
    }));
}

/** Seconds, to a tenth. */
const seconds = (ms: number) => Math.round(ms / 100) / 10;

export function buildPrelabelRecord(input: PrelabelRecordInput): PrelabelRecord {
  const cases = input.entries.map((e): PrelabelCaseRecord => {
    const rec: PrelabelCaseRecord = { image: e.case.imageName, status: e.status };
    if (e.status === 'done') {
      rec.mask = e.case.maskName;
      rec.labelsFile = e.case.labelsName;
    }
    if (e.status === 'failed') rec.reason = e.reason?.trim() || 'Failed for a reason that was not recorded.';
    if (e.ms !== undefined && e.status !== 'not started') rec.seconds = seconds(e.ms);
    if (e.status === 'done' && e.stats) {
      rec.labels = e.stats.map((s) => ({ value: s.index, name: s.label, voxels: s.voxels, volumeMl: s.ml }));
    }
    if (e.status === 'done' && e.noValueVoxels) rec.noValueVoxels = e.noValueVoxels;
    if (e.status === 'done' && input.mapping) rec.leftOut = (e.leftOut ?? []).map((l) => ({ value: l.value, name: l.name, voxels: l.voxels }));
    if (e.status === 'done' && input.margins) rec.margin = marginRecord(e.margin);
    return rec;
  });
  const count = (s: CaseStatus) => cases.filter((c) => c.status === s).length;
  return {
    schema: PRELABEL_SCHEMA,
    app: { name: 'TAMIAS', version: input.appVersion },
    statement: STATEMENT,
    model: { name: input.model.name, version: input.model.version, sha256: input.model.sha256 },
    labelList: input.mapping ? { id: input.mapping.list.id, name: input.mapping.list.schema.name } : null,
    mapping: input.mapping ? mappingRecord(input.mapping) : null,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    cancelled: input.cancelled,
    counts: { done: count('done'), failed: count('failed'), notStarted: count('not started') },
    cases,
    earlierFiles: (input.earlierFiles ?? []).map((f) => String(f.name)),
    files: [
      ...input.entries.flatMap((e) => (e.status === 'done' && e.written ? [e.written.mask, e.written.labels] : [])),
      ...(input.earlierFiles ?? []),
    ].map((f) => ({ name: String(f.name), sha256: String(f.sha256), bytes: Number(f.bytes) })),
    ...(input.margins ? { margins: { description: MARGIN_DESCRIPTION } } : {}),
  };
}

/** Rounded to six decimals: the record is for reading and sorting, not for the last float bit. */
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** A case's margin, copied field by field. */
function marginRecord(m: CaseMargin | undefined): CaseMargin {
  if (!m) return { available: false, reason: 'The run gave no class scores.' };
  if (!m.available) return { available: false, reason: String(m.reason) };
  return {
    available: true,
    mean: m.mean === null ? null : r6(m.mean),
    voxels: Number(m.voxels),
    labels: m.labels.map((l) => ({ value: Number(l.value), name: String(l.name), mean: r6(l.mean), voxels: Number(l.voxels) })),
    leastSureSlice: m.leastSureSlice === null ? null : Number(m.leastSureSlice),
    slices: m.slices ? m.slices.map((s) => ({ slice: Number(s.slice), mean: r6(s.mean), voxels: Number(s.voxels) })) : null,
  };
}

export function prelabelJson(r: PrelabelRecord): string {
  return `${JSON.stringify(r, null, 2)}\n`;
}
