/**
 * The labels file (`tamias.labels.v1`): a small JSON file saved next to an
 * exported mask that says what each label value means and how large it is.
 * A NIfTI mask holds numbers only; this file names them.
 *
 * It holds, per label: value, name, colour, coded concepts (when a label
 * list gives them), voxel count, volume in mL, first slice, last slice and
 * slice count (along the viewer's stack, and along the third axis of the
 * NIfTI mask, which can run the other way), and origin (manual,
 * semi-automatic, automatic or not recorded, with the name and version of
 * the tool). For the grid: size, spacing, the volume of one voxel and the
 * direction of the slice axis; the size of the mask. And the app version.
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

export type SidecarOrigin = 'manual' | 'semi-automatic' | 'automatic' | 'not-recorded';

/** Where a label is along the third axis of the NIfTI mask array, numbered from 1; null for an empty label. */
export interface SidecarMaskSlices {
  firstSlice: number | null;
  lastSlice: number | null;
  sliceCount: number;
}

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
  /** First and last slice the label is on, numbered from 1 along the viewer's stack; null for an empty label. */
  firstSlice: number | null;
  lastSlice: number | null;
  /** Slices the label is on; fewer than last − first + 1 when slices in between are empty. */
  sliceCount: number;
  /** The same along the third axis of the NIfTI mask saved beside the file (its own voxel order). */
  mask: SidecarMaskSlices;
  /**
   * manual: recorded as drawn by a person. automatic: a model's output,
   * unchanged. semi-automatic: made with a tool a person steered, or a
   * model's output a person changed afterwards. not-recorded: TAMIAS has no
   * record (the viewer's own brush or tools, or a segmentation opened from a file).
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
  /** The NIfTI mask saved beside the file: columns, rows and slices of its array (the source file's grid for a NIfTI source). */
  mask: { size: Vec3 };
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
  /**
   * The same labels counted on the mask a NIfTI export writes (`maskForExport`):
   * its size and its rows. Leave out only when the mask is the viewer grid
   * itself (a DICOM or IDC series).
   */
  mask?: { dims: Vec3; stats: readonly LabelStat[] };
  /** By label value; a label without an entry is "not-recorded" (the viewer's own brush, or a file that was opened). */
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
const ORIGINS: readonly SidecarOrigin[] = ['manual', 'semi-automatic', 'automatic', 'not-recorded'];
const HEX = /^#[0-9a-f]{6}$/i;

const slicesOf = (s: Pick<LabelStat, 'firstSlice' | 'lastSlice' | 'sliceCount'> | undefined): SidecarMaskSlices =>
  s && s.firstSlice !== null && s.lastSlice !== null
    ? { firstSlice: s.firstSlice + 1, lastSlice: s.lastSlice + 1, sliceCount: s.sliceCount }
    : { firstSlice: null, lastSlice: null, sliceCount: 0 };

