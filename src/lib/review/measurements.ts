/**
 * The measurements list of Review › Radiology › Details and its downloads
 * (tests/measurements.test.ts). Pure: the component reads the viewer bridge
 * and hands the rows here.
 *
 * Privacy: an entry holds the tool, the label the reader typed and the value
 * text the viewer shows, nothing else. The viewer's own measurement objects
 * carry study, series and image identifiers; they are never read here, and
 * the viewer's id of a mark is used only as a row key and never written out.
 */

/** A row of `ohifBridge.listMeasurements()`. */
export interface BridgeMeasurement {
  uid: string;
  toolName: string;
  label: string;
  text: string;
}

export interface MeasurementEntry {
  /** Row key for rendering. Not part of any download. */
  key: string;
  /** The viewer's tool name, as given. */
  tool: string;
  /** The label typed in the viewer, or ''. */
  label: string;
  /**
   * The value text as the viewer wrote it (it is not parsed: its format can
   * change between viewer versions), or null when the viewer gave no text.
   */
  value: string | null;
}

/** Text that is no text: empty, or an object or missing value turned into a string. */
function unreadable(text: string): boolean {
  const t = text.trim();
  return t === '' || t === 'undefined' || t === 'null' || /^\[object \w+\]$/.test(t);
}

/** Bridge rows as list entries, in the viewer's order. Only the four known fields are read. */
export function toEntries(rows: readonly BridgeMeasurement[]): MeasurementEntry[] {
  return rows.map((r, i) => {
    const text = typeof r.text === 'string' ? r.text : '';
    return {
      key: r.uid ? `${r.uid}` : `row-${i}`,
      tool: `${r.toolName ?? ''}`,
      label: `${r.label ?? ''}`.trim(),
      value: unreadable(text) ? null : text,
    };
  });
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

/**
 * UTF-8 byte-order mark: with it, spreadsheet programs read the CSV as UTF-8.
 * Written here until `downloadText` takes a `bom` option (chart kit, #126);
 * then the caller passes `{ bom: true }` and this goes.
 */
export const CSV_BOM = '﻿';

/** The measurements as a JSON document: the entries in order, and the app version. */
export function measurementsJson(entries: readonly MeasurementEntry[], appVersion: string): string {
  return JSON.stringify(
    {
      schema: 'tamias.measurements.v1',
      appVersion,
      count: entries.length,
      measurements: entries.map((e, i) => ({ number: i + 1, tool: e.tool, label: e.label, value: e.value })),
    },
    null,
    2
  );
}

/** A signed number with an optional short unit ("-120 HU"): data, not a formula. */
const SIGNED_READING = /^[+-]\d[\d.,]*\s?[\p{L}°%²³µ/]{0,8}$/u;

/**
 * One CSV cell. Text that a spreadsheet program would run as a formula
 * (it starts with =, +, -, @, a tab or a return) gets a leading apostrophe.
 */
function csvCell(value: string | number | null): string {
  if (value === null) return '';
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s) && !SIGNED_READING.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** The measurements as CSV (no byte-order mark; see {@link CSV_BOM}). */
export function measurementsCsv(entries: readonly MeasurementEntry[], appVersion: string): string {
  const lines = [
    ['number', 'tool', 'label', 'value', 'app_version'].join(','),
    ...entries.map((e, i) => [i + 1, e.tool, e.label, e.value, appVersion].map(csvCell).join(',')),
  ];
  return `${lines.join('\n')}\n`;
}

/** Tab-separated rows for the clipboard, as the table shows them. */
export function measurementsTsv(entries: readonly MeasurementEntry[]): string {
  const cell = (s: string | null) => (s ?? '').replace(/[\t\r\n]+/g, ' ').trim();
  return [
    ['Tool', 'Label', 'Value'].join('\t'),
    ...entries.map((e) => [toolName(e.tool), cell(e.label), cell(e.value)].join('\t')),
  ].join('\n');
}
