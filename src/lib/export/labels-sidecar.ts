/**
 * The labels file (`tamias.labels.v1`): a small JSON file saved next to an
 * exported mask that says what each label value means and how large it is.
 * A NIfTI mask holds numbers only; this file names them.
 *
 * It holds, per label: value, name, colour, coded concepts (when a label
 * list gives them), voxel count, volume in mL, first slice, last slice and
 * slice count, and origin (manual, semi-automatic or automatic, with the
 * name and version of the tool). For the grid: size, spacing, the volume of
 * one voxel and the direction of the slice axis. And the app version.
 *
 * It holds nothing about the patient or the study: no names, ids, UIDs,
 * dates, file names or positions. {@link buildLabelsSidecar} copies the
 * listed fields one by one, so nothing else a caller holds can get in, and
 * `tests/export-labels-sidecar.test.ts` fails if a DICOM patient attribute
 * name ever appears in the output.
 *
 * The shape is documented in docs/EVALUATION.md ("Labels file").
 * {@link parseLabelsSidecar} is the strict reader for it.
 *
 * Pure: no OHIF or DOM access.
 */
import type { SegmentLabelRef } from '../labels/dicom';
import type { LabelList } from '../labels/lists';
import { findLabel, type CodedConcept, type LabelSchema, type SchemaLabel } from '../labels/schema';
import type { Vec3 } from '../ohif/geometry';
import type { SegmentOrigin } from '../ohif/seg-provenance';
import { voxelVolumeMm3, type LabelGrid, type LabelStat } from './stats';

export const LABELS_SIDECAR_SCHEMA = 'tamias.labels.v1';
const SCHEMA_VERSION = 1;
const STATEMENT = 'Research use only; not for clinical decisions.';

/** A coded concept: coding scheme (SCT, DCM, NCIt), code value and meaning. */
export interface SidecarCode {
  scheme: string;
  value: string;
  meaning: string;
}

const CODE_KEYS = ['category', 'type', 'typeModifier', 'anatomicRegion'] as const;
/** The coded concepts of a label, as its label list gives them (DICOM Segmented Property and Anatomic Region). */
export type SidecarCodes = Partial<Record<(typeof CODE_KEYS)[number], SidecarCode>>;

export type SidecarOrigin = 'manual' | 'semi-automatic' | 'automatic';

export interface SidecarLabel {
  /** The value this label has in the mask. */
  value: number;
  name: string;
  /** Display colour, #rrggbb; null when no label list or model gives one. */
  color: string | null;
  /** Only when a label list gives codes for this label. */
  codes?: SidecarCodes;
  voxels: number;
  /** Voxels times `grid.voxelVolumeMm3`, in millilitres; null when the spacing is not known. */
  volumeMl: number | null;
  /** First and last slice the label is on, numbered from 1 as the viewer does; null for an empty label. */
  firstSlice: number | null;
  lastSlice: number | null;
  /** Slices the label is on; fewer than last − first + 1 when slices in between are empty. */
  sliceCount: number;
  /**
   * manual: drawn by a person. automatic: a model's output, unchanged.
   * semi-automatic: made with a tool a person steered, or a model's output
   * a person changed afterwards.
   */
  origin: SidecarOrigin;
  /** The model or tool, unless the label is manual. */
  algorithm?: { name: string; version: string };
}

export interface LabelsSidecar {
  schema: typeof LABELS_SIDECAR_SCHEMA;
  schemaVersion: typeof SCHEMA_VERSION;
  app: { name: 'TAMIAS'; version: string };
  statement: typeof STATEMENT;
  grid: {
    /** Columns, rows and slices of the series the labels were made on. */
    size: Vec3;
    /** Column step, row step and slice step in mm; null when not known (one slice, or unevenly spaced slices). */
    spacingMm: Vec3 | null;
    voxelVolumeMm3: number | null;
    /** Patient direction (LPS unit vector) in which slice numbers grow; null when the grid has none. */
    sliceDirection: Vec3 | null;
  };
  labels: SidecarLabel[];
}

