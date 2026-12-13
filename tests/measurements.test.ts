import { describe, expect, it } from 'vitest';
import {
  CSV_BOM,
  MEASUREMENT_FILES,
  measurementsCsv,
  measurementsJson,
  measurementsTitle,
  measurementsTsv,
  toEntries,
  toolName,
  type BridgeMeasurement,
} from '../src/lib/review/measurements';

const row = (over: Partial<BridgeMeasurement> = {}): BridgeMeasurement => ({
  uid: 'a1',
  toolName: 'Length',
  label: '',
  text: '37.9 mm',
  ...over,
});

describe('toEntries: what the viewer bridge gives, kept as it is', () => {
  it('keeps tool, label and the value text, in order', () => {
    const entries = toEntries([
      row(),
      row({ uid: 'b2', toolName: 'EllipticalROI', label: 'Lesion 1', text: 'Area: 120 mm² Mean: 41.2 HU Max: 96 HU' }),
      row({ uid: 'c3', toolName: 'Bidirectional', label: 'Node', text: 'L: 12.3 mm W: 8.1 mm' }),
    ]);
    expect(entries).toEqual([
      { key: 'a1', tool: 'Length', label: '', value: '37.9 mm' },
      { key: 'b2', tool: 'EllipticalROI', label: 'Lesion 1', value: 'Area: 120 mm² Mean: 41.2 HU Max: 96 HU' },
      { key: 'c3', tool: 'Bidirectional', label: 'Node', value: 'L: 12.3 mm W: 8.1 mm' },
    ]);
  });

  it('does not parse or reformat the value text', () => {
    for (const text of ['37.9 mm', '37,9 mm', '1.2e3 px', 'L: 3 mm  W: 2 mm', '∠ 41.5°', '0']) {
      expect(toEntries([row({ text })])[0]!.value).toBe(text);
    }
  });

  it('has no value when the viewer gave no readable text', () => {
    for (const text of ['', '   ', '[object Object]', ' [object Object] ', '[object Undefined]', 'undefined', 'null']) {
      expect(toEntries([row({ text })])[0]!.value, JSON.stringify(text)).toBeNull();
    }
  });

  it('trims the label and gives each row a key even without an id', () => {
    const entries = toEntries([row({ uid: '', label: '  Lesion  ' }), row({ uid: '' })]);
    expect(entries[0]!.label).toBe('Lesion');
    expect(new Set(entries.map((e) => e.key)).size).toBe(2);
  });
});

describe('toolName: a plain name for the viewer tool', () => {
  const cases: Array<[string, string]> = [
    ['Length', 'Length'],
    ['Bidirectional', 'Bidirectional'],
    ['EllipticalROI', 'Ellipse'],
    ['RectangleROI', 'Rectangle'],
    ['CircleROI', 'Circle'],
    ['ArrowAnnotate', 'Annotation'],
    ['Probe', 'Probe'],
    ['Angle', 'Angle'],
    ['CobbAngle', 'Cobb angle'],
    ['PlanarFreehandROI', 'Freehand'],
    ['SplineROI', 'Spline'],
    ['SomeNewTool', 'Some new tool'],
    ['', 'Unknown tool'],
  ];
  for (const [raw, plain] of cases) {
    it(`${raw || '(empty)'} reads "${plain}"`, () => {
      expect(toolName(raw)).toBe(plain);
    });
  }
});

describe('measurementsTitle', () => {
  it('counts the measurements', () => {
    expect(measurementsTitle(0)).toBe('Measurements: 0');
    expect(measurementsTitle(1)).toBe('Measurements: 1');
    expect(measurementsTitle(30)).toBe('Measurements: 30');
  });
});

const BRIDGE_ROWS: BridgeMeasurement[] = [
  row(),
  row({ uid: 'b2', toolName: 'EllipticalROI', label: 'Lésion "A", début', text: 'Area: 120 mm²\nMean: 41.2 HU' }),
  row({ uid: 'c3', toolName: 'Bidirectional', label: 'Node', text: '[object Object]' }),
];