/** The labels file for one segmentation. Only the fields named here are copied from the input. */
export function buildLabelsSidecar(input: LabelsSidecarInput): LabelsSidecar {
  const { grid } = input;
  const d = grid.direction;
  const sliceDirection = d && d.length === 9 && d.slice(6).every((v) => Number.isFinite(v)) ? ([d[6]!, d[7]!, d[8]!] as Vec3) : null;
  const voxMm3 = voxelVolumeMm3(grid);
  const maskDims = input.mask?.dims ?? grid.dims;
  const maskRows = input.mask ? new Map(input.mask.stats.map((m) => [m.index, m])) : null;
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
    mask: { size: [maskDims[0], maskDims[1], maskDims[2]] },
    labels: input.stats.map((s) => {
      const origin = input.origins.get(s.index);
      const detail = input.details?.get(s.index);
      const codes: SidecarCodes = {};
      for (const k of CODE_KEYS) if (detail?.codes?.[k]) codes[k] = code(detail.codes[k]);
      return {
        value: s.index,
        name: s.label.trim() || `Label ${s.index}`,
        color: detail?.color && HEX.test(detail.color) ? detail.color.toLowerCase() : null,
        ...(Object.keys(codes).length ? { codes } : {}),
        voxels: s.voxels,
        volumeMl: voxMm3 === null ? null : s.ml,
        firstSlice: s.firstSlice === null ? null : s.firstSlice + 1,
        lastSlice: s.lastSlice === null ? null : s.lastSlice + 1,
        sliceCount: s.sliceCount,
        mask: slicesOf(maskRows ? maskRows.get(s.index) : s),
        origin: origin ? ORIGIN[origin.type] : 'not-recorded',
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

/** Label maps are 8- or 16-bit: no value, and no number of labels, above this. */
const MAX_LABEL = 65535;
/** Voxels along one axis of a grid; far beyond any series. */
const MAX_AXIS = 65536;

function count(v: unknown, where: string, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new LabelsSidecarError(`${where} must be a whole number of at least ${min}`);
  if (v > max) throw new LabelsSidecarError(`${where} must be at most ${max}`);
  return v;
}

function triple(v: unknown, where: string, ok: (x: number) => boolean): Vec3 {
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x) && ok(x))) {
    throw new LabelsSidecarError(`${where} must be three valid numbers`);
  }
  return [v[0], v[1], v[2]];
}

/** Two numbers that must agree up to rounding (the builder keeps 12 significant digits). */
const agrees = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(Math.abs(a), Math.abs(b)) + 1e-9;

/**
 * First slice, last slice and slice count of one label on a grid of `slices`
 * slices: all null and 0 for an empty label, else within the grid, the count
 * fitting the range and no larger than the voxels.
 */
function sliceRange(l: Obj, at: string, voxels: number, slices: number): SidecarMaskSlices {
  const sliceCount = count(l.sliceCount, `${at}.sliceCount`);
  if (voxels === 0) {
    if (l.firstSlice !== null || l.lastSlice !== null || sliceCount !== 0) {
      throw new LabelsSidecarError(`${at}.firstSlice and lastSlice must be null, and sliceCount 0, for an empty label`);
    }
    return { firstSlice: null, lastSlice: null, sliceCount: 0 };
  }
  const firstSlice = count(l.firstSlice, `${at}.firstSlice`, 1);
  const lastSlice = count(l.lastSlice, `${at}.lastSlice`, firstSlice);
  if (lastSlice > slices) throw new LabelsSidecarError(`${at}.lastSlice ${lastSlice} is beyond the ${slices} slices of the grid`);
  if (sliceCount < 1 || sliceCount > lastSlice - firstSlice + 1) throw new LabelsSidecarError(`${at}.sliceCount does not fit its slice range`);
  if (sliceCount > voxels) throw new LabelsSidecarError(`${at}.sliceCount ${sliceCount} is more than the label's ${voxels} voxels`);
  return { firstSlice, lastSlice, sliceCount };
}

/**
 * Read a labels file strictly: every key must be one the schema defines and
 * every value of the right kind, and the numbers must agree with each other
 * (voxels within the grid, volume = voxels × voxel volume, slices within the
 * grid and no more than the voxels). Throws with the place of the first
 * problem. This is the file's schema in code; features that read the file use it.
 */
export function parseLabelsSidecar(raw: unknown): LabelsSidecar {
  const f = object(raw, 'the file', ['schema', 'schemaVersion', 'app', 'statement', 'grid', 'mask', 'labels']);
  if (f.schema !== LABELS_SIDECAR_SCHEMA) throw new LabelsSidecarError(`schema must be "${LABELS_SIDECAR_SCHEMA}"`);
  if (f.schemaVersion !== SCHEMA_VERSION) throw new LabelsSidecarError(`schemaVersion ${String(f.schemaVersion)} is not supported (this reader knows ${SCHEMA_VERSION})`);
  const app = object(f.app, 'app', ['name', 'version']);
  if (app.name !== 'TAMIAS') throw new LabelsSidecarError('app.name must be "TAMIAS"');
  if (f.statement !== STATEMENT) throw new LabelsSidecarError('statement is not the research-use statement');

  const axis = (x: number) => Number.isInteger(x) && x >= 1 && x <= MAX_AXIS;
  const g = object(f.grid, 'grid', ['size', 'spacingMm', 'voxelVolumeMm3', 'sliceDirection']);
  const size = triple(g.size, 'grid.size', axis);
  const gridVoxels = size[0] * size[1] * size[2];
  const spacingMm = g.spacingMm === null ? null : triple(g.spacingMm, 'grid.spacingMm', (x) => x > 0);
  const voxMm3 = g.voxelVolumeMm3;
  if (voxMm3 !== null && !(typeof voxMm3 === 'number' && Number.isFinite(voxMm3) && voxMm3 > 0)) {
    throw new LabelsSidecarError('grid.voxelVolumeMm3 must be a positive number or null');
  }
  if ((voxMm3 === null) !== (spacingMm === null)) throw new LabelsSidecarError('grid.voxelVolumeMm3 and grid.spacingMm must both be known or both be null');
  if (spacingMm && voxMm3 !== null) {
    // The product of the spacings for a straight grid; smaller only for a sheared one (a gantry tilt), never under half.
    const box = spacingMm[0] * spacingMm[1] * spacingMm[2];
    if (voxMm3 > box * (1 + 1e-6) || voxMm3 < box / 2) {
      throw new LabelsSidecarError(`grid.voxelVolumeMm3 ${voxMm3} does not follow from grid.spacingMm (at most ${box})`);
    }
  }
  if (g.sliceDirection === undefined) throw new LabelsSidecarError('grid.sliceDirection is missing');
  const sliceDirection = g.sliceDirection === null ? null : triple(g.sliceDirection, 'grid.sliceDirection', (x) => Math.abs(x) <= 1 + 1e-6);
  if (sliceDirection && Math.abs(Math.hypot(...sliceDirection) - 1) > 1e-3) throw new LabelsSidecarError('grid.sliceDirection must be a unit vector');

  const m = object(f.mask, 'mask', ['size']);
  const maskSize = triple(m.size, 'mask.size', axis);
  if (maskSize[0] * maskSize[1] * maskSize[2] !== gridVoxels) throw new LabelsSidecarError('mask.size must hold as many voxels as grid.size');

  if (!Array.isArray(f.labels)) throw new LabelsSidecarError('labels must be a list');
  if (f.labels.length > MAX_LABEL) throw new LabelsSidecarError(`labels must list at most ${MAX_LABEL} labels`);
  const seen = new Set<number>();
  const labels = f.labels.map((rawLabel, i): SidecarLabel => {
    const at = `labels[${i}]`;
    const l = object(rawLabel, at, ['value', 'name', 'color', 'codes', 'voxels', 'volumeMl', 'firstSlice', 'lastSlice', 'sliceCount', 'mask', 'origin', 'algorithm']);
    const value = count(l.value, `${at}.value`, 1, MAX_LABEL);
    if (seen.has(value)) throw new LabelsSidecarError(`${at}.value ${value} is listed twice`);
    seen.add(value);
    if (l.color !== null && !(typeof l.color === 'string' && HEX.test(l.color))) throw new LabelsSidecarError(`${at}.color must be #rrggbb or null`);
    const voxels = count(l.voxels, `${at}.voxels`, 0, gridVoxels);
    if (l.volumeMl !== null && !(typeof l.volumeMl === 'number' && Number.isFinite(l.volumeMl) && l.volumeMl >= 0)) {
      throw new LabelsSidecarError(`${at}.volumeMl must be a number of at least 0, or null`);
    }
    if ((l.volumeMl === null) !== (voxMm3 === null)) throw new LabelsSidecarError(`${at}.volumeMl must be null exactly when the spacing is not known`);
    if (l.volumeMl !== null && !agrees(l.volumeMl, (voxels * (voxMm3 as number)) / 1000)) {
      throw new LabelsSidecarError(`${at}.volumeMl is not voxels × grid.voxelVolumeMm3 / 1000`);
    }
    const slices = sliceRange(l, at, voxels, size[2]);
    const onMask = sliceRange(object(l.mask, `${at}.mask`, ['firstSlice', 'lastSlice', 'sliceCount']), `${at}.mask`, voxels, maskSize[2]);
    if (typeof l.origin !== 'string' || !ORIGINS.includes(l.origin as SidecarOrigin)) {
      throw new LabelsSidecarError(`${at}.origin must be ${ORIGINS.slice(0, -1).join(', ')} or ${ORIGINS[ORIGINS.length - 1]}`);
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
      ...slices,
      mask: onMask,
      origin: l.origin as SidecarOrigin,
      ...(algorithm ? { algorithm } : {}),
    };
  });

  return {
    schema: LABELS_SIDECAR_SCHEMA,
    schemaVersion: SCHEMA_VERSION,
    app: { name: 'TAMIAS', version: text(app.version, 'app.version') },
    statement: STATEMENT,
    grid: { size, spacingMm, voxelVolumeMm3: voxMm3, sliceDirection },
    mask: { size: maskSize },
    labels,
  };
}