/** Colour and codes of a label, from a label list or a model. */
export interface LabelDetail {
  color?: string;
  codes?: SidecarCodes;
}

export interface LabelsSidecarInput {
  appVersion: string;
  grid: LabelGrid;
  stats: readonly LabelStat[];
  /** By label value; a label without an entry counts as manual (the viewer's own brush). */
  origins: ReadonlyMap<number, SegmentOrigin>;
  /** By label value. */
  details?: ReadonlyMap<number, LabelDetail>;
}

const code = (c: CodedConcept): SidecarCode => ({ scheme: c.scheme, value: c.value, meaning: c.meaning });

function codesOf(l: SchemaLabel): SidecarCodes | undefined {
  const out: SidecarCodes = {};
  for (const k of CODE_KEYS) if (l[k]) out[k] = code(l[k]);
  return Object.keys(out).length ? out : undefined;
}

/**
 * Colour and codes for each segment: from the list and value it was made
 * from (`refs`, so a label renamed since keeps its codes), else by name or
 * synonym in the active list (`schema`), else the colour a model declares
 * (`colors`). The same order the DICOM-SEG export uses.
 */
export function labelDetails(
  segments: readonly { index: number; label: string }[],
  opts: {
    schema: LabelSchema | null;
    lists?: readonly LabelList[];
    refs?: ReadonlyMap<number, SegmentLabelRef>;
    colors?: Readonly<Record<number, string>>;
  }
): Map<number, LabelDetail> {
  const out = new Map<number, LabelDetail>();
  for (const seg of segments) {
    const ref = opts.refs?.get(seg.index);
    const listed =
      (ref && opts.lists?.find((l) => l.id === ref.labelListId)?.schema.labels.find((l) => l.value === ref.labelValue)) ||
      (opts.schema ? findLabel(opts.schema, seg.label)?.label : undefined);
    if (listed) {
      const codes = codesOf(listed);
      out.set(seg.index, { color: listed.color, ...(codes ? { codes } : {}) });
    } else if (opts.colors?.[seg.index]) {
      out.set(seg.index, { color: opts.colors[seg.index]! });
    }
  }
  return out;
}

const ORIGIN: Record<SegmentOrigin['type'], SidecarOrigin> = { MANUAL: 'manual', SEMIAUTOMATIC: 'semi-automatic', AUTOMATIC: 'automatic' };
const HEX = /^#[0-9a-f]{6}$/i;

/** The labels file for one segmentation. Only the fields named here are copied from the input. */
export function buildLabelsSidecar(input: LabelsSidecarInput): LabelsSidecar {
  const { grid } = input;
  const d = grid.direction;
  const sliceDirection = d && d.length === 9 && d.slice(6).every((v) => Number.isFinite(v)) ? ([d[6]!, d[7]!, d[8]!] as Vec3) : null;
  const voxMm3 = voxelVolumeMm3(grid);
  return {
    schema: LABELS_SIDECAR_SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    app: { name: 'TAMIAS', version: input.appVersion },
    statement: STATEMENT,
    grid: {
      size: [grid.dims[0], grid.dims[1], grid.dims[2]],
      spacingMm: voxMm3 !== null && grid.spacing ? [grid.spacing[0], grid.spacing[1], grid.spacing[2]] : null,
      voxelVolumeMm3: voxMm3 === null ? null : Number(voxMm3.toPrecision(12)),
      sliceDirection,
    },
    labels: input.stats.map((s) => {
      const origin = input.origins.get(s.index);
      const detail = input.details?.get(s.index);
      const codes: SidecarCodes = {};
      for (const k of CODE_KEYS) if (detail?.codes?.[k]) codes[k] = code(detail.codes[k]);
      return {
        value: s.index,
        name: s.label,
        color: detail?.color && HEX.test(detail.color) ? detail.color.toLowerCase() : null,
        ...(Object.keys(codes).length ? { codes } : {}),
        voxels: s.voxels,
        volumeMl: voxMm3 === null ? null : s.ml,
        firstSlice: s.firstSlice === null ? null : s.firstSlice + 1,
        lastSlice: s.lastSlice === null ? null : s.lastSlice + 1,
        sliceCount: s.sliceCount,
        origin: ORIGIN[origin?.type ?? 'MANUAL'],
        ...(origin && origin.type !== 'MANUAL' && origin.algorithm
          ? { algorithm: { name: origin.algorithm.name, version: origin.algorithm.version } }
          : {}),
      };
    }),
  };
}

