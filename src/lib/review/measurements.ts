/**
 * The measurements list of Review › Radiology › Details and its downloads
 * (tests/measurements.test.ts). Pure: the component reads the viewer bridge
 * and hands the rows here.
 *
 * Privacy: an entry holds the tool, the label the reader typed, the value
 * text and numbers the viewer shows, and the plane and slice number the
 * reader sees, nothing else. The viewer's own measurement objects
 * carry study, series and image identifiers; they are never read here, and
 * the viewer's id of a mark is used only as a row key and never written out.
 */

import type { MeasurementSummary } from '../ohif/bridge';
import { cell as tsvCell } from '../export/stats';
import { CSV_TYPE, csvNumber, csvText } from '../plots/export';
import { downloadText } from '../ui/download';

/** A row of `ohifBridge.listMeasurements()`. */
export type BridgeMeasurement = MeasurementSummary;

export type MeasurementPlane = 'axial' | 'coronal' | 'sagittal' | 'oblique';

/** A number behind the value text, with its unit ("mm", "mm²", "HU"; '' when the viewer gives none). */
export interface MeasurementNumber {
  name: string;
  value: number;
  unit: string;
}

export interface MeasurementEntry {
  /** Row key for rendering. Not part of any download. */
  key: string;
  /** The viewer's tool name, as given. */
  tool: string;
  /** The label typed in the viewer, or ''. */
  label: string;
  /**
   * The value text as the viewer shows it (the bridge tidies long decimals;
   * it is not parsed here), or null when the viewer has no value for the mark yet.
   */
  value: string | null;
  /** The plane the mark is on, or null when the bridge cannot place it. */
  plane: MeasurementPlane | null;
  /**
   * The slice number the viewer's overlay shows the reader ("41" of "(41/154)"),
   * and how many slices it counts; null when the bridge gives no reader number.
   * Never the bridge's own index: one numbering only.
   */
  slice: number | null;
  sliceCount: number | null;
  /** The numbers behind the text, in the viewer's order. */
  values: MeasurementNumber[];
}

/** Text that is no text: empty, or an object or missing value turned into a string. */
function unreadable(text: string): boolean {
  const t = text.trim();
  return t === '' || t === 'undefined' || t === 'null' || /^\[object \w+\]$/.test(t);
}

const PLANES: readonly MeasurementPlane[] = ['axial', 'coronal', 'sagittal', 'oblique'];
/** The names the bridge gives numbers, in the order the CSV lists them. */
const NUMBER_NAMES = ['Length', 'Width', 'Area', 'Mean', 'SD', 'Max', 'Angle'] as const;

/**
 * Units the viewer writes (OHIF 3.13's cornerstone tools): lengths, areas and
 * volumes in mm, cm, px or voxels; pixel values by modality (HU for CT; for PET
 * raw, SUV, unitless or the DICOM Units term); ultrasound region units; degrees.
 * A length, area or volume unit may carry the viewer's calibration note after a
 * space ("mm Proj"). Anything else is dropped, so free text never rides along.
 */
const UNITS = new Set([
  'mm', 'mm²', 'mm³', 'cm', 'cm²', 'cm³', 'mL', 'ml', 'px', 'px²', 'voxels',
  'HU', 'SUV', 'raw', 'unitless', '%', '°', 'deg', 'degrees',
  'percent', 'dB', 'seconds', 'hertz', 'dB/seconds', 'cm/sec', 'cm²/s', 'mV',
  // DICOM Units (0054,1001) defined terms, as PET series carry them.
  'CNTS', 'NONE', 'CM2', 'CM2ML', 'PCNT', 'CPS', 'BQML', 'MGMINML', 'UMOLMINML', 'MLMING', 'MLG', '1CM',
  'UMOLML', 'PROPCNTS', 'PROPCPS', 'MLMINML', 'MLML', 'GML', 'STDDEV',
]);
const CALIBRATION_NOTES = new Set(['Proj', 'ERMF', 'User', 'Error', 'Calibrated', 'Unknown', 'US Region', 'ECG Region']);

function knownUnit(unit: unknown): string {
  if (typeof unit !== 'string') return '';
  if (UNITS.has(unit)) return unit;
  const space = unit.indexOf(' ');
  return space > 0 && UNITS.has(unit.slice(0, space)) && CALIBRATION_NOTES.has(unit.slice(space + 1)) ? unit : '';
}

/** Tools that never show a value: an arrow, and the probe in this viewer. */
const NO_VALUE_TOOLS = new Set(['ArrowAnnotate', 'Probe']);

/** What a row with no value says: "No value" for a tool that has none, "Not read" while the viewer works one out. */
export function missingValue(tool: string): 'No value' | 'Not read' {
  return NO_VALUE_TOOLS.has(tool) ? 'No value' : 'Not read';
}

function readerSlice(r: BridgeMeasurement): { slice: number; sliceCount: number } | null {
  const n = r.readerSlice;
  if (!n) return null;
  const { position, count } = n;
  if (!Number.isInteger(position) || !Number.isInteger(count) || position < 1 || position > count) return null;
  return { slice: position, sliceCount: count };
}

function numbers(r: BridgeMeasurement): MeasurementNumber[] {
  return (Array.isArray(r.values) ? r.values : []).flatMap((v) => {
    if (!v || !(NUMBER_NAMES as readonly string[]).includes(v.name)) return [];
    if (typeof v.value !== 'number' || !Number.isFinite(v.value)) return [];
    return [{ name: v.name, value: v.value, unit: knownUnit(v.unit) }];
  });
}

/**
 * Bridge rows as list entries, in the viewer's order. Only the known fields
 * are read; the viewer's second line (series and image text, which on a
 * NIfTI holds the file name) and the image's Instance Number are left out.
 */