describe('measurementsJson', () => {
  it('holds the same entries as listMeasurements, in order, with the app version', () => {
    const doc = JSON.parse(measurementsJson(toEntries(BRIDGE_ROWS), '0.16.0'));
    expect(doc.schema).toBe('tamias.measurements.v1');
    expect(doc.appVersion).toBe('0.16.0');
    expect(doc.count).toBe(BRIDGE_ROWS.length);
    expect(doc.measurements).toHaveLength(BRIDGE_ROWS.length);
    BRIDGE_ROWS.forEach((r, i) => {
      expect(doc.measurements[i].number).toBe(i + 1);
      expect(doc.measurements[i].tool).toBe(r.toolName);
      expect(doc.measurements[i].label).toBe(r.label);
    });
    expect(doc.measurements.map((m: { value: unknown }) => m.value)).toEqual(['37.9 mm', 'Area: 120 mm²\nMean: 41.2 HU', null]);
  });

  it('has exactly these fields and no other', () => {
    const doc = JSON.parse(measurementsJson(toEntries(BRIDGE_ROWS), '0.16.0'));
    expect(Object.keys(doc).sort()).toEqual(['appVersion', 'count', 'measurements', 'schema']);
    for (const m of doc.measurements) expect(Object.keys(m).sort()).toEqual(['label', 'number', 'tool', 'value']);
  });

  it('is valid with no measurements', () => {
    expect(JSON.parse(measurementsJson([], '0.16.0')).measurements).toEqual([]);
  });
});

/** RFC 4180 reader, for checking the round trip. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cell = '';
  let rowCells: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      rowCells.push(cell);
      cell = '';
    } else if (c === '\n') {
      rowCells.push(cell);
      rows.push(rowCells);
      rowCells = [];
      cell = '';
    } else if (c !== '\r') cell += c;
  }
  if (cell !== '' || rowCells.length) rows.push([...rowCells, cell]);
  return rows;
}

describe('measurementsCsv', () => {
  const csv = measurementsCsv(toEntries(BRIDGE_ROWS), '0.16.0');

  it('has a header, a row per measurement, and the app version on each row', () => {
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual(['number', 'tool', 'label', 'value', 'app_version']);
    expect(rows).toHaveLength(1 + BRIDGE_ROWS.length);
    expect(rows[1]).toEqual(['1', 'Length', '', '37.9 mm', '0.16.0']);
    expect(rows[3]).toEqual(['3', 'Bidirectional', 'Node', '', '0.16.0']);
  });

  it('round-trips accents, quotes, commas and line breaks', () => {
    expect(parseCsv(csv)[2]).toEqual(['2', 'EllipticalROI', 'Lésion "A", début', 'Area: 120 mm²\nMean: 41.2 HU', '0.16.0']);
  });

  it('survives the byte-order mark and UTF-8 bytes a spreadsheet program reads', () => {
    expect(CSV_BOM).toBe('﻿');
    const bytes = new TextEncoder().encode(CSV_BOM + csv);
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const back = new TextDecoder('utf-8').decode(bytes);
    expect(parseCsv(back)[2]![2]).toBe('Lésion "A", début');
  });

  it('does not let a label run as a formula in a spreadsheet', () => {
    const rows = parseCsv(
      measurementsCsv(
        toEntries([
          row({ label: '=HYPERLINK("http://x","y")' }),
          row({ uid: 'b', label: '+SUM(A1:A9)' }),
          row({ uid: 'c', label: '@SUM(A1)' }),
          row({ uid: 'd', label: "-2+3+cmd|' /C calc'!A0", text: '-3.5 mm' }),
          row({ uid: 'e', label: '-A1', text: '\t=1+1' }),
          row({ uid: 'f', label: '-A1', text: '=1+1' }),
        ]),
        '0.16.0'
      )
    );
    for (const r of rows.slice(1)) {
      expect(r[2]).toMatch(/^'/);
    }
    expect(rows[5]![3]).toBe("'\t=1+1");
    expect(rows[6]![3]).toBe("'=1+1");
    // A negative reading is a number with a unit, not a formula: it stays as measured.
    expect(rows[4]![3]).toBe('-3.5 mm');
    for (const text of ['-120 HU', '-0.5', '+3 mm', '-12,5 mm²', '-41.2°']) {
      expect(parseCsv(measurementsCsv(toEntries([row({ text })]), '1'))[1]![3]).toBe(text);
    }
    // Plain text is left alone.
    expect(parseCsv(measurementsCsv(toEntries([row({ label: 'Lesion-1 = big' })]), '1'))[1]![2]).toBe('Lesion-1 = big');
  });
});

describe('measurementsTsv (Copy)', () => {
  it('is a header and one tab-separated line per measurement', () => {
    const lines = measurementsTsv(toEntries(BRIDGE_ROWS)).split('\n');
    expect(lines).toHaveLength(1 + BRIDGE_ROWS.length);
    expect(lines[0]).toBe('Tool\tLabel\tValue');
    expect(lines[1]).toBe('Length\t\t37.9 mm');
    // Tabs and line breaks inside a cell become spaces, so the rows stay rows.
    expect(lines[2]).toBe('Ellipse\tLésion "A", début\tArea: 120 mm² Mean: 41.2 HU');
    expect(lines[3]).toBe('Bidirectional\tNode\t');
  });
});

/**
 * Privacy: the download holds what was measured, not who was measured.
 * DICOM patient and study attribute names (PS3.6) and the viewer's own
 * names for the same things must never appear, as a key or as a value.
 */