export function labelsSidecarJson(file: LabelsSidecar): string {
  return `${JSON.stringify(file, null, 2)}\n`;
}

/** The labels file's name beside a mask: `<mask>_seg.nii.gz` gives `<mask>_seg.labels.json`. */
export function labelsFileName(maskName: string): string {
  return `${maskName.replace(/\.(nii\.gz|nii|nrrd|dcm)$/i, '')}.labels.json`;
}

/* --------------------------------- reader -------------------------------- */

class LabelsSidecarError extends Error {
  constructor(message: string) {
    super(`Labels file: ${message}`);
    this.name = 'LabelsSidecarError';
  }
}

type Obj = Record<string, unknown>;

function object(v: unknown, where: string, keys: readonly string[]): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new LabelsSidecarError(`${where} must be an object`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) throw new LabelsSidecarError(`${where} has an unknown key "${k}"`);
  return v as Obj;
}

function text(v: unknown, where: string): string {
  if (typeof v !== 'string' || !v.trim()) throw new LabelsSidecarError(`${where} must be text`);
  return v;
}

function count(v: unknown, where: string, min = 0): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new LabelsSidecarError(`${where} must be a whole number of at least ${min}`);
  return v;
}

function triple(v: unknown, where: string, ok: (x: number) => boolean): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x) && ok(x))) {
    throw new LabelsSidecarError(`${where} must be three valid numbers`);
  }
  return [v[0], v[1], v[2]];
}

/**
 * Read a labels file strictly: every key must be one the schema defines and
 * every value of the right kind. Throws with the place of the first problem.
 * This is the file's schema in code; features that read the file use it.
 */
