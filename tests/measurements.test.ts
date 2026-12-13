import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MEASUREMENT_FILES,
  measurementPlace,
  missingValue,
  measurementsCsv,
  measurementsJson,
  measurementsTitle,
  measurementsTsv,
  saveMeasurementsCsv,
  saveMeasurementsJson,
  toEntries,
  toolName,
  type BridgeMeasurement,
} from '../src/lib/review/measurements';
import { measurementText, measurementValues } from '../src/lib/ohif/bridge-core';

/**
 * Bridge rows below are written by hand: these are unit tests of a pure
 * formatter, so the values are made up on purpose (the e2e test reads a real
 * CT). Only fields the bridge really sends are used.
 */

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
    expect(entries.map(({ key, tool, label, value }) => ({ key, tool, label, value }))).toEqual([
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

describe('toEntries: where the mark is, as the reader sees it', () => {
  it('keeps the plane and the slice number the viewer overlay shows, never the bridge index', () => {
    const [e] = toEntries([
      row({ sliceIndex: 40, plane: 'axial', readerSlice: { position: 41, count: 154, instanceNumber: 29, text: 'I: 29 (41/154)' } }),
    ]);
    expect(e).toMatchObject({ plane: 'axial', slice: 41, sliceCount: 154 });
    // A coronal view can count the other way round: the reader's number is kept, whatever the index.
    const [c] = toEntries([row({ sliceIndex: 70, plane: 'coronal', readerSlice: { position: 172, count: 242, text: '172/242' } })]);
    expect(c).toMatchObject({ plane: 'coronal', slice: 172, sliceCount: 242 });
    expect(JSON.stringify(toEntries([row({ sliceIndex: 40, plane: 'axial' })]))).not.toContain('40');
  });

  it('leaves the slice empty when the bridge gives no reader number, and keeps the plane', () => {
    expect(toEntries([row({ sliceIndex: 40, plane: 'sagittal' })])[0]).toMatchObject({ plane: 'sagittal', slice: null, sliceCount: null });
    expect(toEntries([row({ plane: 'oblique' })])[0]).toMatchObject({ plane: 'oblique', slice: null, sliceCount: null });
    expect(toEntries([row()])[0]).toMatchObject({ plane: null, slice: null, sliceCount: null });
  });

  it('drops a plane or a slice number that makes no sense', () => {
    const odd = [
      { plane: 'left' as never, readerSlice: { position: 0, count: 10, text: '0/10' } },
      { plane: 'axial' as const, readerSlice: { position: 11, count: 10, text: '11/10' } },
      { plane: 'axial' as const, readerSlice: { position: 2.5, count: 10, text: '2.5/10' } },
      { plane: 'axial' as const, readerSlice: { position: Number.NaN, count: 10, text: 'NaN/10' } },
    ];
    const got = toEntries(odd.map((o) => row(o)));
    expect(got[0]).toMatchObject({ plane: null, slice: null, sliceCount: null });
    for (const e of got.slice(1)) expect(e).toMatchObject({ plane: 'axial', slice: null, sliceCount: null });
  });

  it('measurementPlace: "Axial 41", "Oblique", or nothing', () => {
    const place = (o: Partial<BridgeMeasurement>) => measurementPlace(toEntries([row(o)])[0]!);
    expect(place({ plane: 'axial', readerSlice: { position: 41, count: 154, text: '41/154' } })).toBe('Axial 41');
    expect(place({ plane: 'coronal', readerSlice: { position: 172, count: 242, text: '172/242' } })).toBe('Coronal 172');
    expect(place({ plane: 'sagittal' })).toBe('Sagittal');
    expect(place({ plane: 'oblique' })).toBe('Oblique');
    expect(place({})).toBe('');
  });
});

describe('toEntries: the numbers behind the text', () => {
  it('keeps each number with its name and unit', () => {
    const [e] = toEntries([
      row({
        toolName: 'EllipticalROI',
        values: [
          { name: 'Area', value: 120.4567, unit: 'mm²' },
          { name: 'Mean', value: -41.2, unit: 'HU' },
        ],
      }),
    ]);
    expect(e!.values).toEqual([
      { name: 'Area', value: 120.4567, unit: 'mm²' },
      { name: 'Mean', value: -41.2, unit: 'HU' },
    ]);
  });

  it('drops numbers that are not finite, unknown names, and units that are not units', () => {
    const [e] = toEntries([
      row({
        values: [
          { name: 'Length', value: Number.NaN, unit: 'mm' },
          { name: 'Length', value: Number.POSITIVE_INFINITY, unit: 'mm' },
          { name: 'PatientName', value: 1, unit: '' },
          { name: 'Width', value: 3, unit: 'CT_AVM.nii.gz' },
          { name: 'Max', value: 96, unit: 'HU' },
        ],
      }),
    ]);
    expect(e!.values).toEqual([
      { name: 'Width', value: 3, unit: '' },
      { name: 'Max', value: 96, unit: 'HU' },
    ]);
    expect(toEntries([row()])[0]!.values).toEqual([]);
  });

  it('keeps only units the viewer writes; any other text is dropped', () => {
    const unitOf = (unit: string) => toEntries([row({ values: [{ name: 'Length', value: 1, unit }] })])[0]!.values[0]!.unit;
    // What OHIF 3.13 (cornerstone tools) writes: lengths, areas and volumes, with a calibration note
    // after a space; pixel values by modality; ultrasound region units; degrees.
    for (const unit of ['mm', 'mm²', 'mm³', 'cm', 'cm²', 'cm³', 'mL', 'ml', 'px', 'px²', 'voxels', 'HU', 'SUV', 'raw', 'unitless', 'BQML', 'CNTS', 'GML', '%', '°', 'deg', 'degrees', 'dB', 'cm/sec', 'cm²/s', 'mV', 'percent', 'seconds', 'hertz', 'mm Proj', 'mm² ERMF', 'mm User', 'mm US Region', 'cm Calibrated']) {
      expect(unitOf(unit), unit).toBe(unit);
    }
    for (const unit of ['DOEJANE', 'Jane', 'MRN', 'mm DOE', 'CT_AVM', 'x', 'mmmm', ' mm', 'mm ', 'HU1']) {
      expect(unitOf(unit), unit).toBe('');
    }
  });
});

describe('the bridge text, from the viewer to the downloads', () => {
  // OHIF 3.13 keeps {primary, secondary}; older builds kept an array of lines or one string, whose later
  // lines named the series (on a NIfTI, the file name) and the image. Only the first line is the value.
  const LEAKY = 'S: CT_AVM.nii.gz DOE^JANE I: 29';
  const shapes: Array<[string, unknown]> = [
    ['array of lines', ['37.9 mm', LEAKY]],
    ['string with line breaks', `37.9 mm\n${LEAKY}`],
    ['primary and secondary', { primary: ['37.9 mm'], secondary: [LEAKY] }],
  ];
  for (const [name, displayText] of shapes) {
    it(`${name}: the value reaches the list, the series line never does`, () => {
      const text = measurementText(displayText);
      expect(text.text).toBe('37.9 mm');
      const entries = toEntries([{ uid: 'u', toolName: 'Length', label: '', ...text, values: measurementValues({ s: { length: 37.9, unit: 'mm' } }) }]);
      for (const out of [measurementsJson(entries, '1'), measurementsCsv(entries, '1'), measurementsTsv(entries)]) {
        expect(out).toContain('37.9 mm');
        for (const bit of ['DOE', 'JANE', 'CT_AVM', 'nii', 'S: ', 'I: 29']) expect(out, bit).not.toContain(bit);
      }
    });
  }

  it('an ellipse keeps every line of its value (primary), and nothing of secondary', () => {
    expect(measurementText({ primary: ['2750 mm²', 'Max: 462 HU'], secondary: [LEAKY] }).text).toBe('2750 mm² Max: 462 HU');
  });

  it('angles carry their number in degrees', () => {
    expect(measurementValues({ s: { angle: 49.123 } })).toEqual([{ name: 'Angle', value: 49.123, unit: '°' }]);
    // Cobb angle: the angle between the lines; the two arcs are not passed on.
    expect(measurementValues({ s: { angle: 12.5, arc1Angle: 80, arc2Angle: 87.5 } })).toEqual([{ name: 'Angle', value: 12.5, unit: '°' }]);
    // An angle still being drawn ("Incomplete Angle") has no number.
    expect(measurementValues({ s: { angle: 'Incomplete Angle' } })).toEqual([]);
    const entries = toEntries([row({ toolName: 'Angle', text: '49.1 °', values: measurementValues({ s: { angle: 49.123 } }) })]);
    const rows = parseCsv(measurementsCsv(entries, '1'));
    expect(rows[0]).toContain('angle');
    expect(rows[1]![rows[0]!.indexOf('angle')]).toBe('49.123');
    expect(rows[1]![rows[0]!.indexOf('angle_unit')]).toBe('°');
  });
});

describe('missingValue: what a row without a value says', () => {
  it('tools that never show a value say "No value"; the others "Not read"', () => {
    expect(missingValue('ArrowAnnotate')).toBe('No value');
    expect(missingValue('Probe')).toBe('No value');
    expect(missingValue('Length')).toBe('Not read');
    expect(missingValue('EllipticalROI')).toBe('Not read');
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
  row({ plane: 'axial', sliceIndex: 40, readerSlice: { position: 41, count: 154, text: '41/154' }, values: [{ name: 'Length', value: 37.91, unit: 'mm' }] }),
  row({
    uid: 'b2',
    toolName: 'EllipticalROI',
    label: 'Lésion "A", début',
    text: 'Area: 120 mm²\nMean: 41.2 HU',
    plane: 'coronal',
    readerSlice: { position: 172, count: 242, text: '172/242' },
    values: [
      { name: 'Area', value: 120.2, unit: 'mm²' },
      { name: 'Mean', value: 41.2, unit: 'HU' },
    ],
  }),
  row({ uid: 'c3', toolName: 'Bidirectional', label: 'Node', text: '[object Object]', plane: 'oblique' }),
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

  it('names the plane and the slice number the reader sees, and the numbers with their units', () => {
    const doc = JSON.parse(measurementsJson(toEntries(BRIDGE_ROWS), '0.16.0'));
    expect(doc.measurements.map((m: Record<string, unknown>) => [m.plane, m.slice, m.sliceCount])).toEqual([
      ['axial', 41, 154],
      ['coronal', 172, 242],
      ['oblique', null, null],
    ]);
    expect(doc.measurements[0].values).toEqual([{ name: 'Length', value: 37.91, unit: 'mm' }]);
    expect(doc.measurements[1].values).toEqual([
      { name: 'Area', value: 120.2, unit: 'mm²' },
      { name: 'Mean', value: 41.2, unit: 'HU' },
    ]);
    expect(doc.measurements[2].values).toEqual([]);
  });

  it('has exactly these fields and no other', () => {
    const doc = JSON.parse(measurementsJson(toEntries(BRIDGE_ROWS), '0.16.0'));
    expect(Object.keys(doc).sort()).toEqual(['appVersion', 'count', 'measurements', 'schema']);
    for (const m of doc.measurements) {
      expect(Object.keys(m).sort()).toEqual(['label', 'number', 'plane', 'slice', 'sliceCount', 'tool', 'value', 'values']);
      for (const v of m.values) expect(Object.keys(v).sort()).toEqual(['name', 'unit', 'value']);
    }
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

/** Catch what downloadText saves (tests run without a page). */
function captureDownload() {
  const saved: { name: string; blob: Blob | null } = { name: '', blob: null };
  const anchor = { href: '', download: '', click: vi.fn(() => (saved.name = anchor.download)) };
  vi.stubGlobal('document', { createElement: vi.fn(() => anchor) });
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn((b: Blob) => {
      saved.blob = b;
      return 'blob:test';
    }),
    revokeObjectURL: vi.fn(),
  });
  return { saved };
}

describe('measurementsCsv', () => {
  afterEach(() => vi.unstubAllGlobals());
  const csv = measurementsCsv(toEntries(BRIDGE_ROWS), '0.16.0');

  it('has a header, a row per measurement, plane and slice, a number and unit column per kind of number, and the app version', () => {
    const rows = parseCsv(csv);
    expect(rows[0]).toEqual([
      'number', 'tool', 'label', 'value', 'plane', 'slice', 'slice_count',
      'length', 'length_unit', 'area', 'area_unit', 'mean', 'mean_unit', 'app_version',
    ]);
    expect(rows).toHaveLength(1 + BRIDGE_ROWS.length);
    expect(rows[1]).toEqual(['1', 'Length', '', '37.9 mm', 'axial', '41', '154', '37.91', 'mm', '', '', '', '', '0.16.0']);
    expect(rows[3]).toEqual(['3', 'Bidirectional', 'Node', '', 'oblique', '', '', '', '', '', '', '', '', '0.16.0']);
  });

  it('adds no number columns when no mark has a number', () => {
    expect(parseCsv(measurementsCsv(toEntries([row()]), '1'))[0]).toEqual(['number', 'tool', 'label', 'value', 'plane', 'slice', 'slice_count', 'app_version']);
  });

  it('round-trips accents, quotes, commas and line breaks', () => {
    expect(parseCsv(csv)[2]).toEqual([
      '2', 'EllipticalROI', 'Lésion "A", début', 'Area: 120 mm²\nMean: 41.2 HU', 'coronal', '172', '242', '', '', '120.2', 'mm²', '41.2', 'HU', '0.16.0',
    ]);
  });

  it('is saved with a byte-order mark, and UTF-8 text a spreadsheet program reads back unchanged', async () => {
    const { saved } = captureDownload();
    saveMeasurementsCsv(toEntries(BRIDGE_ROWS), '0.16.0');
    expect(saved.name).toBe('measurements.csv');
    expect(saved.blob!.type).toBe('text/csv;charset=utf-8');
    const bytes = new Uint8Array(await saved.blob!.arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const back = new TextDecoder('utf-8').decode(bytes);
    expect(back).toBe(csv);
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
    // Text that starts with a sign and is more than a bare number gets the apostrophe too, as the chart
    // downloads do (src/lib/plots/export.ts csvText): a spreadsheet may read "-120 HU" as a formula.
    expect(rows[4]![3]).toBe("'-3.5 mm");
    for (const text of ['-120 HU', '+3 mm', '-12,5 mm²', '-41.2°']) {
      expect(parseCsv(measurementsCsv(toEntries([row({ text, label: text })]), '1'))[1]!.slice(2, 4)).toEqual([`'${text}`, `'${text}`]);
    }
    // A bare number is no formula: it stays as it is.
    for (const text of ['-0.5', '-3', '+7']) {
      expect(parseCsv(measurementsCsv(toEntries([row({ text, label: text })]), '1'))[1]!.slice(2, 4)).toEqual([text, text]);
    }
    // Plain text is left alone.
    expect(parseCsv(measurementsCsv(toEntries([row({ label: 'Lesion-1 = big' })]), '1'))[1]![2]).toBe('Lesion-1 = big');
  });
});

describe('measurementsTsv (Copy)', () => {
  it('is a header and one tab-separated line per measurement', () => {
    const lines = measurementsTsv(toEntries(BRIDGE_ROWS)).split('\n');
    expect(lines).toHaveLength(1 + BRIDGE_ROWS.length);
    expect(lines[0]).toBe('Tool\tLabel\tSlice\tValue');
    expect(lines[1]).toBe('Length\t\tAxial 41\t37.9 mm');
    // Tabs and line breaks inside a cell become spaces, so the rows stay rows.
    expect(lines[2]).toBe('Ellipse\tLésion "A", début\tCoronal 172\tArea: 120 mm² Mean: 41.2 HU');
    expect(lines[3]).toBe('Bidirectional\tNode\tOblique\t');
  });
});

describe('measurementsTsv: pasted cells never run as formulas (review of #144)', () => {
  it('a label or value that starts like a formula gets an apostrophe, as the label table copy does', () => {
    const entries = toEntries([
      row({ label: '=HYPERLINK("http://x","y")' }),
      row({ uid: 'b', label: '+1+cmd', text: '-120 HU' }),
      row({ uid: 'c', label: '@SUM(A1)', text: '=1+1' }),
      row({ uid: 'd', label: '-2+3' }),
    ]);
    const lines = measurementsTsv(entries).split('\n').slice(1).map((l) => l.split('\t'));
    expect(lines.map((l) => l[1])).toEqual([`'=HYPERLINK("http://x","y")`, "'+1+cmd", "'@SUM(A1)", "'-2+3"]);
    expect(lines.map((l) => l[3])).toEqual(['37.9 mm', "'-120 HU", "'=1+1", '37.9 mm']);
  });
});

describe('saveMeasurementsJson', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('saves measurements.json without a byte-order mark', async () => {
    const { saved } = captureDownload();
    saveMeasurementsJson(toEntries(BRIDGE_ROWS), '0.16.0');
    expect(saved.name).toBe('measurements.json');
    expect(saved.blob!.type).toBe('application/json');
    const bytes = new Uint8Array(await saved.blob!.arrayBuffer());
    expect(bytes[0]).toBe(0x7b);
    expect(JSON.parse(new TextDecoder().decode(bytes)).count).toBe(3);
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
const PATIENT_VALUES = ['DOE^JANE', 'MRN1234567', '19650412', '1.2.840.113619.2.55.3', 'St Elsewhere', 'wadouri:/studies/1.2.3', 'CT_AVM', '.nii', 'S: '];

describe('the measurements download has no patient identifiers', () => {
  // A viewer measurement as OHIF holds it, with everything the list must not pass on.
  const leaky = {
    uid: '1.2.840.113619.2.55.3.999',
    toolName: 'Length',
    label: 'Lesion 1',
    text: '37.9 mm',
    // The viewer's second line names the series and image, and on a NIfTI the series is the file name.
    secondary: ['S: CT_AVM.nii.gz DOE^JANE', 'I: 29'],
    sliceIndex: 40,
    plane: 'axial',
    readerSlice: { position: 41, count: 154, instanceNumber: 29, text: 'I: 29 (41/154)' },
    values: [{ name: 'Length', value: 37.91, unit: 'mm' }],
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

  it('the entries the list keeps have only tool, label, value, place, numbers and a row key', () => {
    for (const e of entries) {
      expect(Object.keys(e).sort()).toEqual(['key', 'label', 'plane', 'slice', 'sliceCount', 'tool', 'value', 'values']);
    }
  });

  it("leaves out the viewer's second line (series and image text) and the image's Instance Number", () => {
    for (const [, text] of outputs) {
      expect(text).not.toContain('secondary');
      expect(text).not.toMatch(/instance/i);
      expect(text).not.toContain('I: 29');
    }
  });
});