const PATIENT_FIELDS = [
  'PatientName',
  'PatientID',
  'PatientBirthDate',
  'PatientSex',
  'PatientAge',
  'PatientAddress',
  'OtherPatientIDs',
  'OtherPatientNames',
  'IssuerOfPatientID',
  'AccessionNumber',
  'StudyInstanceUID',
  'SeriesInstanceUID',
  'SOPInstanceUID',
  'FrameOfReferenceUID',
  'StudyDate',
  'StudyTime',
  'StudyID',
  'StudyDescription',
  'SeriesDescription',
  'ReferringPhysicianName',
  'InstitutionName',
  'StationName',
  'referenceStudyUID',
  'referenceSeriesUID',
  'referencedImageId',
  'displaySetInstanceUID',
];
const PATIENT_VALUES = ['DOE^JANE', 'MRN1234567', '19650412', '1.2.840.113619.2.55.3', 'St Elsewhere', 'wadouri:/studies/1.2.3'];

describe('the measurements download has no patient identifiers', () => {
  // A viewer measurement as OHIF holds it, with everything the list must not pass on.
  const leaky = {
    uid: '1.2.840.113619.2.55.3.999',
    toolName: 'Length',
    label: 'Lesion 1',
    text: '37.9 mm',
    PatientName: 'DOE^JANE',
    PatientID: 'MRN1234567',
    PatientBirthDate: '19650412',
    AccessionNumber: 'MRN1234567',
    SOPInstanceUID: '1.2.840.113619.2.55.3.1',
    FrameOfReferenceUID: '1.2.840.113619.2.55.3.2',
    referenceStudyUID: '1.2.840.113619.2.55.3.3',
    referenceSeriesUID: '1.2.840.113619.2.55.3.4',
    referencedImageId: 'wadouri:/studies/1.2.3/series/4/instances/5',
    displaySetInstanceUID: '1.2.840.113619.2.55.3.5',
    metadata: { InstitutionName: 'St Elsewhere', StudyDate: '19650412' },
  } as unknown as BridgeMeasurement;

  const entries = toEntries([leaky, row({ uid: 'x' })]);
  const outputs: Array<[string, string]> = [
    ['JSON', measurementsJson(entries, '0.16.0')],
    ['CSV', measurementsCsv(entries, '0.16.0')],
    ['copied text', measurementsTsv(entries)],
  ];

  for (const [name, text] of outputs) {
    it(`${name}: no DICOM patient or study field name`, () => {
      for (const field of PATIENT_FIELDS) expect(text.toLowerCase(), field).not.toContain(field.toLowerCase());
      expect(text).not.toMatch(/patient|accession|birth|physician|institution/i);
    });

    it(`${name}: no identifier value, and not the viewer's id of the mark`, () => {
      for (const value of PATIENT_VALUES) expect(text, value).not.toContain(value);
      expect(text).not.toContain(leaky.uid);
      expect(text).not.toMatch(/\d+\.\d+\.\d+\.\d+\.\d+/); // no DICOM UID
    });
  }

  it('the file names say nothing about the study', () => {
    expect(MEASUREMENT_FILES).toEqual({ json: 'measurements.json', csv: 'measurements.csv' });
  });

  it('the entries the list keeps have only tool, label, value and a row key', () => {
    for (const e of entries) expect(Object.keys(e).sort()).toEqual(['key', 'label', 'tool', 'value']);
  });
});