export function parseLabelsSidecar(raw: unknown): LabelsSidecar {
  const f = object(raw, 'the file', ['schema', 'schemaVersion', 'app', 'statement', 'grid', 'labels']);
  if (f.schema !== LABELS_SIDECAR_SCHEMA) throw new LabelsSidecarError(`schema must be "${LABELS_SIDECAR_SCHEMA}"`);
  if (f.schemaVersion !== SCHEMA_VERSION) throw new LabelsSidecarError(`schemaVersion ${String(f.schemaVersion)} is not supported (this reader knows ${SCHEMA_VERSION})`);
  const app = object(f.app, 'app', ['name', 'version']);
  if (app.name !== 'TAMIAS') throw new LabelsSidecarError('app.name must be "TAMIAS"');
  if (f.statement !== STATEMENT) throw new LabelsSidecarError('statement is not the research-use statement');

  const g = object(f.grid, 'grid', ['size', 'spacingMm', 'voxelVolumeMm3', 'sliceDirection']);
  const size = triple(g.size, 'grid.size', (x) => Number.isInteger(x) && x >= 1);
  const spacingMm = g.spacingMm === null ? null : triple(g.spacingMm, 'grid.spacingMm', (x) => x > 0);
  const voxMm3 = g.voxelVolumeMm3;
  if (voxMm3 !== null && !(typeof voxMm3 === 'number' && Number.isFinite(voxMm3) && voxMm3 > 0)) {
    throw new LabelsSidecarError('grid.voxelVolumeMm3 must be a positive number or null');
  }
  if ((voxMm3 === null) !== (spacingMm === null)) throw new LabelsSidecarError('grid.voxelVolumeMm3 and grid.spacingMm must both be known or both be null');
  const sliceDirection = g.sliceDirection === null ? null : triple(g.sliceDirection, 'grid.sliceDirection', (x) => Math.abs(x) <= 1 + 1e-6);

  if (!Array.isArray(f.labels)) throw new LabelsSidecarError('labels must be a list');
  const seen = new Set<number>();
  const labels = f.labels.map((rawLabel, i): SidecarLabel => {
    const at = `labels[${i}]`;
    const l = object(rawLabel, at, ['value', 'name', 'color', 'codes', 'voxels', 'volumeMl', 'firstSlice', 'lastSlice', 'sliceCount', 'origin', 'algorithm']);
    const value = count(l.value, `${at}.value`, 1);
    if (seen.has(value)) throw new LabelsSidecarError(`${at}.value ${value} is listed twice`);
    seen.add(value);
    if (l.color !== null && !(typeof l.color === 'string' && HEX.test(l.color))) throw new LabelsSidecarError(`${at}.color must be #rrggbb or null`);
    const voxels = count(l.voxels, `${at}.voxels`);
    if (l.volumeMl !== null && !(typeof l.volumeMl === 'number' && Number.isFinite(l.volumeMl) && l.volumeMl >= 0)) {
      throw new LabelsSidecarError(`${at}.volumeMl must be a number of at least 0, or null`);
    }
    if ((l.volumeMl === null) !== (voxMm3 === null)) throw new LabelsSidecarError(`${at}.volumeMl must be null exactly when the spacing is not known`);
    const sliceCount = count(l.sliceCount, `${at}.sliceCount`);
    let firstSlice: number | null = null;
    let lastSlice: number | null = null;
    if (voxels === 0) {
      if (l.firstSlice !== null || l.lastSlice !== null || sliceCount !== 0) throw new LabelsSidecarError(`${at}.firstSlice and lastSlice must be null for an empty label`);
    } else {
      firstSlice = count(l.firstSlice, `${at}.firstSlice`, 1);
      lastSlice = count(l.lastSlice, `${at}.lastSlice`, firstSlice);
      if (lastSlice > size[2]) throw new LabelsSidecarError(`${at}.lastSlice ${lastSlice} is beyond the ${size[2]} slices of the grid`);
      if (sliceCount < 1 || sliceCount > lastSlice - firstSlice + 1) throw new LabelsSidecarError(`${at}.sliceCount does not fit its slice range`);
    }
    if (l.origin !== 'manual' && l.origin !== 'semi-automatic' && l.origin !== 'automatic') {
      throw new LabelsSidecarError(`${at}.origin must be manual, semi-automatic or automatic`);
    }
    let codes: SidecarCodes | undefined;
    if (l.codes !== undefined) {
      const c = object(l.codes, `${at}.codes`, CODE_KEYS);
      codes = {};
      for (const k of CODE_KEYS) {
        if (c[k] === undefined) continue;
        const one = object(c[k], `${at}.codes.${k}`, ['scheme', 'value', 'meaning']);
        codes[k] = { scheme: text(one.scheme, `${at}.codes.${k}.scheme`), value: text(one.value, `${at}.codes.${k}.value`), meaning: text(one.meaning, `${at}.codes.${k}.meaning`) };
      }
    }
    let algorithm: SidecarLabel['algorithm'];
    if (l.algorithm !== undefined) {
      const a = object(l.algorithm, `${at}.algorithm`, ['name', 'version']);
      if (typeof a.name !== 'string' || typeof a.version !== 'string') throw new LabelsSidecarError(`${at}.algorithm needs a name and a version`);
      algorithm = { name: a.name, version: a.version };
    }
    return {
      value,
      name: text(l.name, `${at}.name`),
      color: l.color,
      ...(codes ? { codes } : {}),
      voxels,
      volumeMl: l.volumeMl,
      firstSlice,
      lastSlice,
      sliceCount,
      origin: l.origin,
      ...(algorithm ? { algorithm } : {}),
    };
  });

  return {
    schema: LABELS_SIDECAR_SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    app: { name: 'TAMIAS', version: text(app.version, 'app.version') },
    statement: STATEMENT,
    grid: { size, spacingMm, voxelVolumeMm3: voxMm3, sliceDirection },
    labels,
  };
}