export function toEntries(rows: readonly BridgeMeasurement[]): MeasurementEntry[] {
  return rows.map((r, i) => {
    const text = typeof r.text === 'string' ? r.text : '';
    const plane = PLANES.includes(r.plane as MeasurementPlane) ? (r.plane as MeasurementPlane) : null;
    const where = plane && plane !== 'oblique' ? readerSlice(r) : null;
    return {
      key: r.uid ? `${r.uid}` : `row-${i}`,
      tool: `${r.toolName ?? ''}`,
      label: `${r.label ?? ''}`.trim(),
      value: unreadable(text) ? null : text,
      plane,
      slice: where?.slice ?? null,
      sliceCount: where?.sliceCount ?? null,
      values: numbers(r),
    };
  });
}

/** Where the mark is, for the list: "Axial 41", "Oblique", or '' when the bridge cannot say. */
export function measurementPlace(e: Pick<MeasurementEntry, 'plane' | 'slice'>): string {
  if (!e.plane) return '';
  const name = e.plane[0]!.toUpperCase() + e.plane.slice(1);
  return e.slice === null ? name : `${name} ${e.slice}`;
}

const TOOL_NAMES: Record<string, string> = {
  Length: 'Length',
  Bidirectional: 'Bidirectional',
  EllipticalROI: 'Ellipse',
  RectangleROI: 'Rectangle',
  CircleROI: 'Circle',
  ArrowAnnotate: 'Annotation',
  Probe: 'Probe',
  Angle: 'Angle',
  CobbAngle: 'Cobb angle',
  PlanarFreehandROI: 'Freehand',
  SplineROI: 'Spline',
  LivewireContour: 'Livewire',
};

/** The name the viewer's toolbar gives a tool ("EllipticalROI" reads "Ellipse"). */
export function toolName(tool: string): string {
  if (Object.hasOwn(TOOL_NAMES, tool)) return TOOL_NAMES[tool]!;
  const words = tool
    .replace(/ROI$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .trim()
    .toLowerCase();
  return words ? words[0]!.toUpperCase() + words.slice(1) : 'Unknown tool';
}

/** The disclosure row: "Measurements: 4". */
export function measurementsTitle(count: number): string {
  return `Measurements: ${count}`;
}

/** Download names: fixed, so a file name never carries a study or patient name. */
export const MEASUREMENT_FILES = { json: 'measurements.json', csv: 'measurements.csv' } as const;

/** The measurements as a JSON document: the entries in order, and the app version. */
export function measurementsJson(entries: readonly MeasurementEntry[], appVersion: string): string {
  return JSON.stringify(
    {
      schema: 'tamias.measurements.v1',
      appVersion,
      count: entries.length,
      measurements: entries.map((e, i) => ({
        number: i + 1,
        tool: e.tool,
        label: e.label,
        value: e.value,
        values: e.values.map(({ name, value, unit }) => ({ name, value, unit })),
        plane: e.plane,
        slice: e.slice,
        sliceCount: e.sliceCount,
      })),
    },
    null,
    2
  );
}

/** One CSV cell, as the chart downloads write it: text that would run as a formula gets an apostrophe. */
function csvCell(value: string | number | null): string {
  if (value === null) return '';
  return typeof value === 'number' ? csvNumber(value) : csvText(value);
}

/**
 * The measurements as CSV (the byte-order mark is added when saved, see
 * {@link saveMeasurementsCsv}). After value, plane and slice come a number and
 * a unit column for each kind of number any mark has ("length", "length_unit"),
 * so one length measurement adds two columns, not twelve.
 */
export function measurementsCsv(entries: readonly MeasurementEntry[], appVersion: string): string {
  const kinds = NUMBER_NAMES.filter((n) => entries.some((e) => e.values.some((v) => v.name === n)));
  const header = ['number', 'tool', 'label', 'value', 'plane', 'slice', 'slice_count'];
  for (const k of kinds) header.push(k.toLowerCase(), `${k.toLowerCase()}_unit`);
  header.push('app_version');
  const lines = [
    header.join(','),
    ...entries.map((e, i) => {
      const cells: Array<string | number | null> = [i + 1, e.tool, e.label, e.value, e.plane, e.slice, e.sliceCount];
      for (const k of kinds) {
        const v = e.values.find((x) => x.name === k);
        cells.push(v ? v.value : null, v ? v.unit : null);
      }
      cells.push(appVersion);
      return cells.map(csvCell).join(',');
    }),
  ];
  return `${lines.join('\n')}\n`;
}

/** Tab-separated rows for the clipboard, as the table shows them; a cell that would run as a formula gets an apostrophe. */
export function measurementsTsv(entries: readonly MeasurementEntry[]): string {
  return [
    ['Tool', 'Label', 'Slice', 'Value'].join('\t'),
    ...entries.map((e) => [toolName(e.tool), tsvCell(e.label), measurementPlace(e), tsvCell(e.value ?? '')].join('\t')),
  ].join('\n');
}

/** Save the JSON download (no byte-order mark: other programs parse it). */
export function saveMeasurementsJson(entries: readonly MeasurementEntry[], appVersion: string): void {
  downloadText(MEASUREMENT_FILES.json, measurementsJson(entries, appVersion), 'application/json');
}

/** Save the CSV download, with a byte-order mark so spreadsheet programs read it as UTF-8. */
export function saveMeasurementsCsv(entries: readonly MeasurementEntry[], appVersion: string): void {
  downloadText(MEASUREMENT_FILES.csv, measurementsCsv(entries, appVersion), CSV_TYPE, { bom: true });
}
